'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  useAccount,
  useBalance,
  useChainId,
  usePublicClient,
  useSwitchChain,
  useWriteContract,
} from 'wagmi';
import { formatEther, formatUnits, isAddress, parseUnits, type Address } from 'viem';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Award,
  Calculator,
  CheckCircle2,
  Clock,
  Coins,
  ExternalLink,
  Loader2,
  LockOpen,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trophy,
  Wallet,
  Zap,
} from 'lucide-react';
import type { TerminalSlotContext } from '@/components/TerminalShell';
import type { VaultClaimsApiResponse } from '@/lib/api-types';
import type { EpochProofPayoutEntry } from '@/lib/repo/types';
import { ERC20_ABI, RADEMA_VAULT_ABI } from '@/lib/vault-abi';
import { getActiveChain, getExplorerUrl, getMontraBuyUrl } from '@/lib/chains';
import { formatCountdown, formatHypeWei, formatUsdValue, truncateAddress } from '@/lib/format';
import { simulateStakerYield } from '@/lib/vault-yield';
import { NAV_PILL_SPRING, PANEL_CONTAINER_VARIANTS, PANEL_VARIANTS, RADEMA_EASE } from '@/lib/motion';
import { useTxToast } from '@/components/TxToastProvider';

type StakeMode = 'stake' | 'unstake';

interface ClaimableEpochRow {
  epochId: number;
  amountWei: string;
  proof: `0x${string}`[];
  entry: EpochProofPayoutEntry;
  claimedOnChain: boolean;
  claimStatusUnknown: boolean;
  claimableAtSec: number;
  vetoedOnChain: boolean;
}

interface LiveWalletReads {
  wallet: Address;
  rdmaWalletBalanceWei: bigint;
  rdmaAllowanceWei: bigint;
  stakedBalanceWei: bigint;
  weightedEntryTimeSec: number;
  maturityBps: number;
  totalStakedWei: bigint;
  earnedPassiveWei: bigint;
  fetchedAtMs: number;
}

const DWELL_MATURITY_SEC = 14_400; // 4h linear hold loyalty ramp
const UNLOCK_THRESHOLD_RDMA = 10_000;
const UNLOCK_THRESHOLD_WEI = 10_000n * 10n ** 18n;
const CLAIMS_MULTICALL_CHUNK = 50; // 2 calls per epoch (claimed + epochs) => <= 100 calls per multicall
const STREAM_PRECISION = 10n ** 18n;
const SIM_PRESETS = [
  { label: '1M $RDMA', value: '1000000' },
  { label: '5M $RDMA', value: '5000000' },
  { label: '10M $RDMA', value: '10000000' },
  { label: '25M $RDMA', value: '25000000' },
] as const;

function formatSimPct(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) return '0.00%';
  if (pct < 0.01) return '<0.01%';
  return `${pct.toFixed(2)}%`;
}

function formatSimHype(hype: number): string {
  if (!Number.isFinite(hype) || hype <= 0) return '0.0000';
  if (hype < 0.0001) return '<0.0001';
  if (hype >= 100) return hype.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return hype.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
}

function safeBigInt(val: string | undefined | null): bigint {
  if (!val) return 0n;
  try {
    return BigInt(val);
  } catch {
    return 0n;
  }
}

function formatTokenAmount(weiStr: string | undefined | null, maxDecimals = 2): string {
  const wei = safeBigInt(weiStr);
  if (wei === 0n) return '0';
  const num = Number(formatEther(wei));
  if (!Number.isFinite(num)) return '0';
  if (num >= 1_000_000) {
    return `${(num / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 2 })}M`;
  }
  if (num >= 1_000) {
    return num.toLocaleString('en-US', { maximumFractionDigits: 1 });
  }
  return num.toLocaleString('en-US', { maximumFractionDigits: maxDecimals });
}

function formatInputFromWei(wei: bigint): string {
  if (wei <= 0n) return '';
  const str = formatUnits(wei, 18);
  const [intPart, fracPart] = str.split('.');
  if (!fracPart) return intPart ?? '0';
  const trimmedFrac = fracPart.slice(0, 6).replace(/0+$/, '');
  return trimmedFrac.length > 0 ? `${intPart}.${trimmedFrac}` : (intPart ?? '0');
}

function formatExactFromWei(wei: bigint): string {
  if (wei <= 0n) return '0';
  const str = formatUnits(wei, 18);
  if (!str.includes('.')) return str;
  const trimmed = str.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed.length > 0 ? trimmed : '0';
}

function parseInputToWei(raw: string): bigint | null {
  const cleaned = raw.trim().replace(/,/g, '');
  if (cleaned.length === 0) return 0n;
  if (!/^\d*(\.\d{0,18})?$/.test(cleaned)) return null;
  try {
    return parseUnits(cleaned, 18);
  } catch {
    return null;
  }
}

function getReadableError(err: unknown): string {
  if (err instanceof Error) {
    const shortMatch = err.message.match(/Details:\s*([^\n]+)/i);
    if (shortMatch?.[1]) return shortMatch[1].trim().slice(0, 160);
    return err.message.slice(0, 160);
  }
  return 'Transaction failed';
}

