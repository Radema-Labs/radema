import type {
  AssetSymbol,
  EnsembleSignal,
  MapElitesArchive,
  ScoredStrategy,
  StrategyGenome,
  StrategyOrigin,
} from '@radema/engine';

export type MarketFeedStatus = 'LIVE' | 'STALE' | 'INITIALIZING';

export interface MarketSnapshotSummary {
  asset: AssetSymbol;
  lastPrice: number;
  windowStartPrice?: number;
  change30mPct: number;
  /** @deprecated Legacy alias kept for persisted snapshots prior to 30m rename */
  change4hPct?: number;
  hourlyFundingRate: number;
  volRatio: number;
  barTimestampMs: number;
}

export type SerializedScoredStrategy = Omit<ScoredStrategy, 'projectedPayoutWei'> & {
  projectedPayoutWei?: string;
};

export interface LineageNode {
  id: string;
  name: string;
  asset: AssetSymbol;
  dsl: string;
  origin: StrategyOrigin;
  generation: number;
  parentIds: string[];
  mutationOp?: string;
  mutationDiff?: string;
  rationale?: string;
  qualityScore: number;
  epochSharpe: number;
  netReturnPct: number;
  passedGate: boolean;
  createdAtMs: number;
}

export interface LineageEdge {
  parentId: string;
  childId: string;
  mutationOp: string;
  mutationDiff: string;
  createdAtMs: number;
}

export interface LiveAnchor {
  strategyId: string;
  asset: AssetSymbol;
  lastClosePx: number;
  livePosition: -1 | 0 | 1;
  positionWeight: number;
  entryPx: number;
  stopLossBps: number;
  barsHeld: number;
}

export interface BenchmarkAnchor {
  asset: 'HYPE';
  lastClosePx: number;
  initialClosePx: number;
}

export type BattleEventType =
  | 'OPEN_LONG'
  | 'OPEN_SHORT'
  | 'FLIP_LONG'
  | 'FLIP_SHORT'
  | 'CLOSE'
  | 'MUTATION'
  | 'USER_ENTRY';

export interface BattleEvent {
  id: string;
  type: BattleEventType;
  timestampMs: number;
  strategyId?: string;
  strategyName: string;
  asset: AssetSymbol;
  price?: number;
  detail: string;
}

export interface RecentCandle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface BrainFeatureReading {
  key: string;
  label: string;
  rawValue: number;
  displayValue: string;
  normalized: number;
  polarity: 'bullish' | 'bearish' | 'neutral';
}

export interface AgentTradeMarker {
  barIndex: number;
  timestampMs: number;
  price: number;
  side: 'LONG' | 'SHORT' | 'CLOSE';
}

export interface AgentBrainSnapshot {
  strategyId: string;
  asset: AssetSymbol;
  inputs: BrainFeatureReading[];
  conviction: number;
  livePosition: -1 | 0 | 1;
  dominantDriver: string;
  plainThought: string;
  tradeMarkers: AgentTradeMarker[];
}

export interface ArenaState {
  version: number;
  currentEpochId: number;
  epochStartMs: number;
  epochEndMs: number;
  lastTickAtMs: number | null;
  lastMutationAtMs: number | null;
  marketStatus: MarketFeedStatus;
  marketError: string | null;
  marketSnapshots: MarketSnapshotSummary[];
  genomes: StrategyGenome[];
  scoredStrategies: SerializedScoredStrategy[];
  archive: MapElitesArchive;
  ensembleSignals: EnsembleSignal[];
  lineageNodes: LineageNode[];
  lineageEdges: LineageEdge[];
  recentEpochIds: number[];
  knownStakers?: `0x${string}`[];
  lastStakerScanBlock?: string;
  liveAnchors?: Record<string, LiveAnchor>;
  benchmarkAnchor?: BenchmarkAnchor | null;
  protocolTradeEvents?: BattleEvent[];
  recentCandles?: Partial<Record<AssetSymbol, RecentCandle[]>>;
  agentBrains?: Record<string, AgentBrainSnapshot>;
}

export interface UserStrategyEntry {
  id: string;
  epochId: number;
  wallet: `0x${string}`;
  dsl: string;
  asset: AssetSymbol;
  stopLossBps: number;
  cooldownBars: number;
  salt: `0x${string}`;
  commitmentHash: `0x${string}`;
  committedAtMs: number;
  name?: string;
  description?: string;
}

