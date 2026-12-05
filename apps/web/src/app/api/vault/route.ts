import { NextRequest, NextResponse } from 'next/server';
import { isAddress, type Address } from 'viem';
import { getActiveChain, getExplorerUrl, MONTRA_ADDRESSES } from '@/lib/chains';
import type { VaultPassiveStreamSnapshot, VaultUserSnapshot } from '@/lib/api-types';
import { ERC20_ABI, FEE_SPLITTER_ABI, RADEMA_VAULT_ABI } from '@/lib/vault-abi';
import { checkRateLimit, extractClientIp } from '@/lib/runtime/rate-limit';
import {
  createElysiumPublicClient,
  getConfiguredVaultAddress,
  STAKER_UNLOCK_THRESHOLD_WEI,
} from '@/lib/runtime/tick-service';

export const dynamic = 'force-dynamic';

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

const CACHE_TTL_MS = 15_000;
const MAX_GLOBAL_CACHE_ENTRIES = 64;
const MAX_WALLET_CACHE_ENTRIES = 2000;
const EWMR_RELEASE_BPS = 1_000n; // 10% per 30m round (matching settlement.ts, strictly within 15% on-chain cap)
const BPS_DENOM = 10_000n;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const;

interface VaultGlobalSnapshot {
  configured: boolean;
  chainId: number;
  chainName: string;
  explorerUrl: string;
  vaultAddress: Address | null;
  splitterAddress: Address | null;
  rdmaTokenAddress: Address | null;
  configLocked: boolean;
  vaultBalanceWei: string;
  availableReserveWei: string;
  ewmrReleasableWei: string;
  maxEpochPayoutWei: string;
  totalStakedWei: string;
  totalUnclaimedAllocatedWei: string;
  pendingMontraFeesWei: string;
  currentEpochId: number;
  lastFinalizedEpoch: number;
  epochStartSec: number;
  epochEndSec: number;
  passiveStream: VaultPassiveStreamSnapshot;
  montraAddresses: typeof MONTRA_ADDRESSES;
  fetchedAtMs: number;
}

const ZERO_PASSIVE_STREAM: VaultPassiveStreamSnapshot = {
  passivePoolReservedWei: '0',
  accountedArenaReserveWei: '0',
  pendingPassiveNoStakersWei: '0',
  rewardRateScaled: '0',
  streamPeriodFinishSec: 0,
  streamDurationSec: 0,
  optimisticClaimDelaySec: 0,
};

const globalVaultCache = new Map<string, { expiresAtMs: number; data: VaultGlobalSnapshot }>();
const walletVaultCache = new Map<string, { expiresAtMs: number; data: VaultUserSnapshot }>();