export function VaultYieldView({
  ctx,
  hypePriceUsd = null,
}: {
  ctx: TerminalSlotContext;
  hypePriceUsd?: number | null;
}) {
  const { arena, vault, isVaultLoading, refreshAll } = ctx;
  const [mode, setMode] = useState<StakeMode>('stake');
  const [amountInput, setAmountInput] = useState<string>('');
  const [simInput, setSimInput] = useState<string>('5000000');
  const [liveReads, setLiveReads] = useState<LiveWalletReads | null>(null);
  const [isSubmittingTx, setIsSubmittingTx] = useState<boolean>(false);
  const [justApproved, setJustApproved] = useState<boolean>(false);
  const [isClaimingPassive, setIsClaimingPassive] = useState<boolean>(false);
  const [claimingEpochId, setClaimingEpochId] = useState<number | 'all' | null>(null);
  const [mounted, setMounted] = useState<boolean>(false);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const readSeqRef = useRef<number>(0);
  const stakeInputRef = useRef<HTMLInputElement | null>(null);

  const activeChain = useMemo(() => getActiveChain(), []);
  const explorerBase = useMemo(
    () => (vault?.explorerUrl ?? getExplorerUrl()).replace(/\/$/, ''),
    [vault?.explorerUrl],
  );
  const queryClient = useQueryClient();
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const { data: nativeBalance } = useBalance({
    address,
    chainId: activeChain.id,
    query: { enabled: Boolean(address && isConnected) },
  });
  const publicClient = usePublicClient({ chainId: activeChain.id });
  const { writeContractAsync } = useWriteContract();
  const { switchChainAsync } = useSwitchChain();
  const { pushToast, updateToast } = useTxToast();

  useEffect(() => {
    setMounted(true);
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setPrefersReducedMotion(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  useEffect(() => {
    setAmountInput('');
    setJustApproved(false);
  }, [address]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const wrongChain = mounted && isConnected && chainId !== activeChain.id;
  const vaultConfigured = Boolean(vault?.configured && vault.vaultAddress);
  const stakeReady = Boolean(vaultConfigured && vault?.configLocked);

  const teamTreasuryAddress: Address | null = useMemo(() => {
    const raw = process.env.NEXT_PUBLIC_TEAM_TREASURY_ADDRESS?.trim();
    return raw && isAddress(raw) ? raw : null;
  }, []);

  const montraTradeUrl = useMemo(
    () => getMontraBuyUrl(vault?.rdmaTokenAddress),
    [vault?.rdmaTokenAddress],
  );

  const hasZeroNativeGas = Boolean(
    mounted && isConnected && !wrongChain && nativeBalance && nativeBalance.value === 0n,
  );

  const refreshLiveWalletReads = useCallback(async () => {
    const seq = (readSeqRef.current += 1);
    if (!publicClient || !vault?.configured || !vault.vaultAddress || !address) {
      setLiveReads(null);
      return;
    }
    const vaultAddr = vault.vaultAddress;
    const tokenAddr = vault.rdmaTokenAddress;
    try {
      const [dwellResult, totalStakedOnChain, earnedPassiveOnChain, walletBal, allowance] =
        await Promise.all([
          publicClient.readContract({
            address: vaultAddr,
            abi: RADEMA_VAULT_ABI,
            functionName: 'currentDwellProgress',
            args: [address],
          }),
          publicClient.readContract({
            address: vaultAddr,
            abi: RADEMA_VAULT_ABI,
            functionName: 'totalStaked',
          }),
          publicClient
            .readContract({
              address: vaultAddr,
              abi: RADEMA_VAULT_ABI,
              functionName: 'earnedPassive',
              args: [address],
            })
            .catch(() => 0n),
          tokenAddr
            ? publicClient
                .readContract({
                  address: tokenAddr,
                  abi: ERC20_ABI,
                  functionName: 'balanceOf',
                  args: [address],
                })
                .catch(() => 0n)
            : Promise.resolve(0n),
          tokenAddr
            ? publicClient
                .readContract({
                  address: tokenAddr,
                  abi: ERC20_ABI,
                  functionName: 'allowance',
                  args: [address, vaultAddr],
                })
                .catch(() => 0n)
            : Promise.resolve(0n),
        ]);

      if (seq !== readSeqRef.current) return;
      const [stakedBal, weightedEntryTime, maturityBps] = dwellResult;
      setLiveReads({
        wallet: address,
        rdmaWalletBalanceWei: BigInt(walletBal),
        rdmaAllowanceWei: BigInt(allowance),
        stakedBalanceWei: BigInt(stakedBal),
        weightedEntryTimeSec: Number(weightedEntryTime),
        maturityBps: Number(maturityBps),
        totalStakedWei: BigInt(totalStakedOnChain),
        earnedPassiveWei: BigInt(earnedPassiveOnChain),
        fetchedAtMs: Date.now(),
      });
    } catch {
      // Fall back silently to /api/vault snapshot if direct RPC read fails transiently
    }
  }, [address, publicClient, vault?.configured, vault?.rdmaTokenAddress, vault?.vaultAddress]);

  useEffect(() => {
    setLiveReads(null);
    void refreshLiveWalletReads();
  }, [refreshLiveWalletReads]);

  const activeLiveReads =
    liveReads && address && liveReads.wallet.toLowerCase() === address.toLowerCase()
      ? liveReads
      : null;

  const userWalletBalanceWei = activeLiveReads
    ? activeLiveReads.rdmaWalletBalanceWei
    : safeBigInt(vault?.user?.rdmaWalletBalanceWei);
  const userStakedWei = activeLiveReads
    ? activeLiveReads.stakedBalanceWei
    : safeBigInt(vault?.user?.stakedBalanceWei);
  const userAllowanceWei = activeLiveReads
    ? activeLiveReads.rdmaAllowanceWei
    : safeBigInt(vault?.user?.rdmaAllowanceWei);
  const userWeightedEntryTimeSec = activeLiveReads
    ? activeLiveReads.weightedEntryTimeSec
    : (vault?.user?.weightedEntryTimeSec ?? 0);
  const userMaturityBps = activeLiveReads
    ? activeLiveReads.maturityBps
    : (vault?.user?.maturityBps ?? 0);
  const totalStakedWei = activeLiveReads
    ? activeLiveReads.totalStakedWei
    : safeBigInt(vault?.totalStakedWei);
  const availableReserveWei = safeBigInt(vault?.availableReserveWei);
  const ewmrReleasableWei =
    vault?.ewmrReleasableWei !== undefined
      ? safeBigInt(vault.ewmrReleasableWei)
      : (availableReserveWei * 1_000n) / 10_000n;
  // Walk-Away Vault v2: Jackpot is 15/70 of the 70% arena partition (= 15% of total vault inflows).
  const jackpotEstimateWei = (ewmrReleasableWei * 1_500n) / 7_000n;

  // Autonomous 30% passive native HYPE stream telemetry (live 1s ticker bounded by streamPeriodFinishSec)
  const nowSec = Math.floor(nowMs / 1000);
  const passivePoolReservedWei = safeBigInt(vault?.passiveStream?.passivePoolReservedWei);
  const passiveRewardRateScaled = safeBigInt(vault?.passiveStream?.rewardRateScaled);
  const streamPeriodFinishSec = vault?.passiveStream?.streamPeriodFinishSec ?? 0;
  const streamDurationHours = Math.max(
    1,
    Math.round(((vault?.passiveStream?.streamDurationSec ?? 0) || 21_600) / 3600),
  );
  const baseEarnedPassiveWei = activeLiveReads
    ? activeLiveReads.earnedPassiveWei
    : safeBigInt(vault?.user?.earnedPassiveWei);
  const baseEarnedFetchedSec = Math.floor(
    (activeLiveReads ? activeLiveReads.fetchedAtMs : (vault?.fetchedAtMs ?? nowMs)) / 1000,
  );
  const isPassiveStreamActive =
    mounted && streamPeriodFinishSec > nowSec && passiveRewardRateScaled > 0n;

  const liveEarnedPassiveWei = useMemo(() => {
    if (
      !mounted ||
      prefersReducedMotion ||
      userStakedWei === 0n ||
      totalStakedWei === 0n ||
      passiveRewardRateScaled === 0n ||
      streamPeriodFinishSec <= 0 ||
      baseEarnedFetchedSec >= streamPeriodFinishSec
    ) {
      return baseEarnedPassiveWei;
    }
    const effectiveEndSec = Math.min(nowSec, streamPeriodFinishSec);
    const elapsedSec = Math.max(0, effectiveEndSec - baseEarnedFetchedSec);
    if (elapsedSec === 0) return baseEarnedPassiveWei;
    const accruedDeltaWei =
      (passiveRewardRateScaled * userStakedWei * BigInt(elapsedSec)) /
      (totalStakedWei * STREAM_PRECISION);
    return baseEarnedPassiveWei + accruedDeltaWei;
  }, [
    baseEarnedFetchedSec,
    baseEarnedPassiveWei,
    mounted,
    nowSec,
    passiveRewardRateScaled,
    prefersReducedMotion,
    streamPeriodFinishSec,
    totalStakedWei,
    userStakedWei,
  ]);

  const globalPassivePerHourWei = isPassiveStreamActive
    ? (passiveRewardRateScaled * 3_600n) / STREAM_PRECISION
    : 0n;
  const userPassivePerHourWei =
    isPassiveStreamActive && userStakedWei > 0n && totalStakedWei > 0n
      ? (passiveRewardRateScaled * userStakedWei * 3_600n) / (totalStakedWei * STREAM_PRECISION)
      : 0n;
  const streamRemainingMs = isPassiveStreamActive
    ? Math.max(0, streamPeriodFinishSec * 1000 - nowMs)
    : 0;

  const resolvedHypePriceUsd = useMemo(() => {
    if (typeof hypePriceUsd === 'number' && Number.isFinite(hypePriceUsd) && hypePriceUsd > 0) {
      return hypePriceUsd;
    }
    const snap = (arena?.marketSnapshots ?? []).find((s) => s.asset === 'HYPE')?.lastPrice;
    return typeof snap === 'number' && Number.isFinite(snap) && snap > 0 ? snap : null;
  }, [arena?.marketSnapshots, hypePriceUsd]);

  const globalPassiveUsdPerDay = useMemo(() => {
    if (!vaultConfigured || globalPassivePerHourWei === 0n || resolvedHypePriceUsd === null) {
      return null;
    }
    const hypePerHour = Number(formatEther(globalPassivePerHourWei));
    if (!Number.isFinite(hypePerHour) || hypePerHour <= 0) return null;
    return hypePerHour * 24 * resolvedHypePriceUsd;
  }, [globalPassivePerHourWei, resolvedHypePriceUsd, vaultConfigured]);

  const simStakeRdma = useMemo(() => {
    const cleaned = simInput.trim().replace(/,/g, '');
    if (cleaned.length === 0) return 0;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }, [simInput]);

  const simResult = useMemo(
    () =>
      simulateStakerYield({
        stakeRdma: simStakeRdma,
        currentTotalStakedWei: totalStakedWei,
        rewardRateScaledWei: passiveRewardRateScaled,
        streamPeriodFinishSec,
        nowSec: mounted ? nowSec : streamPeriodFinishSec,
        nextRoundPoolWei: ewmrReleasableWei,
        hypePriceUsd: resolvedHypePriceUsd,
      }),
    [
      ewmrReleasableWei,
      mounted,
      nowSec,
      passiveRewardRateScaled,
      resolvedHypePriceUsd,
      simStakeRdma,
      streamPeriodFinishSec,
      totalStakedWei,
    ],
  );

  const handleApplySimToStake = () => {
    const cleaned = simInput.trim().replace(/,/g, '');
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    setMode('stake');
    setAmountInput(cleaned);
    setJustApproved(false);
    stakeInputRef.current?.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'center',
    });
    stakeInputRef.current?.focus({ preventScroll: true });
  };

  // Live 1-second interpolated hold loyalty progress
  const liveMaturityPct = useMemo(() => {
    if (userStakedWei === 0n) return 0;
    if (mounted && userWeightedEntryTimeSec > 0) {
      const nowSec = Math.floor(nowMs / 1000);
      const elapsed = Math.max(0, nowSec - userWeightedEntryTimeSec);
      const clamped = Math.min(DWELL_MATURITY_SEC, elapsed);
      return (clamped / DWELL_MATURITY_SEC) * 100;
    }
    return Math.min(100, Math.max(0, userMaturityBps / 100));
  }, [mounted, nowMs, userMaturityBps, userStakedWei, userWeightedEntryTimeSec]);

  const remainingDwellMs = useMemo(() => {
    if (!mounted || userStakedWei === 0n || userWeightedEntryTimeSec <= 0) {
      return 0;
    }
    const targetMs = (userWeightedEntryTimeSec + DWELL_MATURITY_SEC) * 1000;
    return Math.max(0, targetMs - nowMs);
  }, [mounted, nowMs, userStakedWei, userWeightedEntryTimeSec]);

  // Jackpot win probability estimates: live dwell-weighted vs 4h mature steady-state
  const currentOddsPct = useMemo(() => {
    if (userStakedWei === 0n || totalStakedWei === 0n) return 0;
    const maturityScaled = BigInt(Math.round(liveMaturityPct * 100));
    const effectiveUserWeight = (userStakedWei * maturityScaled) / 10_000n;
    if (effectiveUserWeight === 0n) return 0;
    const denom = totalStakedWei > effectiveUserWeight ? totalStakedWei : effectiveUserWeight;
    const bps = Number((effectiveUserWeight * 10_000n) / denom);
    return Math.min(100, bps / 100);
  }, [liveMaturityPct, totalStakedWei, userStakedWei]);

  const matureOddsPct = useMemo(() => {
    if (userStakedWei === 0n || totalStakedWei === 0n) return 0;
    const denom = totalStakedWei > userStakedWei ? totalStakedWei : userStakedWei;
    const bps = Number((userStakedWei * 10_000n) / denom);
    return Math.min(100, bps / 100);
  }, [totalStakedWei, userStakedWei]);

  const isRampingWinOdds = Boolean(
    mounted && isConnected && vaultConfigured && userStakedWei > 0n && liveMaturityPct < 99.5,
  );

  const epochEndMs =
    vault && vault.configured && vault.epochEndSec > 0
      ? vault.epochEndSec * 1000
      : arena?.epochEndMs ?? null;

  const countdownLabel =
    mounted && epochEndMs && epochEndMs > 0 ? formatCountdown(epochEndMs - nowMs) : '--:--:--';

  const claimableQuery = useQuery<ClaimableEpochRow[]>({
    queryKey: [
      'radema-claimable-epochs',
      address ?? 'none',
      vault?.vaultAddress ?? 'unconfigured',
      vault?.lastFinalizedEpoch ?? 0,
    ],
    enabled: Boolean(address),
    refetchInterval: 30_000,
    queryFn: async () => {
      if (!address) return [];
      const res = await fetch(
        `/api/vault/claims?wallet=${encodeURIComponent(address)}`,
        { cache: 'no-store' },
      );
      if (!res.ok) {
        throw new Error(`Failed to load claims (HTTP ${res.status})`);
      }
      const data = (await res.json()) as VaultClaimsApiResponse;
      const claims = (data.claims ?? []).filter((c) => safeBigInt(c.amountWei) > 0n);
      if (claims.length === 0) return [];

      const statusByEpoch = new Map<
        number,
        { claimed: boolean; unknown: boolean; claimableAtSec: number; vetoed: boolean }
      >();
      if (vault?.vaultAddress && publicClient) {
        const vaultAddr = vault.vaultAddress;
        for (let i = 0; i < claims.length; i += CLAIMS_MULTICALL_CHUNK) {
          const chunk = claims.slice(i, i + CLAIMS_MULTICALL_CHUNK);
          try {
            const contracts = chunk.flatMap((item) => [
              {
                address: vaultAddr,
                abi: RADEMA_VAULT_ABI,
                functionName: 'claimed' as const,
                args: [BigInt(item.epochId), address] as const,
              },
              {
                address: vaultAddr,
                abi: RADEMA_VAULT_ABI,
                functionName: 'epochs' as const,
                args: [BigInt(item.epochId)] as const,
              },
            ]);
            const results = await publicClient.multicall({
              contracts,
              allowFailure: true,
            });
            for (let j = 0; j < chunk.length; j += 1) {
              const item = chunk[j]!;
              const claimedOutcome = results[j * 2];
              const epochOutcome = results[j * 2 + 1];
              if (
                claimedOutcome &&
                claimedOutcome.status === 'success' &&
                epochOutcome &&
                epochOutcome.status === 'success'
              ) {
                const epochTuple = epochOutcome.result as readonly [
                  `0x${string}`,
                  `0x${string}`,
                  bigint,
                  bigint,
                  bigint,
                  bigint,
                  boolean,
                ];
                statusByEpoch.set(item.epochId, {
                  claimed: Boolean(claimedOutcome.result),
                  unknown: false,
                  claimableAtSec: Number(epochTuple[5] ?? 0n),
                  vetoed: Boolean(epochTuple[6]),
                });
              } else {
                statusByEpoch.set(item.epochId, {
                  claimed: false,
                  unknown: true,
                  claimableAtSec: 0,
                  vetoed: false,
                });
              }
            }
          } catch {
            // Fall back to direct per-epoch reads before marking status unknown.
            await Promise.all(
              chunk.map(async (item) => {
                try {
                  const [isClaimed, epochTuple] = await Promise.all([
                    publicClient.readContract({
                      address: vaultAddr,
                      abi: RADEMA_VAULT_ABI,
                      functionName: 'claimed',
                      args: [BigInt(item.epochId), address],
                    }),
                    publicClient.readContract({
                      address: vaultAddr,
                      abi: RADEMA_VAULT_ABI,
                      functionName: 'epochs',
                      args: [BigInt(item.epochId)],
                    }),
                  ]);
                  statusByEpoch.set(item.epochId, {
                    claimed: Boolean(isClaimed),
                    unknown: false,
                    claimableAtSec: Number(epochTuple[5] ?? 0n),
                    vetoed: Boolean(epochTuple[6]),
                  });
                } catch {
                  statusByEpoch.set(item.epochId, {
                    claimed: false,
                    unknown: true,
                    claimableAtSec: 0,
                    vetoed: false,
                  });
                }
              }),
            );
          }
        }
      } else if (vault?.vaultAddress) {
        for (const item of claims) {
          statusByEpoch.set(item.epochId, {
            claimed: false,
            unknown: true,
            claimableAtSec: 0,
            vetoed: false,
          });
        }
      }

      return claims.map((item): ClaimableEpochRow => {
        const st = statusByEpoch.get(item.epochId);
        return {
          epochId: item.epochId,
          amountWei: item.amountWei,
          proof: item.proof,
          entry: item.entry,
          claimedOnChain: st ? st.claimed : false,
          claimStatusUnknown: st ? st.unknown : false,
          claimableAtSec: st ? st.claimableAtSec : 0,
          vetoedOnChain: st ? st.vetoed : false,
        };
      });
    },
  });

  const claimRows = claimableQuery.data ?? [];
  const unclaimedRows = useMemo(
    () =>
      claimRows.filter(
        (row) =>
          !row.claimedOnChain &&
          !row.claimStatusUnknown &&
          !row.vetoedOnChain &&
          row.claimableAtSec <= nowSec,
      ),
    [claimRows, nowSec],
  );
  const totalClaimableWei = useMemo(
    () => unclaimedRows.reduce((acc, row) => acc + safeBigInt(row.amountWei), 0n),
    [unclaimedRows],
  );
  const hasChallengeWindowRows = useMemo(
    () =>
      claimRows.some(
        (row) =>
          !row.claimedOnChain &&
          !row.claimStatusUnknown &&
          !row.vetoedOnChain &&
          row.claimableAtSec > nowSec,
      ),
    [claimRows, nowSec],
  );
  const pendingMontraFeesWei = safeBigInt(vault?.pendingMontraFeesWei);
  const showQueuedFeesHint = Boolean(
    mounted &&
      isConnected &&
      vaultConfigured &&
      userStakedWei > 0n &&
      liveEarnedPassiveWei === 0n &&
      pendingMontraFeesWei > 0n,
  );

  const activeMaxWei = mode === 'stake' ? userWalletBalanceWei : userStakedWei;
  const effectiveAmountWei = useMemo(() => parseInputToWei(amountInput), [amountInput]);
  const amountTooHigh = effectiveAmountWei !== null && effectiveAmountWei > activeMaxWei;
  const needsApproval =
    mode === 'stake' &&
    effectiveAmountWei !== null &&
    effectiveAmountWei > 0n &&
    effectiveAmountWei > userAllowanceWei;

  const handleQuickPct = (pct: number) => {
    setJustApproved(false);
    if (activeMaxWei === 0n) {
      setAmountInput('0');
      return;
    }
    if (pct === 100) {
      setAmountInput(formatExactFromWei(activeMaxWei));
      return;
    }
    const val = (activeMaxWei * BigInt(pct)) / 100n;
    setAmountInput(formatInputFromWei(val));
  };

  const ensureCorrectChain = async (): Promise<boolean> => {
    if (!wrongChain) return true;
    try {
      await switchChainAsync({ chainId: activeChain.id });
      return true;
    } catch (err) {
      pushToast({
        status: 'error',
        title: `Switch to ${activeChain.name} Failed`,
        description: getReadableError(err),
      });
      return false;
    }
  };

  const handleStakeOrUnstake = async () => {
    if (!vaultConfigured || !vault?.vaultAddress) return;
    if (mode === 'stake' && !stakeReady) {
      pushToast({
        status: 'error',
        title: 'Vault Setup Pending',
        description: 'Staking opens once RademaVault finishes locking its Montra $RDMA token config.',
      });
      return;
    }
    if (!isConnected || !address) {
      pushToast({
        status: 'error',
        title: 'Wallet Required',
        description: 'Connect your wallet in the top bar to stake or unstake $RDMA.',
      });
      return;
    }
    if (!publicClient) {
      pushToast({
        status: 'error',
        title: 'Connecting to Elysium',
        description: 'Wait a moment for the network client to finish initializing.',
      });
      return;
    }
    const wasWrongChain = wrongChain;
    if (!(await ensureCorrectChain())) return;
    if (wasWrongChain && (effectiveAmountWei === null || effectiveAmountWei <= 0n)) {
      return;
    }

    if (effectiveAmountWei === null || effectiveAmountWei <= 0n) {
      pushToast({
        status: 'error',
        title: 'Enter a Valid Amount',
        description: 'Specify a positive $RDMA amount to continue.',
      });
      return;
    }
    if (amountTooHigh) {
      pushToast({
        status: 'error',
        title: mode === 'stake' ? 'Insufficient $RDMA Balance' : 'Insufficient Staked Balance',
        description: 'Entered amount exceeds your available balance.',
      });
      return;
    }

    setIsSubmittingTx(true);

    if (needsApproval) {
      if (!vault.rdmaTokenAddress) {
        setIsSubmittingTx(false);
        pushToast({
          status: 'error',
          title: '$RDMA Token Not Configured',
          description: 'RademaVault has not locked its Montra $RDMA token address yet.',
        });
        return;
      }

      const toastId = pushToast({
        status: 'pending',
        title: 'Approving $RDMA Spend',
        description: 'Confirm ERC-20 approval in your wallet so RademaVault can stake your $RDMA.',
      });
      try {
        const txHash = await writeContractAsync({
          address: vault.rdmaTokenAddress,
          abi: ERC20_ABI,
          functionName: 'approve',
          args: [vault.vaultAddress, effectiveAmountWei],
          chainId: activeChain.id,
        });
        updateToast(toastId, {
          status: 'pending',
          title: 'Awaiting Approval Confirmation',
          txHash,
        });
        if (publicClient) {
          const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
          if (receipt.status !== 'success') throw new Error('Approval transaction reverted');
        }
        await refreshLiveWalletReads();
        setJustApproved(true);
        updateToast(toastId, {
          status: 'confirmed',
          title: '$RDMA Approved',
          description: "Allowance confirmed on Elysium. Click 'Step 2/2: Stake $RDMA' to finish staking.",
          txHash,
        });
        refreshAll();
      } catch (err) {
        updateToast(toastId, {
          status: 'error',
          title: '$RDMA Approval Failed',
          description: getReadableError(err),
        });
      } finally {
        setIsSubmittingTx(false);
      }
      return;
    }

    const fnName = mode === 'stake' ? 'stake' : 'unstake';
    const toastId = pushToast({
      status: 'pending',
      title: mode === 'stake' ? 'Staking $RDMA' : 'Unstaking $RDMA (Zero Lockup)',
      description: `Confirm RademaVault.${fnName}() in your wallet.`,
    });

    try {
      const txHash = await writeContractAsync({
        address: vault.vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: fnName,
        args: [effectiveAmountWei],
        chainId: activeChain.id,
      });
      updateToast(toastId, {
        status: 'pending',
        title: mode === 'stake' ? 'Confirming Stake on Elysium' : 'Confirming Unstake on Elysium',
        txHash,
      });
      if (publicClient) {
        const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
        if (receipt.status !== 'success') throw new Error(`Transaction ${fnName} reverted`);
      }
      await refreshLiveWalletReads();
      updateToast(toastId, {
        status: 'confirmed',
        title: mode === 'stake' ? '$RDMA Staked Successfully' : '$RDMA Returned to Wallet',
        description: `${formatTokenAmount(effectiveAmountWei.toString(), 4)} $RDMA ${mode === 'stake' ? 'now earning HYPE yield & Jackpot entries' : 'unstaked immediately'}.`,
        txHash,
      });
      setJustApproved(false);
      setAmountInput('');
      refreshAll();
    } catch (err) {
      updateToast(toastId, {
        status: 'error',
        title: mode === 'stake' ? 'Stake Failed' : 'Unstake Failed',
        description: getReadableError(err),
      });
    } finally {
      setIsSubmittingTx(false);
    }
  };

  const handleClaimPassive = async () => {
    if (!vaultConfigured || !vault?.vaultAddress) return;
    if (!isConnected || !address) {
      pushToast({
        status: 'error',
        title: 'Wallet Required',
        description: 'Connect your wallet in the top bar to claim passive HYPE yield.',
      });
      return;
    }
    if (!publicClient) {
      pushToast({
        status: 'error',
        title: 'Connecting to Elysium',
        description: 'Wait a moment for the network client to finish initializing.',
      });
      return;
    }
    const wasWrongChain = wrongChain;
    if (!(await ensureCorrectChain())) return;
    if (wasWrongChain && liveEarnedPassiveWei <= 0n) return;
    if (liveEarnedPassiveWei <= 0n) {
      pushToast({
        status: 'error',
        title: 'No Passive HYPE Accrued Yet',
        description: 'Stake $RDMA to receive 30% of vault fees streamed on-chain every second.',
      });
      return;
    }

    setIsClaimingPassive(true);
    const toastId = pushToast({
      status: 'pending',
      title: 'Claiming Passive HYPE Stream',
      description: `Confirm RademaVault.claimPassiveYield() for ${formatHypeWei(liveEarnedPassiveWei.toString(), 6)} HYPE.`,
    });

    try {
      const txHash = await writeContractAsync({
        address: vault.vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'claimPassiveYield',
        args: [],
        chainId: activeChain.id,
      });
      updateToast(toastId, {
        status: 'pending',
        title: 'Confirming Passive HYPE Claim',
        txHash,
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== 'success') {
        throw new Error('claimPassiveYield transaction reverted');
      }
      await refreshLiveWalletReads();
      updateToast(toastId, {
        status: 'confirmed',
        title: 'Passive HYPE Claimed',
        description: 'Accrued on-chain HYPE stream transferred directly to your wallet.',
        txHash,
      });
      refreshAll();
    } catch (err) {
      updateToast(toastId, {
        status: 'error',
        title: 'Passive Yield Claim Failed',
        description: getReadableError(err),
      });
    } finally {
      setIsClaimingPassive(false);
    }
  };

  const handleClaimSingle = async (row: ClaimableEpochRow) => {
    if (!vaultConfigured || !vault?.vaultAddress || !address) return;
    if (row.vetoedOnChain) {
      pushToast({
        status: 'error',
        title: `Round #${row.epochId} Vetoed`,
        description: 'This round was vetoed during its 1-hour challenge window and returned to reserve.',
      });
      return;
    }
    if (row.claimableAtSec > Math.floor(Date.now() / 1000)) {
      pushToast({
        status: 'error',
        title: `Round #${row.epochId} in 1h Challenge Window`,
        description: 'Claims unlock automatically once the optimistic challenge window elapses.',
      });
      return;
    }
    if (!publicClient) {
      pushToast({
        status: 'error',
        title: 'Connecting to Elysium',
        description: 'Wait a moment for the network client to finish initializing.',
      });
      return;
    }
    if (!(await ensureCorrectChain())) return;

    setClaimingEpochId(row.epochId);
    const toastId = pushToast({
      status: 'pending',
      title: `Claiming Round #${row.epochId} HYPE`,
      description: `Submit Merkle proof for ${formatHypeWei(row.amountWei, 4)} HYPE.`,
    });

    try {
      const txHash = await writeContractAsync({
        address: vault.vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'claimEpochReward',
        args: [BigInt(row.epochId), BigInt(row.amountWei), row.proof],
        chainId: activeChain.id,
      });
      updateToast(toastId, {
        status: 'pending',
        title: `Confirming Round #${row.epochId} Claim`,
        txHash,
      });
      if (publicClient) {
        const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
        if (receipt.status !== 'success') throw new Error('claimEpochReward transaction reverted');
      }
      updateToast(toastId, {
        status: 'confirmed',
        title: `Claimed ${formatHypeWei(row.amountWei, 4)} HYPE`,
        description: `Round #${row.epochId} reward sent directly to your wallet.`,
        txHash,
      });
      refreshAll();
      void queryClient.invalidateQueries({ queryKey: ['radema-claimable-epochs'] });
    } catch (err) {
      updateToast(toastId, {
        status: 'error',
        title: `Claim Round #${row.epochId} Failed`,
        description: getReadableError(err),
      });
    } finally {
      setClaimingEpochId(null);
    }
  };

  const handleClaimAll = async () => {
    if (!vaultConfigured || !vault?.vaultAddress || !address || unclaimedRows.length === 0) return;
    if (!publicClient) {
      pushToast({
        status: 'error',
        title: 'Connecting to Elysium',
        description: 'Wait a moment for the network client to finish initializing.',
      });
      return;
    }
    if (unclaimedRows.length === 1) {
      await handleClaimSingle(unclaimedRows[0]!);
      return;
    }
    if (!(await ensureCorrectChain())) return;

    setClaimingEpochId('all');
    const toastId = pushToast({
      status: 'pending',
      title: `Claiming ${unclaimedRows.length} Rounds`,
      description: `Claiming ${formatHypeWei(totalClaimableWei.toString(), 4)} HYPE in one transaction.`,
    });

    try {
      const txHash = await writeContractAsync({
        address: vault.vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'claimEpochRewards',
        args: [
          unclaimedRows.map((r) => BigInt(r.epochId)),
          unclaimedRows.map((r) => BigInt(r.amountWei)),
          unclaimedRows.map((r) => r.proof),
        ],
        chainId: activeChain.id,
      });
      updateToast(toastId, {
        status: 'pending',
        title: 'Confirming Batch HYPE Claim',
        txHash,
      });
      if (publicClient) {
        const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
        if (receipt.status !== 'success') throw new Error('claimEpochRewards transaction reverted');
      }
      updateToast(toastId, {
        status: 'confirmed',
        title: `Claimed ${formatHypeWei(totalClaimableWei.toString(), 4)} HYPE`,
        description: `${unclaimedRows.length} rounds settled in a single transaction.`,
        txHash,
      });
      refreshAll();
      void queryClient.invalidateQueries({ queryKey: ['radema-claimable-epochs'] });
    } catch (err) {
      updateToast(toastId, {
        status: 'error',
        title: 'Batch Claim Failed',
        description: getReadableError(err),
      });
    } finally {
      setClaimingEpochId(null);
    }
  };

  const unlockProgressPct = Math.min(
    100,
    Number((userStakedWei * 100n) / UNLOCK_THRESHOLD_WEI),
  );
  const isUnlocked = activeLiveReads
    ? activeLiveReads.stakedBalanceWei >= UNLOCK_THRESHOLD_WEI
    : Boolean(vault?.user?.unlocked || userStakedWei >= UNLOCK_THRESHOLD_WEI);

  return (
    <motion.div
      variants={PANEL_CONTAINER_VARIANTS}
      initial="hidden"
      animate="visible"
      className="flex flex-col gap-6"
    >
      {/* Clean 1-Line Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F5F2EB]">
            Earn Native HYPE
          </h1>
          <p className="mt-1 text-sm text-[#8F98AD]">
            Stake $RDMA to share 70% of Montra trading fees every 30 minutes, plus automatic entry into the HYPE Jackpot.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#2EE59D]/30 bg-[#2EE59D]/10 px-3 py-1 font-mono text-[10.5px] font-medium text-[#2EE59D]">
            <ShieldCheck className="h-3.5 w-3.5" />
            Immutable Vault · Zero Owner Sweep
          </span>

          <a
            href={montraTradeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#F5A623]/45 bg-[#F5A623]/15 px-3.5 py-1.5 font-display text-xs font-semibold text-[#FFD166] transition-all hover:border-[#F5A623]/80 hover:bg-[#F5A623]/25"
          >
            Trade $RDMA on Montra
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
          </a>
        </div>
      </div>

      {/* Fee Split Transparency + Safe Vault Reserve Overview */}
      <motion.section
        variants={PANEL_VARIANTS}
        className="radema-card-amber rounded-2xl p-5 sm:p-6"
      >
        <div className="rounded-xl border border-white/[0.06] bg-[#050608]/75 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-[#FFD166]">
              70% Reward Vault (Immutable)
            </span>
            <span className="text-[#8F98AD]">
              30% Team &amp; Compute Treasury
            </span>
          </div>

          <div className="mt-2.5 flex h-2.5 w-full overflow-hidden rounded-full border border-white/[0.08] bg-[#0B0D12]">
            <div
              className="h-full bg-gradient-to-r from-[#D9880F] via-[#F5A623] to-[#FFD166]"
              style={{ width: '70%' }}
            />
            <div className="h-full border-l border-[#050608] bg-white/[0.14]" style={{ width: '30%' }} />
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 font-mono text-[11px]">
            {[
              { label: 'Reward Vault (70%)', addr: vault?.vaultAddress },
              { label: 'Montra FeeSplitter', addr: vault?.splitterAddress },
              { label: '$RDMA Token', addr: vault?.rdmaTokenAddress },
              ...(teamTreasuryAddress
                ? [{ label: 'Team Treasury (30%)', addr: teamTreasuryAddress }]
                : []),
            ].map((item) =>
              item.addr ? (
                <a
                  key={item.label}
                  href={`${explorerBase}/address/${item.addr}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[#C5CCD9] transition-colors hover:border-[#F5A623]/40 hover:text-[#FFD166]"
                >
                  <span className="text-[10px] text-[#8F98AD]">{item.label}:</span>
                  <span className="tabular-nums">{truncateAddress(item.addr)}</span>
                  <ExternalLink className="h-3 w-3 text-[#F5A623]" />
                </a>
              ) : (
                <span
                  key={item.label}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1 text-[#8F98AD]"
                >
                  <span className="text-[10px]">{item.label}:</span>
                  <span className="text-[10px]">Awaiting Launch</span>
                </span>
              ),
            )}
          </div>
        </div>

        {/* Clean 4-Card Vault Numbers */}
        {isVaultLoading ? (
          <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="radema-shimmer h-[84px] rounded-xl border border-white/[0.05]" />
            ))}
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="flex h-full flex-col rounded-xl border border-white/[0.07] bg-[#050608]/80 px-4 py-3.5">
              <div className="text-[11px] text-[#8F98AD]">Vault HYPE Balance</div>
              <div className="mt-1 whitespace-nowrap font-mono text-lg font-semibold tabular-nums text-[#F5F2EB]">
                {vaultConfigured ? `${formatHypeWei(vault?.vaultBalanceWei, 3)} HYPE` : '—'}
              </div>
              <div className="mt-auto pt-1 text-[11px] text-[#8F98AD]">
                Reserved for Winners:{' '}
                <span className="whitespace-nowrap tabular-nums">
                  {vaultConfigured ? `${formatHypeWei(vault?.totalUnclaimedAllocatedWei, 3)} HYPE` : '—'}
                </span>
              </div>
            </div>

            <div className="flex h-full flex-col rounded-xl border border-[#F5A623]/25 bg-[#F5A623]/[0.06] px-4 py-3.5">
              <div className="text-[11px] text-[#FFD166]">Next Round Pool (10%)</div>
              <div className="mt-1 whitespace-nowrap font-mono text-lg font-semibold tabular-nums text-[#FFD166]">
                {vaultConfigured ? `${formatHypeWei(ewmrReleasableWei.toString(), 3)} HYPE` : '—'}
              </div>
              <div className="mt-auto pt-1 text-[11px] text-[#9FA8BE]">
                10% / round · 15% max cap
              </div>
            </div>

            <div className="flex h-full flex-col rounded-xl border border-white/[0.07] bg-[#050608]/80 px-4 py-3.5">
              <div className="text-[11px] text-[#8F98AD]">Pending Montra Fees</div>
              <div className="mt-1 whitespace-nowrap font-mono text-lg font-semibold tabular-nums text-[#2EE59D]">
                {vaultConfigured ? `${formatHypeWei(vault?.pendingMontraFeesWei, 4)} HYPE` : '—'}
              </div>
              <div className="mt-auto pt-1 text-[11px] text-[#8F98AD]">Ready to stream into vault</div>
            </div>

            <div className="flex h-full flex-col rounded-xl border border-white/[0.07] bg-[#050608]/80 px-4 py-3.5">
              <div className="text-[11px] text-[#8F98AD]">Total Staked $RDMA</div>
              <div className="mt-1 whitespace-nowrap font-mono text-lg font-semibold tabular-nums text-[#F5F2EB]">
                {vaultConfigured ? `${formatTokenAmount(totalStakedWei.toString())} $RDMA` : '—'}
              </div>
              <div className="mt-auto pt-1 text-[11px] text-[#8F98AD]">Zero lockup · Unstake anytime</div>
            </div>
          </div>
        )}
      </motion.section>

      {/* Autonomous Passive HYPE Stream Hero Card */}
      <motion.section
        variants={PANEL_VARIANTS}
        className="radema-glass relative overflow-hidden rounded-2xl border border-[#2EE59D]/25 bg-gradient-to-br from-[#0B1015]/95 via-[#070A0F]/95 to-[#0D0B07]/95 p-5 sm:p-6 shadow-[0_24px_60px_-28px_rgba(46,229,157,0.35)]"
      >
        {hasZeroNativeGas && (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-[#FFD166]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
            <span>
              0 HYPE detected for Elysium gas fees — add a small amount of HYPE to sign transactions.
            </span>
          </div>
        )}
        <div className="flex flex-col gap-5 xl:flex-row xl:items-center xl:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#2EE59D]/35 bg-[#2EE59D]/12 px-2.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-[#2EE59D] uppercase">
                <Zap className="h-3 w-3 shrink-0" />
                Autonomous Passive HYPE Stream
              </span>
              {isPassiveStreamActive && (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#F5A623]/30 bg-[#F5A623]/10 px-2.5 py-0.5 font-mono text-[10px] tabular-nums text-[#FFD166]">
                  <Clock className="h-3 w-3 shrink-0 text-[#F5A623]" />
                  {streamDurationHours}h Stream · {formatCountdown(streamRemainingMs)} left
                </span>
              )}
            </div>

            <h2 className="mt-2.5 font-display text-lg font-semibold tracking-tight text-[#F5F2EB]">
              Live On-Chain Staker Yield
            </h2>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[#9FA8BE]">
              30% of vault fees stream on-chain every second — instant 1-click claim, zero lockup, fully autonomous on-chain.
            </p>
            {showQueuedFeesHint && (
              <p className="mt-1.5 text-xs font-medium text-[#FFD166]">
                New Montra fees are queued — passive HYPE streams automatically once pulled.
              </p>
            )}
          </div>

          <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center xl:shrink-0">
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-[#2EE59D]/25 bg-[#050608]/85 px-4 py-3">
                <div className="text-[10.5px] text-[#8F98AD]">Claimable Passive HYPE</div>
                <div className="mt-1 whitespace-nowrap font-mono text-lg font-semibold tabular-nums text-[#2EE59D]">
                  {mounted && isConnected && vaultConfigured
                    ? `${formatHypeWei(liveEarnedPassiveWei.toString(), 6)} HYPE`
                    : '—'}
                </div>
                <div className="mt-0.5 whitespace-nowrap font-mono text-[10px] tabular-nums text-[#8F98AD]">
                  {mounted && isConnected && vaultConfigured && userPassivePerHourWei > 0n
                    ? `+${formatHypeWei(userPassivePerHourWei.toString(), 4)} HYPE/hr`
                    : 'Zero lockup · Instant claim'}
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#050608]/85 px-4 py-3">
                <div className="text-[10.5px] text-[#8F98AD]">
                  Active {streamDurationHours}h Stream Rate
                </div>
                <div className="mt-1 whitespace-nowrap font-mono text-lg font-semibold tabular-nums text-[#FFD166]">
                  {vaultConfigured
                    ? `${formatHypeWei(globalPassivePerHourWei.toString(), 4)} HYPE/hr`
                    : '—'}
                </div>
                {globalPassiveUsdPerDay !== null && (
                  <div className="mt-0.5 whitespace-nowrap font-mono text-[11px] font-medium tabular-nums text-[#2EE59D]">
                    ~{formatUsdValue(globalPassiveUsdPerDay, globalPassiveUsdPerDay >= 100 ? 0 : 2)}/day
                  </div>
                )}
                <div className="mt-0.5 whitespace-nowrap font-mono text-[10px] tabular-nums text-[#8F98AD]">
                  Pool: {vaultConfigured ? `${formatHypeWei(passivePoolReservedWei.toString(), 3)} HYPE` : '—'}
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={
                !mounted ||
                !vaultConfigured ||
                !isConnected ||
                isClaimingPassive ||
                (!wrongChain && liveEarnedPassiveWei === 0n)
              }
              onClick={() => void handleClaimPassive()}
              className="inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[#2EE59D]/55 bg-gradient-to-b from-[#2EE59D] to-[#19B97A] px-5 py-3.5 font-display text-xs font-semibold tracking-wide text-[#050608] shadow-[0_12px_28px_-12px_rgba(46,229,157,0.75)] transition-all hover:brightness-105 disabled:cursor-not-allowed disabled:border-white/[0.08] disabled:bg-white/[0.04] disabled:bg-none disabled:text-[#8F98AD] disabled:shadow-none"
            >
              {isClaimingPassive ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              ) : (
                <Zap className="h-4 w-4 shrink-0" />
              )}
              {wrongChain ? `Switch to ${activeChain.name}` : 'Claim Passive HYPE'}
            </button>
          </div>
        </div>
      </motion.section>

      {/* Interactive "If I Stake Now" Live Yield & Jackpot Simulator */}
      <motion.section
        variants={PANEL_VARIANTS}
        className="radema-card-amber rounded-2xl p-5 sm:p-6"
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Calculator className="h-4 w-4 text-[#F5A623]" />
              <h2 className="font-display text-base font-semibold text-[#F5F2EB]">
                Simulate Your HYPE Yield
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-[#9FA8BE]">
              Preview your estimated share of the live HYPE stream and 30-minute Jackpot before staking.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {SIM_PRESETS.map((preset) => {
              const isSelected = simInput.trim().replace(/,/g, '') === preset.value;
              return (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() => setSimInput(preset.value)}
                  className={`whitespace-nowrap rounded-lg border px-2.5 py-1.5 font-mono text-[11px] font-medium transition-colors ${
                    isSelected
                      ? 'border-[#F5A623]/70 bg-[#F5A623]/20 text-[#FFD166]'
                      : 'border-white/[0.08] bg-[#050608]/80 text-[#C5CCD9] hover:border-[#F5A623]/45 hover:text-[#FFD166]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="flex flex-1 items-center gap-2 rounded-xl border border-white/[0.09] bg-[#050608]/85 px-3.5 py-2.5">
            <label htmlFor="vault-sim-input" className="sr-only">
              Simulated $RDMA stake amount
            </label>
            <input
              id="vault-sim-input"
              type="text"
              inputMode="decimal"
              value={simInput}
              onChange={(e) => {
                const next = e.target.value;
                if (/^[\d,]*\.?\d*$/.test(next)) {
                  setSimInput(next);
                }
              }}
              placeholder="5000000"
              className="w-full bg-transparent font-mono text-lg font-semibold tabular-nums text-[#F5F2EB] placeholder:text-[#8F98AD]/40 focus:outline-none"
            />
            <span className="shrink-0 rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#FFD166]">
              $RDMA
            </span>
          </div>

          <button
            type="button"
            disabled={simStakeRdma <= 0}
            onClick={handleApplySimToStake}
            className="inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#F5A623]/55 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-4 py-3 font-display text-xs font-semibold text-[#050608] shadow-[0_8px_22px_-8px_rgba(245,166,35,0.65)] transition-all hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-45"
          >
            Use Amount in Stake Box
            <ArrowDownRight className="h-3.5 w-3.5 shrink-0" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-white/[0.07] bg-[#050608]/80 px-4 py-3.5">
            <div className="text-[11px] text-[#8F98AD]">Est. Pool Share</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#F5F2EB]">
              {vaultConfigured ? formatSimPct(simResult.poolSharePct) : '—'}
            </div>
            <div className="mt-1 text-[11px] text-[#8F98AD]">
              {vaultConfigured
                ? totalStakedWei === 0n && simStakeRdma > 0
                  ? 'First staker in pool'
                  : `vs ${formatTokenAmount(totalStakedWei.toString())} $RDMA staked`
                : 'Awaiting live vault state'}
            </div>
          </div>

          <div className="rounded-xl border border-[#2EE59D]/25 bg-[#050608]/80 px-4 py-3.5">
            <div className="text-[11px] text-[#8F98AD]">Est. Passive HYPE / Day</div>
            <div className="mt-1 whitespace-nowrap font-mono text-xl font-semibold tabular-nums text-[#2EE59D]">
              {vaultConfigured ? `${formatSimHype(simResult.passiveHypePerDay)} HYPE` : '—'}
            </div>
            <div className="mt-1 truncate font-mono text-[11px] tabular-nums text-[#9FA8BE]">
              {!vaultConfigured
                ? 'Awaiting live stream'
                : !simResult.isStreamActive
                  ? 'Stream idle · Awaits fee pull'
                  : simResult.passiveUsdPerDay !== null && simResult.passiveHypePerDay > 0
                    ? `~${formatUsdValue(simResult.passiveUsdPerDay, simResult.passiveUsdPerDay >= 100 ? 0 : 2)}/day · +${formatSimHype(simResult.passiveHypePerHour)}/hr`
                    : `+${formatSimHype(simResult.passiveHypePerHour)} HYPE/hr live`}
            </div>
          </div>

          <div className="rounded-xl border border-[#F5A623]/25 bg-[#050608]/80 px-4 py-3.5">
            <div className="text-[11px] text-[#FFD166]">30m Jackpot Win Odds</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#FFD166]">
              {vaultConfigured ? formatSimPct(simResult.estimatedJackpotWinOddsPct) : '—'}
            </div>
            <div className="mt-1 truncate font-mono text-[11px] tabular-nums text-[#9FA8BE]">
              Next 15% pool:{' '}
              {vaultConfigured ? `${formatSimHype(simResult.nextJackpotPoolHype)} HYPE` : '—'}
            </div>
          </div>
        </div>

        <p className="mt-3 text-[11px] leading-relaxed text-[#8F98AD]">
          Based on live {streamDurationHours}h stream rate &amp; current total staked $RDMA; dwell weight matures linearly over 4h (0% → 100%).
        </p>
      </motion.section>

      {/* Main Two-Column Console */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left Column: Stake / Unstake $RDMA */}
        <motion.section
          variants={PANEL_VARIANTS}
          className="radema-card flex flex-col gap-5 rounded-2xl p-5 sm:p-6 xl:col-span-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-[#F5F2EB]">
                Stake / Unstake $RDMA
              </h2>
              <p className="mt-0.5 text-xs text-[#8F98AD]">
                Non-custodial staking with zero lockup and instant withdrawals.
              </p>
            </div>

            <div className="inline-flex rounded-xl border border-white/[0.08] bg-[#050608]/85 p-1">
              {(['stake', 'unstake'] as const).map((tab) => {
                const active = mode === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => {
                      setMode(tab);
                      setAmountInput('');
                      setJustApproved(false);
                    }}
                    className={`relative whitespace-nowrap rounded-lg px-4 py-1.5 font-display text-xs font-semibold capitalize transition-colors ${
                      active ? 'text-[#050608]' : 'text-[#8F98AD] hover:text-[#F5F2EB]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="vault-stake-mode"
                        transition={NAV_PILL_SPRING}
                        className="absolute inset-0 rounded-lg bg-gradient-to-b from-[#FFD166] to-[#F5A623]"
                      />
                    )}
                    <span className="relative z-10">{tab}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Wallet Balances */}
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-white/[0.07] bg-[#050608]/75 p-4">
              <div className="flex items-center justify-between text-xs text-[#8F98AD]">
                <span>Wallet $RDMA</span>
                <Wallet className="h-3.5 w-3.5 text-[#8F98AD]" />
              </div>
              <div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-[#F5F2EB]">
                {mounted && isConnected && vaultConfigured
                  ? formatTokenAmount(userWalletBalanceWei.toString(), 4)
                  : '—'}
              </div>
            </div>

            <div className="rounded-xl border border-[#F5A623]/20 bg-[#F5A623]/[0.05] p-4">
              <div className="flex items-center justify-between text-xs text-[#FFD166]">
                <span>Your Staked $RDMA</span>
                <Coins className="h-3.5 w-3.5 text-[#F5A623]" />
              </div>
              <div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-[#FFD166]">
                {mounted && isConnected && vaultConfigured
                  ? formatTokenAmount(userStakedWei.toString(), 4)
                  : '—'}
              </div>
            </div>
          </div>

          {/* Zero $RDMA Balance Inline CTA Bar */}
          {mounted && isConnected && mode === 'stake' && userWalletBalanceWei === 0n && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/[0.09] px-3.5 py-2.5">
              <span className="text-xs font-medium text-[#FFD166]">
                Wallet balance is 0 $RDMA
              </span>
              <a
                href={montraTradeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#F5A623]/55 bg-[#F5A623]/20 px-3 py-1 font-display text-xs font-semibold text-[#FFD166] transition-colors hover:border-[#F5A623]/80 hover:bg-[#F5A623]/30"
              >
                Buy $RDMA on Montra
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
              </a>
            </div>
          )}

          {/* Amount Input + Quick % Buttons */}
          <div className="rounded-xl border border-white/[0.08] bg-[#050608]/85 p-4">
            <div className="flex items-center justify-between text-xs text-[#8F98AD]">
              <label htmlFor="vault-amount-input">
                {mode === 'stake' ? 'Amount to Stake' : 'Amount to Unstake'}
              </label>
              <span className="font-mono tabular-nums">
                Available:{' '}
                <strong className="text-[#F5F2EB]">
                  {mounted && isConnected && vaultConfigured
                    ? formatTokenAmount(activeMaxWei.toString(), 4)
                    : '0'}
                </strong>
              </span>
            </div>

            <div className="mt-2 flex items-center gap-2">
              <input
                ref={stakeInputRef}
                id="vault-amount-input"
                type="text"
                inputMode="decimal"
                value={amountInput}
                onChange={(e) => {
                  setAmountInput(e.target.value);
                  setJustApproved(false);
                }}
                placeholder="0.00"
                disabled={!mounted || !vaultConfigured || !isConnected || (mode === 'stake' && !stakeReady)}
                className="w-full bg-transparent font-mono text-2xl font-semibold tabular-nums text-[#F5F2EB] placeholder:text-[#8F98AD]/35 focus:outline-none disabled:opacity-50"
              />
              <span className="shrink-0 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 font-mono text-xs font-semibold text-[#FFD166]">
                $RDMA
              </span>
            </div>

            <div className="mt-3 grid grid-cols-4 gap-2">
              {[25, 50, 75, 100].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  disabled={!mounted || !vaultConfigured || !isConnected || activeMaxWei === 0n || (mode === 'stake' && !stakeReady)}
                  onClick={() => handleQuickPct(pct)}
                  className="rounded-lg border border-white/[0.08] bg-white/[0.03] py-1.5 font-mono text-[11px] font-medium text-[#C5CCD9] transition-colors hover:border-[#F5A623]/45 hover:text-[#FFD166] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {pct === 100 ? 'MAX' : `${pct}%`}
                </button>
              ))}
            </div>

            {amountTooHigh && (
              <p className="mt-2 font-mono text-[11px] text-[#FF4D6D]">
                Amount exceeds your available {mode === 'stake' ? '$RDMA wallet balance' : 'staked $RDMA'}.
              </p>
            )}
          </div>

          {/* Inline Native HYPE Gas Warning */}
          {hasZeroNativeGas && (
            <div className="flex items-start gap-2 rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-[#FFD166]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
              <span>
                0 HYPE detected for Elysium gas fees — add a small amount of HYPE to sign transactions.
              </span>
            </div>
          )}

          {/* Persistent Step 1/2 Approved Confirmation Banner */}
          {mode === 'stake' && justApproved && !needsApproval && (
            <div className="flex items-start gap-2 rounded-xl border border-[#2EE59D]/35 bg-[#2EE59D]/[0.1] px-3.5 py-2.5 text-xs leading-relaxed text-[#2EE59D]">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                Step 1 of 2 approved! Click &apos;Step 2/2: Stake $RDMA&apos; below to finish staking.
              </span>
            </div>
          )}

          {/* Primary Action CTA (Preserves enabled Switch Chain behavior even with empty amount) */}
          <button
            type="button"
            disabled={
              !vaultConfigured ||
              (mode === 'stake' && !stakeReady) ||
              !mounted ||
              !isConnected ||
              isSubmittingTx ||
              (!wrongChain &&
                (amountTooHigh ||
                  effectiveAmountWei === null ||
                  effectiveAmountWei <= 0n))
            }
            onClick={() => void handleStakeOrUnstake()}
            className="inline-flex w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-5 py-3 font-display text-sm font-semibold tracking-wide text-[#050608] shadow-[0_10px_28px_-10px_rgba(245,166,35,0.65)] transition-all hover:brightness-105 disabled:cursor-not-allowed disabled:border-white/[0.08] disabled:bg-white/[0.04] disabled:bg-none disabled:text-[#8F98AD] disabled:shadow-none"
          >
            {isSubmittingTx ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
            ) : mode === 'unstake' ? (
              <LockOpen className="h-4 w-4 shrink-0" />
            ) : (
              <Sparkles className="h-4 w-4 shrink-0" />
            )}
            {!vaultConfigured
              ? 'Vault Awaiting Launch'
              : mode === 'stake' && !stakeReady
                ? 'Awaiting Token Configuration'
                : !mounted || !isConnected
                  ? 'Connect Wallet in Top Bar'
                  : wrongChain
                    ? `Switch to ${activeChain.name}`
                    : needsApproval
                      ? 'Step 1/2: Approve $RDMA'
                      : mode === 'stake'
                        ? effectiveAmountWei !== null && effectiveAmountWei > 0n
                          ? 'Step 2/2: Stake $RDMA'
                          : 'Stake $RDMA'
                        : 'Unstake $RDMA (Instant)'}
          </button>

          {/* Hold Loyalty Boost (0% -> 100% over 4h) */}
          <div className="rounded-xl border border-white/[0.07] bg-[#050608]/75 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="h-3.5 w-3.5 text-[#F5A623]" />
                <span className="text-xs font-medium text-[#F5F2EB]">
                  Hold Loyalty Boost (0% → 100% over 4h)
                </span>
              </div>
              <span className="font-mono text-xs font-semibold tabular-nums text-[#FFD166]">
                {liveMaturityPct.toFixed(1)}%
                {remainingDwellMs > 0 && userStakedWei > 0n && (
                  <span className="ml-2 text-[10px] font-normal text-[#8F98AD]">
                    ({formatCountdown(remainingDwellMs)} left)
                  </span>
                )}
              </span>
            </div>

            <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full border border-white/[0.06] bg-white/[0.05]">
              <motion.div
                className="h-full rounded-full bg-gradient-to-r from-[#D9880F] via-[#F5A623] to-[#FFD166]"
                initial={false}
                animate={{ width: `${Math.min(100, Math.max(0, liveMaturityPct))}%` }}
                transition={{ duration: 0.45, ease: RADEMA_EASE }}
              />
            </div>

            <p className="mt-2.5 text-xs leading-relaxed text-[#8F98AD]">
              30% passive HYPE starts accruing immediately. Hold 4 hours to reach 100% weight for 30m Jackpots &amp; stake-backed agent prizes.
            </p>

            {/* Live AI Signal Unlock Progress */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-xs">
              <span className="text-[#8F98AD]">Live AI Signal Weights Unlock</span>
              {isUnlocked ? (
                <span className="inline-flex items-center gap-1 whitespace-nowrap font-mono font-semibold text-[#2EE59D]">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  Unlocked (≥ 10,000 $RDMA)
                </span>
              ) : (
                <span className="whitespace-nowrap font-mono tabular-nums text-[#FFD166]">
                  {formatTokenAmount(userStakedWei.toString(), 0)} / {UNLOCK_THRESHOLD_RDMA.toLocaleString()} $RDMA ({unlockProgressPct}%)
                </span>
              )}
            </div>
          </div>
        </motion.section>

        {/* Right Column: HYPE Jackpot & Claimable HYPE Rewards */}
        <div className="flex flex-col gap-6 xl:col-span-6">
          {/* HYPE Jackpot Card */}
          <motion.section
            variants={PANEL_VARIANTS}
            className="radema-card-amber rounded-2xl p-5 sm:p-6"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Trophy className="h-4 w-4 text-[#F5A623]" />
                  <h2 className="font-display text-base font-semibold text-[#F5F2EB]">
                    HYPE Jackpot
                  </h2>
                </div>
                <p className="mt-0.5 text-xs text-[#8F98AD]">
                  Every staked $RDMA automatically enters the 30-minute native HYPE draw (15% of round pool).
                </p>
              </div>

              <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#F5A623]/30 bg-[#050608]/80 px-3 py-1.5 font-mono text-xs tabular-nums text-[#FFD166]">
                <Clock className="h-3.5 w-3.5 text-[#F5A623]" />
                {countdownLabel}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-[#F5A623]/25 bg-[#050608]/80 p-4">
                <div className="text-xs text-[#8F98AD]">Est. Next Jackpot</div>
                <div className="mt-1 whitespace-nowrap font-mono text-xl font-semibold tabular-nums text-[#FFD166]">
                  {vaultConfigured ? `${formatHypeWei(jackpotEstimateWei.toString(), 4)} HYPE` : '—'}
                </div>
                <div className="mt-1 text-[11px] text-[#8F98AD]">
                  100% to 1 winner (&lt;10 stakers) · 60/25/15% at 10+
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#050608]/80 p-4">
                <div className="text-xs text-[#8F98AD]">Your Estimated Win Odds</div>
                <div className="mt-1 whitespace-nowrap font-mono text-xl font-semibold tabular-nums text-[#2EE59D]">
                  {isRampingWinOdds ? (
                    <>
                      <span className="text-[#FFD166]">{currentOddsPct.toFixed(2)}%</span>
                      <span className="mx-1.5 text-[#8F98AD]">→</span>
                      <span>{matureOddsPct.toFixed(2)}%</span>
                    </>
                  ) : mounted && isConnected && vaultConfigured ? (
                    `${currentOddsPct.toFixed(2)}%`
                  ) : (
                    '0.00%'
                  )}
                </div>
                <div className="mt-1 text-[11px] text-[#8F98AD]">
                  {isRampingWinOdds ? (
                    <span className="font-medium text-[#2EE59D]">
                      <span className="text-[#FFD166]">Ramps over 4h</span> · Passive HYPE streaming NOW
                    </span>
                  ) : (
                    'Verifiable on-chain blockhash draw'
                  )}
                </div>
              </div>
            </div>
          </motion.section>

          {/* Claimable HYPE Rewards Table */}
          <motion.section
            variants={PANEL_VARIANTS}
            className="radema-card flex flex-1 flex-col rounded-2xl p-5 sm:p-6"
          >
            {hasZeroNativeGas && (
              <div className="mb-4 flex items-start gap-2 rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-[#FFD166]">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                <span>
                  0 HYPE detected for Elysium gas fees — add a small amount of HYPE to sign transactions.
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <Award className="h-4 w-4 text-[#F5A623]" />
                  <h2 className="font-display text-base font-semibold text-[#F5F2EB]">
                    Claimable HYPE Rewards
                  </h2>
                </div>
                <p className="mt-0.5 text-xs text-[#8F98AD]">
                  Rewards from staking yield, Jackpot wins, and winning trading agents.
                </p>
              </div>

              <button
                type="button"
                disabled={
                  !mounted ||
                  !vaultConfigured ||
                  !isConnected ||
                  unclaimedRows.length === 0 ||
                  claimingEpochId !== null
                }
                onClick={() => void handleClaimAll()}
                className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-[#2EE59D]/40 bg-[#2EE59D]/15 px-3.5 py-2 font-display text-xs font-semibold text-[#2EE59D] transition-all hover:bg-[#2EE59D]/25 disabled:cursor-not-allowed disabled:border-white/[0.08] disabled:bg-white/[0.03] disabled:text-[#8F98AD]"
              >
                {claimingEpochId === 'all' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Coins className="h-3.5 w-3.5" />
                )}
                Claim All ({unclaimedRows.length})
                {totalClaimableWei > 0n && (
                  <span className="font-mono tabular-nums">
                    · {formatHypeWei(totalClaimableWei.toString(), 3)} HYPE
                  </span>
                )}
              </button>
            </div>

            <div className="mt-4 flex-1">
              {!mounted || !isConnected ? (
                <div className="flex h-44 flex-col items-center justify-center rounded-xl border border-white/[0.06] bg-[#050608]/65 px-4 text-center">
                  <Wallet className="h-5 w-5 text-[#F5A623]/75" />
                  <p className="mt-2 font-display text-sm font-medium text-[#F5F2EB]">
                    Connect Wallet to Check Your HYPE Rewards
                  </p>
                  <p className="mt-1 max-w-sm text-xs text-[#8F98AD]">
                    Your staking yield, Jackpot wins, and winning agent payouts load automatically after each round.
                  </p>
                </div>
              ) : claimableQuery.isLoading ? (
                <div className="flex flex-col gap-2.5">
                  <div className="radema-shimmer h-14 w-full rounded-xl" />
                  <div className="radema-shimmer h-14 w-full rounded-xl" />
                </div>
              ) : claimRows.length === 0 ? (
                <div className="flex h-44 flex-col items-center justify-center rounded-xl border border-white/[0.06] bg-[#050608]/65 px-4 text-center">
                  <ShieldCheck className="h-5 w-5 text-[#8F98AD]" />
                  <p className="mt-2 font-display text-sm font-medium text-[#F5F2EB]">
                    No Claimable Rewards Yet
                  </p>
                  <p className="mt-1 max-w-sm text-xs text-[#8F98AD]">
                    {vaultConfigured
                      ? `No finalized HYPE payouts found for ${truncateAddress(address ?? '')} across all settled rounds. Stake $RDMA or enter an agent to earn HYPE.`
                      : 'Rewards settle every 30-minute round once RademaVault finishes its first round on Elysium.'}
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {hasChallengeWindowRows && (
                    <div className="flex items-start gap-2 rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-[#FFD166]">
                      <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                      <span>
                        1-Hour Anti-Exploit Safety Window: Newly settled round prizes unlock automatically 60 minutes after settlement to protect vault funds. Your HYPE is safely reserved for you.
                      </span>
                    </div>
                  )}
                  <div className="overflow-x-auto rounded-xl border border-white/[0.06] bg-[#050608]/75">
                  <table className="w-full min-w-[520px] text-left font-mono text-xs">
                    <thead>
                      <tr className="border-b border-white/[0.06] text-[10px] tracking-[0.08em] text-[#8F98AD] uppercase">
                        <th className="px-3.5 py-2.5">Round</th>
                        <th className="px-3.5 py-2.5">Source</th>
                        <th className="px-3.5 py-2.5 text-right">HYPE</th>
                        <th className="px-3.5 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05]">
                      {claimRows.map((row) => {
                        const isRowClaiming = claimingEpochId === row.epochId;
                        const inChallengeWindow =
                          !row.claimedOnChain &&
                          !row.claimStatusUnknown &&
                          !row.vetoedOnChain &&
                          row.claimableAtSec > nowSec;
                        const challengeMinsLeft = inChallengeWindow
                          ? Math.max(1, Math.ceil((row.claimableAtSec - nowSec) / 60))
                          : 0;
                        return (
                          <tr key={row.epochId} className="hover:bg-white/[0.02]">
                            <td className="px-3.5 py-3 font-semibold tabular-nums text-[#F5F2EB]">
                              #{row.epochId}
                            </td>
                            <td className="px-3.5 py-3 text-[10px] text-[#8F98AD]">
                              <div className="flex flex-wrap gap-1.5">
                                {safeBigInt(row.entry.activeSkillWei) > 0n && (
                                  <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[#C5CCD9]">
                                    Agent Skill {formatHypeWei(row.entry.activeSkillWei, 3)}
                                  </span>
                                )}
                                {safeBigInt(row.entry.activeStakeWei) > 0n && (
                                  <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[#C5CCD9]">
                                    Agent Stake {formatHypeWei(row.entry.activeStakeWei, 3)}
                                  </span>
                                )}
                                {safeBigInt(row.entry.holderYieldWei) > 0n && (
                                  <span className="rounded bg-[#F5A623]/10 px-1.5 py-0.5 text-[#FFD166]">
                                    Yield {formatHypeWei(row.entry.holderYieldWei, 3)}
                                  </span>
                                )}
                                {safeBigInt(row.entry.superDrawWei) > 0n && (
                                  <span className="rounded bg-[#2EE59D]/12 px-1.5 py-0.5 text-[#2EE59D]">
                                    Jackpot {formatHypeWei(row.entry.superDrawWei, 3)}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3.5 py-3 text-right font-semibold tabular-nums text-[#FFD166]">
                              {formatHypeWei(row.amountWei, 4)}
                            </td>
                            <td className="px-3.5 py-3 text-right">
                              {row.claimedOnChain ? (
                                <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#2EE59D]/25 bg-[#2EE59D]/10 px-2.5 py-1 text-[10px] text-[#2EE59D]">
                                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                                  Claimed
                                </span>
                              ) : row.claimStatusUnknown ? (
                                <button
                                  type="button"
                                  onClick={() => void claimableQuery.refetch()}
                                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-[#F5A623]/40 bg-[#F5A623]/10 px-2.5 py-1 text-[10px] font-medium text-[#FFD166] transition-colors hover:bg-[#F5A623]/20"
                                >
                                  <AlertTriangle className="h-3 w-3 shrink-0" />
                                  Status Unverified · Retry
                                  <RefreshCw className="h-2.5 w-2.5 shrink-0" />
                                </button>
                              ) : row.vetoedOnChain ? (
                                <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#FF4D6D]/40 bg-[#FF4D6D]/12 px-2.5 py-1 text-[10px] font-medium text-[#FF4D6D]">
                                  <AlertTriangle className="h-3 w-3 shrink-0" />
                                  Vetoed · Returned
                                </span>
                              ) : inChallengeWindow ? (
                                <span
                                  title="1-Hour Anti-Exploit Safety Window: Newly settled round prizes unlock automatically 60 minutes after settlement to protect vault funds. Your HYPE is safely reserved for you."
                                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#F5A623]/45 bg-[#F5A623]/12 px-2.5 py-1 text-[10px] font-medium tabular-nums text-[#FFD166]"
                                >
                                  <Clock className="h-3 w-3 shrink-0 text-[#F5A623]" />
                                  Claimable in {challengeMinsLeft}m
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={!mounted || !vaultConfigured || claimingEpochId !== null}
                                  onClick={() => void handleClaimSingle(row)}
                                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/45 bg-[#F5A623]/15 px-3 py-1 text-[11px] font-semibold text-[#FFD166] transition-colors hover:bg-[#F5A623]/25 disabled:opacity-45"
                                >
                                  {isRowClaiming && <Loader2 className="h-3 w-3 shrink-0 animate-spin" />}
                                  Claim HYPE
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  </div>
                </div>
              )}
            </div>
          </motion.section>
        </div>
      </div>
    </motion.div>
  );
}
