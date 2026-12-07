import type { Address } from 'viem';
import type { AssetSymbol } from '@radema/engine';
import type {
  AgentBrainSnapshot,
  BattleEvent,
  BenchmarkAnchor,
  LiveAnchor,
  PublicQueuedStrategy,
  RecentCandle,
  WalletClaimRecord,
} from '@/lib/repo/types';
import type { PublicArenaState } from '@/lib/runtime/tick-service';
import type { MONTRA_ADDRESSES } from '@/lib/chains';

export type {
  ActiveRoundPickSummary,
  GradedPickemRecord,
  GradedPickStatus,
  PickemApiResponse,
  PickemCrowdDistribution,
  PickemCrowdShare,
  PickemStats,
  PickemWindow,
  SpectatorIdentityKind,
} from '@/lib/runtime/pickem';
export type {
  HallOfFameAgentEntry,
  HallOfFameApiResponse,
  HallOfFamePredictorEntry,
} from '@/lib/runtime/hall-of-fame';

export const REDACTED_USER_DSL = '[COMMITTED — REVEALED POST-EPOCH]' as const;

export type TerminalTab = 'arena' | 'forge' | 'vault' | 'proofs';
export type ArenaRosterTab = 'cards' | 'users' | 'queue' | 'hof' | 'table' | 'tree' | 'grid';
export type ArenaUnitMode = 'usd' | 'pct';
export type ArenaStageMode = 'track' | 'equity' | 'candles';

export interface CloneTemplate {
  sourceName: string;
  asset: AssetSymbol;
  dsl: string;
  stopLossBps: number;
  cooldownBars: number;
  autoPreview?: boolean;
}

export interface TerminalDeepLink {
  tab?: TerminalTab;
  agentId?: string;
  cloneAgentId?: string;
  epochId?: number;
}

export interface ArenaApiResponse extends PublicArenaState {
  queuedStrategies: PublicQueuedStrategy[];
  liveAnchors: Record<string, LiveAnchor>;
  benchmarkAnchor: BenchmarkAnchor | null;
  battleEvents: BattleEvent[];
  recentCandles: Partial<Record<AssetSymbol, RecentCandle[]>>;
  agentBrains: Record<string, AgentBrainSnapshot>;
  unlocked: boolean;
  sessionWallet: Address | null;
  ephemeral: boolean;
}

export interface VaultUserSnapshot {
  wallet: Address;
  stakedBalanceWei: string;
  weightedEntryTimeSec: number;
  maturityBps: number;
  unlocked: boolean;
  rdmaWalletBalanceWei: string;
  rdmaAllowanceWei: string;
  earnedPassiveWei: string;
  currentEpochCommitment: `0x${string}` | null;
  nextEpochCommitment?: `0x${string}` | null;
}

export interface VaultPassiveStreamSnapshot {
  passivePoolReservedWei: string;
  accountedArenaReserveWei: string;
  pendingPassiveNoStakersWei: string;
  rewardRateScaled: string;
  streamPeriodFinishSec: number;
  streamDurationSec: number;
  optimisticClaimDelaySec: number;
}

export interface VaultClaimsApiResponse {
  wallet: Address;
  claims: WalletClaimRecord[];
}

export interface VaultApiResponse {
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
  ewmrReleasableWei?: string;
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
  user: VaultUserSnapshot | null;
}
