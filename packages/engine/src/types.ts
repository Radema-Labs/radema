export const ASSETS = ['HYPE', 'BTC', 'ETH', 'SOL'] as const;
export type AssetSymbol = (typeof ASSETS)[number];

export const FEATURE_1N_NAMES = [
  'ret',
  'ema',
  'zscore',
  'vol',
  'volume_z',
  'hl_range',
  'pressure',
  'funding_z',
  'funding_delta',
  'basis_z',
  'efficiency',
  'vwap_z',
  'wick_skew',
] as const;
export type Feature1N = (typeof FEATURE_1N_NAMES)[number];

export type BinaryOp = '+' | '-' | '*' | '/';
export type UnaryFn = 'tanh' | 'abs' | 'sign';
export type BinaryFn = 'min' | 'max';

export type AstNode =
  | { kind: 'num'; value: number }
  | { kind: 'neg'; arg: AstNode }
  | { kind: 'bin'; op: BinaryOp; left: AstNode; right: AstNode }
  | { kind: 'fn1'; fn: UnaryFn; arg: AstNode }
  | { kind: 'fn2'; fn: BinaryFn; a: AstNode; b: AstNode }
  | { kind: 'clip'; x: AstNode; lo: AstNode; hi: AstNode }
  | { kind: 'if_gt'; a: AstNode; b: AstNode; thenBranch: AstNode; elseBranch: AstNode }
  | { kind: 'funding' }
  | { kind: 'basis' }
  | { kind: 'feat1n'; fn: Feature1N; n: number }
  | { kind: 'beta_spread'; refAsset: AssetSymbol; n: number }
  | { kind: 'lead_ret'; refAsset: AssetSymbol; n: number }
  | { kind: 'ntz'; x: AstNode; delta: number };

export interface Candle5m {
  t: number;
  T: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface FundingPoint {
  time: number;
  fundingRate: number;
  premium?: number;
}

export interface AlignedAssetSeries {
  asset: AssetSymbol;
  candles: Candle5m[];
  fundingByBar: number[];
  hourlyFunding: FundingPoint[];
  fundingRates: Float64Array;
  fundingPremiums: Float64Array;
  fundingGridStartMs: number;
  evalStartIndex: number;
  evalBars: number;
  matchedEvalBars?: number;
  hasFinalEvalBar?: boolean;
}

export interface AlignedMarketBundle {
  fetchedAtMs: number;
  cutoffMs: number;
  evalStartMs: number;
  evalEndMs: number;
  series: Record<AssetSymbol, AlignedAssetSeries>;
}

export type StrategyOrigin = 'genesis' | 'symbolic' | 'llm' | 'user';

export interface StrategyGenome {
  id: string;
  name: string;
  description: string;
  asset: AssetSymbol;
  dsl: string;
  stopLossBps: number;
  cooldownBars: number;
  origin: StrategyOrigin;
  generation: number;
  parentIds: string[];
  mutationOp?: string;
  wallet?: `0x${string}`;
  commitmentHash?: `0x${string}`;
  createdAtMs?: number;
}

export interface SimulationResult {
  returns: number[];
  positions: number[];
  equityCurve: number[];
  timestamps: number[];
  activeBars: number;
  totalTurnover: number;
  netReturnPct: number;
  grossReturnPct: number;
  feeDragPct: number;
  fundingPnlPct: number;
  maxDrawdown: number;
  meanAbsPosition?: number;
  rebalanceBars?: number;
  normalizedMaxDrawdown?: number;
  realizedVol: number;
  stopLossTriggers: number;
  lastSignal: number;
}

export interface ScoredStrategy {
  genome: StrategyGenome;
  simulation: SimulationResult;
  epochSharpe: number;
  annualizedSharpe: number;
  tStat: number;
  epochMmc: number;
  annualizedMmc: number;
  subWinPos: number;
  subWindowPosRatio: number;
  maxDrawdown: number;
  returnStd: number;
  passedMaxDrawdown: boolean;
  passedSubWindows: boolean;
  passedTStat: boolean;
  passedGate: boolean;
  uniqueness: number;
  qualityScore: number;
  pureSkillWeight: number;
  stakeBackedWeight: number;
  projectedPayoutWei?: bigint;
}

export interface EpochPayoutEntry {
  account: `0x${string}`;
  amountWei: bigint;
  activeSkillWei: bigint;
  activeStakeWei: bigint;
  holderYieldWei: bigint;
  superDrawWei: bigint;
}

export interface SuperDrawWinner {
  account: `0x${string}`;
  amountWei: bigint;
  rank: number;
}

export interface EpochSettlement {
  epochId: number;
  epochEndBlockHash: `0x${string}`;
  epochBudgetWei: bigint;
  totalEpochPayoutWei: bigint;
  unallocatedReserveWei: bigint;
  activeSkillPoolWei: bigint;
  activeStakePoolWei: bigint;
  holderYieldPoolWei: bigint;
  superDrawPoolWei: bigint;
  emptyActiveFallbackApplied: boolean;
  superDrawWinners: SuperDrawWinner[];
  entries: EpochPayoutEntry[];
  merkleRoot: `0x${string}`;
  proofs: Record<string, `0x${string}`[]>;
}

export type EnsembleSourceMode = 'VERIFIED_OOS' | 'BENCHMARK_WARMUP';
export type EnsembleBias = 'LONG' | 'SHORT' | 'NEUTRAL';
export type ConvictionBand = 'LOW' | 'MEDIUM' | 'HIGH';
export type VolRegime = 'CALM' | 'NORMAL' | 'ELEVATED' | 'STRESS';

export interface EnsembleContributor {
  strategyId: string;
  name: string;
  weight: number;
  position: number;
  qualityScore: number;
}

export interface EnsembleSignal {
  asset: AssetSymbol;
  mode: EnsembleSourceMode;
  bias: EnsembleBias;
  consensusPos: number | null;
  agreement: number;
  conviction: number | null;
  convictionBand: ConvictionBand;
  volRegime: VolRegime;
  volRatio: number;
  contributingCount: number;
  unlocked: boolean;
  contributors: EnsembleContributor[];
}

export interface MapElitesCell {
  turnoverBin: number;
  volBin: number;
  strategyId: string;
  genome: StrategyGenome;
  fitness: number;
  qualityScore: number;
  netReturnPct: number;
  updatedAtMs: number;
}

export interface MapElitesArchive {
  gridSize: number;
  cells: Record<string, MapElitesCell>;
}

export interface MutationCandidate {
  genome: StrategyGenome;
  origin: 'symbolic' | 'llm';
  mutationOp: string;
  parentIds: string[];
  rationale: string;
  mutationDiff: string;
  diffSummary: string;
}