function setBoundedCache<T>(
  map: Map<string, { expiresAtMs: number; data: T }>,
  key: string,
  value: { expiresAtMs: number; data: T },
  maxEntries: number,
  nowMs: number,
): void {
  if (map.size >= maxEntries) {
    for (const [k, entry] of map) {
      if (entry.expiresAtMs <= nowMs) {
        map.delete(k);
      }
    }
    while (map.size >= maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

async function fetchGlobalVaultSnapshot(
  vaultAddress: Address,
  nowMs: number,
): Promise<VaultGlobalSnapshot> {
  const key = vaultAddress.toLowerCase();
  const cached = globalVaultCache.get(key);
  if (cached && cached.expiresAtMs > nowMs) {
    return cached.data;
  }

  const chain = getActiveChain();
  const client = createElysiumPublicClient();

  const [
    vaultBalanceWei,
    availableReserveWei,
    maxEpochPayoutWei,
    totalStakedWei,
    totalUnclaimedAllocatedWei,
    currentEpochIdBig,
    lastFinalizedEpochBig,
    configLocked,
    rdmaTokenAddr,
    splitterAddr,
    passivePoolReservedWei,
    accountedArenaReserveWei,
    pendingPassiveNoStakersWei,
    rewardRateScaled,
    streamPeriodFinishSec,
    streamDurationSec,
    optimisticClaimDelaySec,
  ] = await Promise.all([
    client.getBalance({ address: vaultAddress }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'availableReserve',
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'maxEpochPayout',
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'totalStaked',
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'totalUnclaimedAllocated',
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'currentEpochId',
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'lastFinalizedEpoch',
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'configLocked',
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'rdmaToken',
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'montraSplitter',
    }),
    client
      .readContract({
        address: vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'passivePoolReserved',
      })
      .catch(() => 0n),
    client
      .readContract({
        address: vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'accountedArenaReserve',
      })
      .catch(() => 0n),
    client
      .readContract({
        address: vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'pendingPassiveNoStakers',
      })
      .catch(() => 0n),
    client
      .readContract({
        address: vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'rewardRateScaled',
      })
      .catch(() => 0n),
    client
      .readContract({
        address: vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'streamPeriodFinish',
      })
      .catch(() => 0n),
    client
      .readContract({
        address: vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'STREAM_DURATION',
      })
      .catch(() => 0n),
    client
      .readContract({
        address: vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'OPTIMISTIC_CLAIM_DELAY',
      })
      .catch(() => 0n),
  ]);

  const currentEpochId = Number(currentEpochIdBig);
  const [epochStartSec, epochEndSec] =
    currentEpochId > 0
      ? await Promise.all([
          client.readContract({
            address: vaultAddress,
            abi: RADEMA_VAULT_ABI,
            functionName: 'epochStartTime',
            args: [BigInt(currentEpochId)],
          }),
          client.readContract({
            address: vaultAddress,
            abi: RADEMA_VAULT_ABI,
            functionName: 'epochEndTime',
            args: [BigInt(currentEpochId)],
          }),
        ])
      : [0n, 0n];

  const effectiveSplitter =
    splitterAddr && splitterAddr !== ZERO_ADDRESS
      ? splitterAddr
      : process.env.NEXT_PUBLIC_MONTRA_SPLITTER_ADDRESS &&
          isAddress(process.env.NEXT_PUBLIC_MONTRA_SPLITTER_ADDRESS)
        ? process.env.NEXT_PUBLIC_MONTRA_SPLITTER_ADDRESS
        : null;

  let pendingMontraFeesWei = 0n;
  if (effectiveSplitter) {
    try {
      pendingMontraFeesWei = await client.readContract({
        address: effectiveSplitter,
        abi: FEE_SPLITTER_ABI,
        functionName: 'owed',
        args: [vaultAddress],
      });
    } catch {
      pendingMontraFeesWei = 0n;
    }
  }

  const effectiveRdmaToken =
    rdmaTokenAddr && rdmaTokenAddr !== ZERO_ADDRESS
      ? rdmaTokenAddr
      : process.env.NEXT_PUBLIC_RDMA_TOKEN_ADDRESS &&
          isAddress(process.env.NEXT_PUBLIC_RDMA_TOKEN_ADDRESS)
        ? process.env.NEXT_PUBLIC_RDMA_TOKEN_ADDRESS
        : null;

  const ewmrReleasableWei = (availableReserveWei * EWMR_RELEASE_BPS) / BPS_DENOM;

  const data: VaultGlobalSnapshot = {
    configured: true,
    chainId: chain.id,
    chainName: chain.name,
    explorerUrl: getExplorerUrl(),
    vaultAddress,
    splitterAddress: effectiveSplitter,
    rdmaTokenAddress: effectiveRdmaToken,
    configLocked,
    vaultBalanceWei: vaultBalanceWei.toString(),
    availableReserveWei: availableReserveWei.toString(),
    ewmrReleasableWei: ewmrReleasableWei.toString(),
    maxEpochPayoutWei: maxEpochPayoutWei.toString(),
    totalStakedWei: totalStakedWei.toString(),
    totalUnclaimedAllocatedWei: totalUnclaimedAllocatedWei.toString(),
    pendingMontraFeesWei: pendingMontraFeesWei.toString(),
    currentEpochId,
    lastFinalizedEpoch: Number(lastFinalizedEpochBig),
    epochStartSec: Number(epochStartSec),
    epochEndSec: Number(epochEndSec),
    passiveStream: {
      passivePoolReservedWei: BigInt(passivePoolReservedWei).toString(),
      accountedArenaReserveWei: BigInt(accountedArenaReserveWei).toString(),
      pendingPassiveNoStakersWei: BigInt(pendingPassiveNoStakersWei).toString(),
      rewardRateScaled: BigInt(rewardRateScaled).toString(),
      streamPeriodFinishSec: Number(streamPeriodFinishSec),
      streamDurationSec: Number(streamDurationSec),
      optimisticClaimDelaySec: Number(optimisticClaimDelaySec),
    },
    montraAddresses: MONTRA_ADDRESSES,
    fetchedAtMs: nowMs,
  };

  setBoundedCache(
    globalVaultCache,
    key,
    { expiresAtMs: nowMs + CACHE_TTL_MS, data },
    MAX_GLOBAL_CACHE_ENTRIES,
    nowMs,
  );
  return data;
}

async function fetchWalletVaultSnapshot(
  vaultAddress: Address,
  wallet: Address,
  currentEpochId: number,
  rdmaTokenAddress: Address | null,
  nowMs: number,
): Promise<VaultUserSnapshot> {
  const key = `${vaultAddress.toLowerCase()}:${wallet.toLowerCase()}:${currentEpochId}`;
  const cached = walletVaultCache.get(key);
  if (cached && cached.expiresAtMs > nowMs) {
    return cached.data;
  }

  const client = createElysiumPublicClient();
  const [
    dwellResult,
    commitmentHash,
    nextCommitmentHash,
    rdmaWalletBalance,
    rdmaAllowance,
    earnedPassiveWei,
  ] = await Promise.all([
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'currentDwellProgress',
      args: [wallet],
    }),
    currentEpochId > 0
      ? client.readContract({
          address: vaultAddress,
          abi: RADEMA_VAULT_ABI,
          functionName: 'commitments',
          args: [BigInt(currentEpochId), wallet],
        })
      : Promise.resolve(null),
    client
      .readContract({
        address: vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'commitments',
        args: [BigInt(currentEpochId + 1), wallet],
      })
      .catch(() => null),
    rdmaTokenAddress
      ? client
          .readContract({
            address: rdmaTokenAddress,
            abi: ERC20_ABI,
            functionName: 'balanceOf',
            args: [wallet],
          })
          .catch(() => 0n)
      : Promise.resolve(0n),
    rdmaTokenAddress
      ? client
          .readContract({
            address: rdmaTokenAddress,
            abi: ERC20_ABI,
            functionName: 'allowance',
            args: [wallet, vaultAddress],
          })
          .catch(() => 0n)
      : Promise.resolve(0n),
    client
      .readContract({
        address: vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'earnedPassive',
        args: [wallet],
      })
      .catch(() => 0n),
  ]);

  const [stakedBalance, weightedEntryTime, maturityBps] = dwellResult;
  const data: VaultUserSnapshot = {
    wallet,
    stakedBalanceWei: BigInt(stakedBalance).toString(),
    weightedEntryTimeSec: Number(weightedEntryTime),
    maturityBps: Number(maturityBps),
    unlocked: BigInt(stakedBalance) >= STAKER_UNLOCK_THRESHOLD_WEI,
    rdmaWalletBalanceWei: BigInt(rdmaWalletBalance).toString(),
    rdmaAllowanceWei: BigInt(rdmaAllowance).toString(),
    earnedPassiveWei: BigInt(earnedPassiveWei).toString(),
    currentEpochCommitment: commitmentHash,
    nextEpochCommitment: nextCommitmentHash,
  };

  setBoundedCache(
    walletVaultCache,
    key,
    { expiresAtMs: nowMs + CACHE_TTL_MS, data },
    MAX_WALLET_CACHE_ENTRIES,
    nowMs,
  );
  return data;
}