export interface PublicQueuedStrategy {
  id: string;
  name: string;
  wallet: `0x${string}`;
  asset: AssetSymbol;
  stopLossBps: number;
  cooldownBars: number;
  commitmentHash: `0x${string}`;
  committedAt: number;
  epochId: number;
}

export interface EpochProofPayoutEntry {
  account: `0x${string}`;
  amountWei: string;
  activeSkillWei: string;
  activeStakeWei: string;
  holderYieldWei: string;
  superDrawWei: string;
}

export interface EpochProofStrategy {
  id: string;
  wallet?: `0x${string}`;
  origin: StrategyOrigin;
  asset: AssetSymbol;
  canonicalDSL: string;
  stopLossBps: number;
  cooldownBars: number;
  commitmentHash?: `0x${string}`;
  salt?: `0x${string}`;
  epochSharpe: number;
  epochMmc: number;
  tStat: number;
  maxDrawdown: number;
  subWinPos: number;
  passedGate: boolean;
  uniqueness: number;
  qualityScore: number;
  netReturnPct: number;
}

export type EpochProofStatus = 'PENDING' | 'FINALIZED';

export interface WalletClaimRecord {
  epochId: number;
  amountWei: string;
  proof: `0x${string}`[];
  entry: EpochProofPayoutEntry;
  merkleRoot: `0x${string}`;
  settledAtMs: number;
  finalizedTxHash?: `0x${string}`;
}

export interface EpochProofSnapshot {
  epochId: number;
  status?: EpochProofStatus;
  settledAtMs: number;
  epochStartMs: number;
  epochEndMs: number;
  epochEndBlockNumber?: number;
  epochEndBlockHash: `0x${string}`;
  snapshotCid: `0x${string}`;
  merkleRoot: `0x${string}`;
  epochBudgetWei: string;
  totalEpochPayoutWei: string;
  unallocatedReserveWei: string;
  activeSkillPoolWei: string;
  activeStakePoolWei: string;
  holderYieldPoolWei: string;
  superDrawPoolWei: string;
  emptyActiveFallbackApplied: boolean;
  superDrawWinners: Array<{
    account: `0x${string}`;
    amountWei: string;
    rank: number;
  }>;
  entries: EpochProofPayoutEntry[];
  proofs: Record<string, `0x${string}`[]>;
  strategies: EpochProofStrategy[];
  finalizedTxHash?: `0x${string}`;
}

export interface PickemRecord {
  spectatorId?: string;
  epochId: number;
  strategyId: string;
  strategyName: string;
  asset: AssetSymbol;
  createdAtMs: number;
}

export interface StoredPickemRecord extends PickemRecord {
  spectatorId: string;
}

export class DuplicateStrategyError extends Error {
  readonly epochId: number;
  readonly wallet: string;

  constructor(epochId: number, wallet: string) {
    super(`Wallet ${wallet} has already committed a strategy for epoch ${epochId}`);
    this.name = 'DuplicateStrategyError';
    this.epochId = epochId;
    this.wallet = wallet;
  }
}

export interface StateRepository {
  getArenaState(): Promise<ArenaState | null>;
  saveArenaState(state: ArenaState): Promise<void>;
  addUserStrategy(entry: UserStrategyEntry): Promise<void>;
  getUserStrategies(epochId: number): Promise<UserStrategyEntry[]>;
  saveEpochProof(proof: EpochProofSnapshot): Promise<void>;
  getEpochProof(epochId: number): Promise<EpochProofSnapshot | null>;
  getEpochProofsBatch(epochIds: number[]): Promise<EpochProofSnapshot[]>;
  listPendingEpochProofs(): Promise<EpochProofSnapshot[]>;
  listEpochIds(): Promise<number[]>;
  listEpochProofsForWallet(wallet: `0x${string}`): Promise<WalletClaimRecord[]>;
  savePickemPick(record: StoredPickemRecord): Promise<{ created: boolean; record: StoredPickemRecord }>;
  listPickemPicksBySpectator(spectatorId: string, limit?: number): Promise<StoredPickemRecord[]>;
  listRecentPickemPicks(limit?: number): Promise<StoredPickemRecord[]>;
  listPickemPicksForEpochs(
    epochIds: number[],
    limit?: number,
    perEpochLimit?: number,
  ): Promise<StoredPickemRecord[]>;
  getPickemEpochCounts(epochId: number): Promise<Record<string, number>>;
  withTickLock?<T>(fn: () => Promise<T>): Promise<T | null>;
  isEphemeral(): boolean;
}
