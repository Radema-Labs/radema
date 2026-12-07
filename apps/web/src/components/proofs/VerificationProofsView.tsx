'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  useAccount,
  useChainId,
  usePublicClient,
  useSwitchChain,
  useWriteContract,
} from 'wagmi';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Fingerprint,
  Loader2,
  RefreshCw,
  Share2,
  ShieldCheck,
  Trophy,
  Zap,
} from 'lucide-react';
import { buildEpochMerkleTree, exportRunnableBot, type StrategyGenome } from '@radema/engine';
import type { TerminalSlotContext } from '@/components/TerminalShell';
import type { EpochProofSnapshot, EpochProofStrategy } from '@/lib/repo/types';
import { FEE_SPLITTER_ABI, RADEMA_VAULT_ABI } from '@/lib/vault-abi';
import { getActiveChain, getExplorerUrl } from '@/lib/chains';
import {
  formatHypeWei,
  formatSignedPct,
  formatUtcTime,
  truncateAddress,
  truncateHash,
} from '@/lib/format';
import { PANEL_CONTAINER_VARIANTS, PANEL_VARIANTS } from '@/lib/motion';
import { buildFlexShareUrl, buildOgCardImagePath } from '@/lib/og/share-urls';
import { ShareFlexModal } from '@/components/ShareFlexModal';
import { useTxToast } from '@/components/TxToastProvider';

const REDACTED_USER_DSL = '[COMMITTED — REVEALED POST-EPOCH]';

interface OnChainEpochStatus {
  merkleRoot: `0x${string}`;
  snapshotCid: `0x${string}`;
  totalPayoutWei: bigint;
  claimedAmountWei: bigint;
  finalizedAtSec: number;
  claimableAtSec: number;
  vetoed: boolean;
}

interface LocalRootCheckResult {
  epochId: number;
  localRoot: `0x${string}`;
  leafCount: number;
  error?: string;
}

function safeBigInt(val: string | undefined | null): bigint {
  if (!val) return 0n;
  try {
    return BigInt(val);
  } catch {
    return 0n;
  }
}

function getReadableError(err: unknown): string {
  if (err instanceof Error) {
    const shortMatch = err.message.match(/Details:\s*([^\n]+)/i);
    if (shortMatch?.[1]) return shortMatch[1].trim().slice(0, 160);
    return err.message.slice(0, 160);
  }
  return 'Unexpected error';
}