export async function GET(request: NextRequest) {
  const chain = getActiveChain();
  const vaultAddress = getConfiguredVaultAddress();
  const rawWallet = request.nextUrl.searchParams.get('wallet')?.trim() ?? '';
  const wallet: Address | null = rawWallet && isAddress(rawWallet) ? rawWallet : null;

  if (rawWallet) {
    const ip = extractClientIp(request);
    const limit = checkRateLimit('vault:wallet', ip, 60, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded for wallet vault reads' },
        {
          status: 429,
          headers: {
            ...PRIVATE_NO_STORE,
            'Retry-After': String(limit.retryAfterSec),
          },
        },
      );
    }
  }

  if (!vaultAddress) {
    const unconfigured: VaultGlobalSnapshot & { user: null } = {
      configured: false,
      chainId: chain.id,
      chainName: chain.name,
      explorerUrl: getExplorerUrl(),
      vaultAddress: null,
      splitterAddress: null,
      rdmaTokenAddress: null,
      configLocked: false,
      vaultBalanceWei: '0',
      availableReserveWei: '0',
      ewmrReleasableWei: '0',
      maxEpochPayoutWei: '0',
      totalStakedWei: '0',
      totalUnclaimedAllocatedWei: '0',
      pendingMontraFeesWei: '0',
      currentEpochId: 0,
      lastFinalizedEpoch: 0,
      epochStartSec: 0,
      epochEndSec: 0,
      passiveStream: ZERO_PASSIVE_STREAM,
      montraAddresses: MONTRA_ADDRESSES,
      fetchedAtMs: Date.now(),
      user: null,
    };
    return NextResponse.json(unconfigured, { status: 200, headers: PRIVATE_NO_STORE });
  }

  try {
    const nowMs = Date.now();
    const globalSnapshot = await fetchGlobalVaultSnapshot(vaultAddress, nowMs);
    const user = wallet
      ? await fetchWalletVaultSnapshot(
          vaultAddress,
          wallet,
          globalSnapshot.currentEpochId,
          globalSnapshot.rdmaTokenAddress,
          nowMs,
        )
      : null;

    return NextResponse.json({ ...globalSnapshot, user }, { status: 200, headers: PRIVATE_NO_STORE });
  } catch (err) {
    console.error('[RADEMA] GET /api/vault RPC error:', err);
    return NextResponse.json(
      { configured: true, error: 'Vault RPC temporarily unavailable' },
      { status: 502, headers: PRIVATE_NO_STORE },
    );
  }
}