function triggerFileDownload(filename: string, contents: string): void {
  const blob = new Blob([contents], { type: 'text/typescript;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function CopyButton({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard API unavailable
    }
  };

  return (
    <button
      type="button"
      onClick={() => void onCopy()}
      aria-label={label ? `Copy ${label}` : 'Copy to clipboard'}
      className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] text-[#8F98AD] transition-colors hover:border-[#F5A623]/40 hover:text-[#FFD166]"
    >
      {copied ? <Check className="h-3 w-3 text-[#2EE59D]" /> : <Copy className="h-3 w-3" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

export function VerificationProofsView({
  ctx,
  initialEpochId,
}: {
  ctx: TerminalSlotContext;
  initialEpochId?: number;
}) {
  const { arena, vault, refreshAll } = ctx;

  const finalizedEpochIds = useMemo(() => {
    const idSet = new Set<number>();
    const maxVaultEpoch =
      vault?.configured && vault.currentEpochId > 0 ? vault.currentEpochId : null;
    for (const id of arena?.recentEpochIds ?? []) {
      if (id > 0 && (maxVaultEpoch === null || id <= maxVaultEpoch)) {
        idSet.add(id);
      }
    }
    const lastFin = vault?.lastFinalizedEpoch ?? 0;
    for (let id = lastFin; id >= Math.max(1, lastFin - 24); id -= 1) {
      idSet.add(id);
    }
    if (initialEpochId && initialEpochId > 0) {
      idSet.add(initialEpochId);
    }
    return [...idSet].sort((a, b) => b - a);
  }, [arena?.recentEpochIds, initialEpochId, vault?.configured, vault?.currentEpochId, vault?.lastFinalizedEpoch]);

  const [selectedEpochId, setSelectedEpochId] = useState<number | null>(
    () => (initialEpochId && initialEpochId > 0 ? initialEpochId : finalizedEpochIds[0] ?? null),
  );
  const initialEpochAppliedRef = useRef<boolean>(false);
  const [isShareOpen, setIsShareOpen] = useState<boolean>(false);
  const [isPullingFees, setIsPullingFees] = useState<boolean>(false);
  const [livePendingFees, setLivePendingFees] = useState<{ wei: string; expiresAtMs: number } | null>(null);
  const [localRootCheck, setLocalRootCheck] = useState<LocalRootCheckResult | null>(null);
  const [mounted, setMounted] = useState<boolean>(false);
  const [nowSec, setNowSec] = useState<number>(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    setMounted(true);
    const timer = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    setLocalRootCheck(null);
  }, [selectedEpochId]);

  useEffect(() => {
    if (
      initialEpochId &&
      initialEpochId > 0 &&
      !initialEpochAppliedRef.current &&
      finalizedEpochIds.includes(initialEpochId)
    ) {
      initialEpochAppliedRef.current = true;
      setSelectedEpochId(initialEpochId);
      return;
    }
    if (finalizedEpochIds.length === 0) {
      setSelectedEpochId(null);
    } else if (selectedEpochId === null || !finalizedEpochIds.includes(selectedEpochId)) {
      setSelectedEpochId(finalizedEpochIds[0] ?? null);
    }
  }, [finalizedEpochIds, initialEpochId, selectedEpochId]);

  const activeChain = useMemo(() => getActiveChain(), []);
  const explorerBase = useMemo(
    () => (vault?.explorerUrl ?? getExplorerUrl()).replace(/\/$/, ''),
    [vault?.explorerUrl],
  );
  const { isConnected } = useAccount();
  const chainId = useChainId();
  const publicClient = usePublicClient({ chainId: activeChain.id });
  const { writeContractAsync } = useWriteContract();
  const { switchChainAsync } = useSwitchChain();
  const { pushToast, updateToast } = useTxToast();

  const wrongChain = isConnected && chainId !== activeChain.id;
  const vaultConfigured = Boolean(vault?.configured && vault.vaultAddress);
  const canPullFees = Boolean(vaultConfigured && vault?.splitterAddress && vault?.configLocked);

  const proofQuery = useQuery<EpochProofSnapshot>({
    queryKey: ['radema-epoch-proof', selectedEpochId],
    enabled: selectedEpochId !== null && selectedEpochId > 0,
    queryFn: async () => {
      const res = await fetch(`/api/epochs/${selectedEpochId}/proof`, { cache: 'no-store' });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Failed to load proof for Round #${selectedEpochId}`);
      }
      return (await res.json()) as EpochProofSnapshot;
    },
  });

  const proof = proofQuery.data ?? null;

  const onChainEpochQuery = useQuery<OnChainEpochStatus | null>({
    queryKey: ['radema-onchain-epoch-root', vault?.vaultAddress ?? 'none', selectedEpochId],
    enabled: Boolean(vaultConfigured && vault?.vaultAddress && publicClient && selectedEpochId && selectedEpochId > 0),
    staleTime: 60_000,
    queryFn: async () => {
      if (!vault?.vaultAddress || !publicClient || !selectedEpochId) return null;
      const epochRecord = await publicClient.readContract({
        address: vault.vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'epochs',
        args: [BigInt(selectedEpochId)],
      });
      return {
        merkleRoot: epochRecord[0],
        snapshotCid: epochRecord[1],
        totalPayoutWei: BigInt(epochRecord[2]),
        claimedAmountWei: BigInt(epochRecord[3]),
        finalizedAtSec: Number(epochRecord[4]),
        claimableAtSec: Number(epochRecord[5]),
        vetoed: Boolean(epochRecord[6]),
      };
    },
  });

  const onChainEpoch = onChainEpochQuery.data ?? null;
  const onChainFinalized = Boolean(onChainEpoch && onChainEpoch.finalizedAtSec > 0);
  const onChainRoot = onChainFinalized ? onChainEpoch!.merkleRoot : null;
  const onChainVetoed = Boolean(onChainFinalized && onChainEpoch?.vetoed);
  const onChainInChallengeWindow = Boolean(
    mounted &&
      onChainFinalized &&
      onChainEpoch &&
      !onChainEpoch.vetoed &&
      onChainEpoch.claimableAtSec > nowSec,
  );
  const onChainChallengeMinsLeft = onChainInChallengeWindow && onChainEpoch
    ? Math.max(1, Math.ceil((onChainEpoch.claimableAtSec - nowSec) / 60))
    : 0;
  const onChainRootMatches = Boolean(
    proof &&
      onChainRoot &&
      !onChainVetoed &&
      onChainRoot.toLowerCase() === proof.merkleRoot.toLowerCase(),
  );
  const onChainRootMismatch = Boolean(
    proof &&
      onChainRoot &&
      !onChainVetoed &&
      onChainRoot.toLowerCase() !== proof.merkleRoot.toLowerCase(),
  );

  const activeLocalCheck =
    localRootCheck && proof && localRootCheck.epochId === proof.epochId
      ? localRootCheck
      : null;

  const handleRecomputeRootLocally = () => {
    if (!proof) return;
    try {
      const parsedEntries = proof.entries.map((entry) => ({
        account: entry.account,
        amountWei: BigInt(entry.amountWei),
      }));
      const { root } = buildEpochMerkleTree(proof.epochId, parsedEntries);
      setLocalRootCheck({
        epochId: proof.epochId,
        localRoot: root,
        leafCount: parsedEntries.filter((e) => e.amountWei > 0n).length,
      });
    } catch (err) {
      setLocalRootCheck({
        epochId: proof.epochId,
        localRoot: `0x${'00'.repeat(32)}`,
        leafCount: 0,
        error: err instanceof Error ? err.message : 'Failed to parse payout entries',
      });
    }
  };

  const activePayoutByWallet = useMemo(() => {
    const map = new Map<string, bigint>();
    if (!proof) return map;
    for (const entry of proof.entries) {
      const activeWei = safeBigInt(entry.activeSkillWei) + safeBigInt(entry.activeStakeWei);
      map.set(entry.account.toLowerCase(), activeWei);
    }
    return map;
  }, [proof]);

  const publicLiveStrategies = useMemo(
    () =>
      (arena?.scoredStrategies ?? []).filter(
        (s) => s.genome.dsl.trim().length > 0 && s.genome.dsl !== REDACTED_USER_DSL,
      ),
    [arena?.scoredStrategies],
  );

  const handlePullMontraFees = async () => {
    if (!vaultConfigured || !vault?.vaultAddress) return;
    if (!isConnected) {
      pushToast({
        status: 'error',
        title: 'Wallet Required',
        description: 'Connect any EVM wallet to pull accrued Montra fees into RademaVault.',
      });
      return;
    }
    if (wrongChain) {
      try {
        await switchChainAsync({ chainId: activeChain.id });
      } catch (err) {
        pushToast({
          status: 'error',
          title: `Switch to ${activeChain.name} Failed`,
          description: getReadableError(err),
        });
        return;
      }
    }

    setIsPullingFees(true);
    const toastId = pushToast({
      status: 'pending',
      title: 'Pulling Pending Montra Fees',
      description: 'Confirm in your wallet to sweep accrued Montra HYPE fees into RademaVault.',
    });

    try {
      const txHash = await writeContractAsync({
        address: vault.vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'pullMontraFees',
        args: [],
        chainId: activeChain.id,
      });
      updateToast(toastId, {
        status: 'pending',
        title: 'Confirming Fee Sweep on Elysium',
        txHash,
      });
      if (publicClient) {
        const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
        if (receipt.status !== 'success') throw new Error('pullMontraFees transaction reverted');
        if (vault.splitterAddress) {
          try {
            const owedAfter = await publicClient.readContract({
              address: vault.splitterAddress,
              abi: FEE_SPLITTER_ABI,
              functionName: 'owed',
              args: [vault.vaultAddress],
            });
            setLivePendingFees({
              wei: owedAfter.toString(),
              expiresAtMs: Date.now() + 16_000,
            });
          } catch {
            // Keep existing snapshot until next poll
          }
        }
      }
      updateToast(toastId, {
        status: 'confirmed',
        title: 'Montra Fees Pulled into RademaVault',
        description: '70% HYPE trading fees credited to the reward vault.',
        txHash,
      });
      refreshAll();
    } catch (err) {
      updateToast(toastId, {
        status: 'error',
        title: 'Pull Montra Fees Failed',
        description: getReadableError(err),
      });
    } finally {
      setIsPullingFees(false);
    }
  };

  const handleExportBot = (genome: StrategyGenome, commitmentHash?: `0x${string}`) => {
    try {
      const code = exportRunnableBot(genome, commitmentHash);
      const safeId = genome.id.toLowerCase().replace(/[^a-z0-9-_]/g, '-');
      triggerFileDownload(`radema-bot-${safeId}.ts`, code);
      pushToast({
        status: 'confirmed',
        title: `Downloaded radema-bot-${safeId}.ts`,
        description: `Standalone Hyperliquid trading bot ready for ${genome.asset}.`,
      });
    } catch (err) {
      pushToast({
        status: 'error',
        title: 'Bot Download Failed',
        description: getReadableError(err),
      });
    }
  };

  const handleExportProofStrategy = (strat: EpochProofStrategy) => {
    const genome: StrategyGenome = {
      id: strat.id,
      name: `${strat.id} (${strat.asset})`,
      description: `Post-round verified ${strat.origin} strategy from Round #${proof?.epochId ?? 0}`,
      asset: strat.asset,
      dsl: strat.canonicalDSL,
      stopLossBps: strat.stopLossBps,
      cooldownBars: strat.cooldownBars,
      origin: strat.origin,
      generation: 0,
      parentIds: [],
      wallet: strat.wallet,
      commitmentHash: strat.commitmentHash,
    };
    handleExportBot(genome, strat.commitmentHash);
  };

  return (
    <motion.div
      variants={PANEL_CONTAINER_VARIANTS}
      initial="hidden"
      animate="visible"
      className="flex flex-col gap-6"
    >
      {/* Clean 1-Line Page Header + Controls */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F5F2EB]">
            Verify Payouts
          </h1>
          <p className="mt-1 text-sm text-[#8F98AD]">
            Every HYPE payout, Merkle proof, and winning agent formula is published transparently after each round.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Round Selector */}
          <div className="flex items-center gap-2 rounded-xl border border-white/[0.09] bg-[#0B0D12]/90 px-3 py-2">
            <label
              htmlFor="proof-epoch-select"
              className="text-xs text-[#8F98AD]"
            >
              Round
            </label>
            <select
              id="proof-epoch-select"
              value={selectedEpochId ?? ''}
              disabled={finalizedEpochIds.length === 0}
              onChange={(e) => {
                const next = Number(e.target.value);
                setSelectedEpochId(Number.isInteger(next) && next > 0 ? next : null);
              }}
              className="bg-transparent font-mono text-xs font-semibold tabular-nums text-[#F5F2EB] focus:outline-none disabled:opacity-50"
            >
              {finalizedEpochIds.length === 0 ? (
                <option value="" className="bg-[#0B0D12]">
                  No Settled Rounds Yet
                </option>
              ) : (
                finalizedEpochIds.map((id) => (
                  <option key={id} value={id} className="bg-[#0B0D12]">
                    Round #{id}
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Permissionless Pull Pending Montra Fees */}
          <button
            type="button"
            disabled={!canPullFees || isPullingFees}
            onClick={() => void handlePullMontraFees()}
            title={
              canPullFees
                ? 'Permissionless: any wallet can sweep pending Montra HYPE fees into RademaVault'
                : 'Available once RademaVault is deployed and connected to Montra'
            }
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl border border-[#F5A623]/45 bg-gradient-to-b from-[#F5A623]/22 to-[#F5A623]/10 px-4 py-2 font-display text-xs font-semibold text-[#FFD166] transition-all hover:border-[#F5A623]/80 hover:bg-[#F5A623]/25 disabled:cursor-not-allowed disabled:border-white/[0.08] disabled:bg-white/[0.03] disabled:bg-none disabled:text-[#8F98AD]"
          >
            {isPullingFees ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            ) : (
              <Zap className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
            )}
            <span>Pull Pending Montra Fees</span>
            {vaultConfigured && (
              <span className="whitespace-nowrap rounded bg-[#050608]/70 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#2EE59D]">
                {formatHypeWei(
                  livePendingFees && Date.now() < livePendingFees.expiresAtMs
                    ? livePendingFees.wei
                    : vault?.pendingMontraFeesWei,
                  4,
                )}{' '}
                HYPE
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Round Settlement Proof Card */}
      <motion.section variants={PANEL_VARIANTS} className="radema-card-amber rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 pr-1">
              <Fingerprint className="h-4 w-4 shrink-0 text-[#F5A623]" />
              <h2 className="whitespace-nowrap font-display text-base font-semibold text-[#F5F2EB]">
                Settlement Proof{selectedEpochId ? ` · Round #${selectedEpochId}` : ''}
              </h2>
            </div>

            {proof && (
              <>
                {onChainVetoed && (
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#FF4D6D]/45 bg-[#FF4D6D]/15 px-3 py-1 font-mono text-[10px] font-semibold text-[#FF4D6D]">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    Epoch Vetoed
                  </span>
                )}
                {onChainRootMatches && (
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#2EE59D]/40 bg-[#2EE59D]/12 px-3 py-1 font-mono text-[10px] font-semibold text-[#2EE59D]">
                    <ShieldCheck className="h-3 w-3 shrink-0" />
                    On-Chain Root Verified
                  </span>
                )}
                {onChainInChallengeWindow && (
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#F5A623]/45 bg-[#F5A623]/15 px-3 py-1 font-mono text-[10px] font-semibold tabular-nums text-[#FFD166]">
                    <Clock className="h-3 w-3 shrink-0 text-[#F5A623]" />
                    1h Challenge Window · {onChainChallengeMinsLeft}m left
                  </span>
                )}
                {onChainRootMismatch && (
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#FF4D6D]/45 bg-[#FF4D6D]/15 px-3 py-1 font-mono text-[10px] font-semibold text-[#FF4D6D]">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    On-Chain Root Mismatch
                  </span>
                )}
                {proof.emptyActiveFallbackApplied && (
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#F5A623]/45 bg-[#F5A623]/15 px-3 py-1 font-mono text-[10px] font-semibold text-[#FFD166]">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    Fallback Active · Stakers &amp; Reserve
                  </span>
                )}
              </>
            )}
          </div>

          {proof && (
            <div className="flex flex-wrap items-center gap-2">
              {proof.finalizedTxHash && (
                <a
                  href={`${explorerBase}/tx/${proof.finalizedTxHash}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#2EE59D]/30 bg-[#2EE59D]/10 px-3 py-1 font-mono text-[10px] font-medium text-[#2EE59D] hover:bg-[#2EE59D]/20"
                >
                  On-Chain Tx
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              )}
              <button
                type="button"
                onClick={handleRecomputeRootLocally}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#F5A623]/45 bg-[#F5A623]/15 px-3 py-1 font-display text-[11px] font-semibold text-[#FFD166] transition-colors hover:border-[#F5A623]/80 hover:bg-[#F5A623]/25"
              >
                <Cpu className="h-3 w-3 shrink-0 text-[#F5A623]" />
                Recompute Root Locally
              </button>
              <button
                type="button"
                onClick={() => setIsShareOpen(true)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-white/[0.12] bg-white/[0.04] px-3 py-1 font-display text-[11px] font-semibold text-[#F5F2EB] transition-colors hover:border-[#F5A623]/55 hover:bg-[#F5A623]/15 hover:text-[#FFD166]"
              >
                <Share2 className="h-3 w-3 shrink-0 text-[#F5A623]" />
                Share Proof Card
              </button>
            </div>
          )}
        </div>

        {proofQuery.isLoading ? (
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="radema-shimmer h-20 rounded-xl" />
            <div className="radema-shimmer h-20 rounded-xl" />
            <div className="radema-shimmer h-20 rounded-xl" />
            <div className="radema-shimmer h-20 rounded-xl" />
          </div>
        ) : proofQuery.isError ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FF4D6D]/30 bg-[#FF4D6D]/10 px-4 py-3 font-mono text-xs text-[#FF4D6D]">
            <span>
              {proofQuery.error instanceof Error
                ? proofQuery.error.message
                : 'Unable to load round proof'}
            </span>
            <button
              type="button"
              onClick={() => void proofQuery.refetch()}
              className="inline-flex items-center gap-1 rounded-lg border border-[#FF4D6D]/40 px-2.5 py-1 text-[11px] hover:bg-[#FF4D6D]/20"
            >
              <RefreshCw className="h-3 w-3" />
              Retry
            </button>
          </div>
        ) : !proof ? (
          <div className="mt-4 flex flex-col items-center justify-center rounded-xl border border-white/[0.06] bg-[#050608]/70 px-6 py-12 text-center">
            <ShieldCheck className="h-6 w-6 text-[#F5A623]/75" />
            <h3 className="mt-3 font-display text-sm font-semibold text-[#F5F2EB]">
              Awaiting First Settled Round
            </h3>
            <p className="mt-1.5 max-w-lg text-xs leading-relaxed text-[#8F98AD]">
              RADEMA never fabricates proofs. As soon as Round #1 finishes its 30-minute live Hyperliquid window and settles on Elysium, its Merkle root, Jackpot winners, payout split, and full agent formulas appear here permanently.
            </p>
          </div>
        ) : (
          <div className="mt-5 flex flex-col gap-5">
            {/* Hash Verification Grid */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {[
                { label: 'Payout Merkle Root', value: proof.merkleRoot },
                { label: 'Jackpot Randomness Block Hash', value: proof.epochEndBlockHash },
                { label: 'Snapshot Digest (CID)', value: proof.snapshotCid },
                {
                  label: '30-Minute Live Window (UTC)',
                  value: `${formatUtcTime(proof.epochStartMs)} → ${formatUtcTime(proof.epochEndMs)}`,
                  noCopy: true,
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className="flex flex-col justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#050608]/80 px-4 py-3"
                >
                  <span className="text-[11px] text-[#8F98AD]">{item.label}</span>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs font-medium tabular-nums text-[#F5F2EB]">
                      {item.noCopy ? item.value : truncateHash(item.value, 16, 12)}
                    </span>
                    {!item.noCopy && <CopyButton value={item.value} label={item.label} />}
                  </div>
                </div>
              ))}
            </div>

            {/* 3-Way Cryptographic Parity Verification Readout */}
            {activeLocalCheck && (
              <div className="rounded-xl border border-white/[0.08] bg-[#050608]/90 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
                  <div className="flex items-center gap-2">
                    <Cpu className="h-3.5 w-3.5 text-[#F5A623]" />
                    <span className="font-display text-xs font-semibold text-[#F5F2EB]">
                      3-Way Cryptographic Parity Verification
                    </span>
                    <span className="font-mono text-[10px] text-[#8F98AD]">
                      ({activeLocalCheck.leafCount} payout leaves hashed in-browser)
                    </span>
                  </div>

                  {(() => {
                    if (activeLocalCheck.error) {
                      return (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FF4D6D]/45 bg-[#FF4D6D]/15 px-3 py-1 font-mono text-[10px] font-semibold text-[#FF4D6D]">
                          <AlertTriangle className="h-3 w-3" />
                          LOCAL RECOMPUTATION ERROR
                        </span>
                      );
                    }
                    const localMatchesApi =
                      activeLocalCheck.localRoot.toLowerCase() === proof.merkleRoot.toLowerCase();
                    if (onChainVetoed) {
                      return (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FF4D6D]/45 bg-[#FF4D6D]/15 px-3 py-1 font-mono text-[10px] font-semibold text-[#FF4D6D]">
                          <AlertTriangle className="h-3 w-3" />
                          EPOCH VETOED ON-CHAIN
                        </span>
                      );
                    }
                    if (vaultConfigured && onChainRoot) {
                      const allThreeMatch =
                        localMatchesApi &&
                        onChainRoot.toLowerCase() === activeLocalCheck.localRoot.toLowerCase();
                      return allThreeMatch ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#2EE59D]/45 bg-[#2EE59D]/15 px-3 py-1 font-mono text-[10px] font-semibold text-[#2EE59D]">
                          <ShieldCheck className="h-3 w-3" />
                          3-WAY CRYPTOGRAPHIC MATCH VERIFIED
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FF4D6D]/45 bg-[#FF4D6D]/15 px-3 py-1 font-mono text-[10px] font-semibold text-[#FF4D6D]">
                          <AlertTriangle className="h-3 w-3" />
                          CRYPTOGRAPHIC ROOT MISMATCH
                        </span>
                      );
                    }
                    return localMatchesApi ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-[#2EE59D]/40 bg-[#2EE59D]/12 px-3 py-1 font-mono text-[10px] font-semibold text-[#2EE59D]">
                        <ShieldCheck className="h-3 w-3" />
                        {vaultConfigured
                          ? '2-WAY LOCAL/API MATCH (PENDING ON-CHAIN)'
                          : '2-WAY LOCAL/API MATCH (PRE-VAULT)'}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FF4D6D]/45 bg-[#FF4D6D]/15 px-3 py-1 font-mono text-[10px] font-semibold text-[#FF4D6D]">
                        <AlertTriangle className="h-3 w-3" />
                        LOCAL / API ROOT MISMATCH
                      </span>
                    );
                  })()}
                </div>

                {activeLocalCheck.error ? (
                  <p className="mt-3 font-mono text-xs text-[#FF4D6D]">{activeLocalCheck.error}</p>
                ) : (
                  <div className="mt-3 grid grid-cols-1 gap-2.5 lg:grid-cols-3">
                    {[
                      {
                        label: '1. Local Browser Recomputed Root',
                        value: activeLocalCheck.localRoot,
                        copyable: true,
                      },
                      {
                        label: '2. API Published Root',
                        value: proof.merkleRoot,
                        copyable: true,
                      },
                      {
                        label: '3. On-Chain Elysium Root',
                        value: onChainRoot
                          ? onChainRoot
                          : vaultConfigured
                            ? onChainEpochQuery.isLoading
                              ? 'Reading Elysium RPC…'
                              : 'Not Yet Finalized On-Chain'
                            : 'Pre-Vault (Unconfigured)',
                        copyable: Boolean(onChainRoot),
                      },
                    ].map((row) => (
                      <div
                        key={row.label}
                        className="flex flex-col justify-between gap-1.5 rounded-lg border border-white/[0.06] bg-[#0B0D12]/90 px-3 py-2.5"
                      >
                        <span className="text-[10.5px] text-[#8F98AD]">{row.label}</span>
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-mono text-[11px] font-medium tabular-nums text-[#F5F2EB]">
                            {row.copyable ? truncateHash(row.value, 14, 10) : row.value}
                          </span>
                          {row.copyable && <CopyButton value={row.value} label={row.label} />}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Payout Breakdown */}
            <div>
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#C5CCD9]">
                  Round HYPE Payout Split
                </span>
                <span className="font-mono text-xs tabular-nums text-[#FFD166]">
                  Total Paid: <strong>{formatHypeWei(proof.totalEpochPayoutWei, 4)} HYPE</strong>
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
                {[
                  { label: 'Agent Skill (27.5%)', wei: proof.activeSkillPoolWei, tone: 'text-[#2EE59D]' },
                  { label: 'Agent Staked (27.5%)', wei: proof.activeStakePoolWei, tone: 'text-[#2EE59D]' },
                  {
                    label: 'Passive Stream (30%)',
                    wei: proof.holderYieldPoolWei,
                    tone: 'text-[#FFD166]',
                    streamNote: safeBigInt(proof.holderYieldPoolWei) === 0n ? 'On-Chain O(1)' : undefined,
                  },
                  { label: 'HYPE Jackpot (15%)', wei: proof.superDrawPoolWei, tone: 'text-[#F5A623]' },
                  {
                    label: 'Vault Reserve',
                    wei: proof.unallocatedReserveWei,
                    tone: 'text-[#C5CCD9]',
                    extraClass: 'col-span-2 md:col-span-1',
                  },
                ].map((pool) => (
                  <div
                    key={pool.label}
                    className={`rounded-xl border border-white/[0.06] bg-[#050608]/75 px-3.5 py-3 ${pool.extraClass ?? ''}`}
                  >
                    <div className="text-[11px] text-[#8F98AD]">{pool.label}</div>
                    <div className={`mt-1 whitespace-nowrap font-mono text-sm font-semibold tabular-nums ${pool.tone}`}>
                      {pool.streamNote ?? `${formatHypeWei(pool.wei, 4)} HYPE`}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* HYPE Jackpot Winners */}
            <div className="rounded-xl border border-white/[0.06] bg-[#050608]/70 p-4">
              <div className="flex items-center gap-2 text-xs font-medium text-[#FFD166]">
                <Trophy className="h-3.5 w-3.5 text-[#F5A623]" />
                HYPE Jackpot Winners
              </div>

              {proof.superDrawWinners.length === 0 ? (
                <p className="mt-2 text-xs text-[#8F98AD]">
                  No eligible stakers qualified for the HYPE Jackpot in Round #{proof.epochId}.
                </p>
              ) : (
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {proof.superDrawWinners.map((winner) => (
                    <div
                      key={`${winner.rank}-${winner.account}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[#F5A623]/20 bg-[#F5A623]/[0.05] px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-[10px] text-[#FFD166]">
                          Winner #{winner.rank}
                        </div>
                        <a
                          href={`${explorerBase}/address/${winner.account}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-0.5 inline-flex items-center gap-1 font-mono text-xs text-[#F5F2EB] hover:text-[#FFD166]"
                        >
                          {truncateAddress(winner.account)}
                          <ExternalLink className="h-3 w-3 text-[#8F98AD]" />
                        </a>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <span className="font-mono text-xs font-semibold tabular-nums text-[#2EE59D]">
                          +{formatHypeWei(winner.amountWei, 4)} HYPE
                        </span>
                        <CopyButton value={winner.account} label={`Winner #${winner.rank}`} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </motion.section>

      {/* Published Post-Round Agent Formulas */}
      {proof && proof.strategies.length > 0 && (
        <motion.section variants={PANEL_VARIANTS} className="radema-card rounded-2xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-4">
            <div>
              <h2 className="font-display text-base font-semibold text-[#F5F2EB]">
                Published Round #{proof.epochId} Agent Formulas
              </h2>
              <p className="mt-0.5 text-xs text-[#8F98AD]">
                Revealed transparently once the round closes so anyone can audit or download the winning trading bot.
              </p>
            </div>
            <span className="rounded-full border border-white/[0.08] bg-[#050608]/80 px-3 py-1 font-mono text-[11px] tabular-nums text-[#8F98AD]">
              {proof.strategies.length} Agents
            </span>
          </div>

          <div className="mt-4 overflow-x-auto rounded-xl border border-white/[0.06] bg-[#050608]/75">
            <table className="w-full min-w-[920px] text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-white/[0.06] text-[10px] tracking-[0.08em] text-[#8F98AD] uppercase">
                  <th className="px-4 py-3">Agent</th>
                  <th className="px-4 py-3">Revealed Formula</th>
                  <th className="px-4 py-3">Commit Hash</th>
                  <th className="px-4 py-3 text-right">Sharpe</th>
                  <th className="px-4 py-3 text-center">Result</th>
                  <th className="px-4 py-3 text-right">HYPE Won</th>
                  <th className="px-4 py-3 text-right">Trading Bot</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {proof.strategies.map((strat) => {
                  const payoutWei = strat.wallet
                    ? (activePayoutByWallet.get(strat.wallet.toLowerCase()) ?? 0n)
                    : 0n;
                  return (
                    <tr key={strat.id} className="align-middle hover:bg-white/[0.02]">
                      <td className="px-4 py-3.5">
                        <div className="font-semibold text-[#F5F2EB]">{strat.id}</div>
                        <div className="mt-1 flex items-center gap-1.5 text-[10px]">
                          <span className="rounded bg-[#F5A623]/15 px-1.5 py-0.5 text-[#FFD166]">
                            {strat.asset}
                          </span>
                          <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[#9FA8BE]">
                            {strat.origin === 'user' ? 'User Agent' : 'Protocol AI'}
                          </span>
                        </div>
                      </td>
                      <td className="max-w-[300px] px-4 py-3.5">
                        <div className="break-all text-[11px] leading-relaxed text-[#C5CCD9]">
                          {strat.canonicalDSL}
                        </div>
                        <div className="mt-1.5">
                          <CopyButton value={strat.canonicalDSL} label={`${strat.id} formula`} />
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        {strat.commitmentHash ? (
                          <div className="flex flex-col gap-1">
                            <span className="tabular-nums text-[11px] text-[#C5CCD9]">
                              {truncateHash(strat.commitmentHash, 10, 8)}
                            </span>
                            <CopyButton
                              value={strat.commitmentHash}
                              label={`${strat.id} commit hash`}
                            />
                          </div>
                        ) : (
                          <span className="text-[11px] text-[#8F98AD]">Public AI</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right tabular-nums text-[#F5F2EB]">
                        {strat.epochSharpe.toFixed(2)}
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                            strat.passedGate
                              ? 'border border-[#2EE59D]/30 bg-[#2EE59D]/10 text-[#2EE59D]'
                              : 'border border-white/[0.08] bg-white/[0.03] text-[#8F98AD]'
                          }`}
                        >
                          {strat.passedGate && <CheckCircle2 className="h-3 w-3" />}
                          {strat.passedGate ? 'Qualified' : 'Eliminated'}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-right font-semibold tabular-nums text-[#FFD166]">
                        {payoutWei > 0n ? `${formatHypeWei(payoutWei.toString(), 4)}` : '—'}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <button
                          type="button"
                          onClick={() => handleExportProofStrategy(strat)}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/40 bg-[#F5A623]/12 px-3 py-1.5 font-display text-[11px] font-semibold text-[#FFD166] transition-colors hover:bg-[#F5A623]/25"
                        >
                          <Download className="h-3 w-3 shrink-0" />
                          Export bot.ts
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </motion.section>
      )}

      {/* Downloadable Public & Genesis Trading Bots */}
      <motion.section variants={PANEL_VARIANTS} className="radema-card rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-4">
          <div>
            <div className="flex items-center gap-2">
              <Code2 className="h-4 w-4 text-[#F5A623]" />
              <h2 className="font-display text-base font-semibold text-[#F5F2EB]">
                Live Protocol AI Trading Bots
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-[#8F98AD]">
              Export any public arena agent as a standalone Hyperliquid TypeScript bot. User-submitted formulas remain private until their round ends.
            </p>
          </div>
        </div>

        {publicLiveStrategies.length === 0 ? (
          <p className="mt-4 text-xs text-[#8F98AD]">
            Waiting for live arena agents to sync before exporting bots.
          </p>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
            {publicLiveStrategies.slice(0, 8).map((strat) => (
              <div
                key={strat.genome.id}
                className="flex flex-col justify-between gap-3 rounded-xl border border-white/[0.07] bg-[#050608]/75 p-4 transition-colors hover:border-[#F5A623]/30"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate font-display text-sm font-semibold text-[#F5F2EB]">
                        {strat.genome.name}
                      </span>
                      <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-[#FFD166]">
                        {strat.genome.asset}
                      </span>
                    </div>
                    <span
                      className={`shrink-0 whitespace-nowrap font-mono text-xs font-semibold tabular-nums ${
                        strat.simulation.netReturnPct >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                      }`}
                    >
                      {formatSignedPct(strat.simulation.netReturnPct, 2)}
                    </span>
                  </div>

                  <p className="mt-2 break-all rounded-lg border border-white/[0.05] bg-[#0B0D12]/90 px-3 py-2 font-mono text-[11px] text-[#9FA8BE]">
                    {strat.genome.dsl}
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.05] pt-3 font-mono text-[11px] tabular-nums text-[#8F98AD]">
                  <div className="flex items-center gap-3">
                    <span>Sharpe {strat.epochSharpe.toFixed(2)}</span>
                    <span>SL {(strat.genome.stopLossBps / 100).toFixed(1)}%</span>
                    <span>Cooldown {strat.genome.cooldownBars}m</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleExportBot(strat.genome, strat.genome.commitmentHash)}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/40 bg-[#F5A623]/12 px-3 py-1.5 font-display text-[11px] font-semibold text-[#FFD166] transition-colors hover:bg-[#F5A623]/25"
                  >
                    <Download className="h-3 w-3 shrink-0" />
                    Export bot.ts
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </motion.section>

      {proof && (
        <ShareFlexModal
          open={isShareOpen}
          onClose={() => setIsShareOpen(false)}
          title={`Round #${proof.epochId} Settlement Proof`}
          subtitle={`${formatHypeWei(proof.totalEpochPayoutWei, 4)} HYPE paid · Merkle root ${truncateHash(proof.merkleRoot, 10, 8)}`}
          cardImageUrl={buildOgCardImagePath({ epochId: proof.epochId })}
          sharePath={buildFlexShareUrl('', { epochId: proof.epochId })}
          shareText={`RADEMA Round #${proof.epochId} settled on-chain: ${formatHypeWei(proof.totalEpochPayoutWei, 2)} HYPE distributed with verified Merkle proof (${truncateHash(proof.merkleRoot, 8, 6)}).`}
          downloadFilename={`radema-round-${proof.epochId}-proof.png`}
          copyLinkLabel="Copy Proof Link"
        />
      )}
    </motion.div>
  );
}
