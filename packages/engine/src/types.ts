export const CRYPTO_ASSETS = ['HYPE', 'BTC', 'ETH', 'SOL'] as const;
export const WALL_STREET_ASSETS = ['NVDA', 'TSLA', 'SP500', 'OIL'] as const;
export const ASSETS = [...CRYPTO_ASSETS, ...WALL_STREET_ASSETS] as const;
export type AssetSymbol = (typeof ASSETS)[number];
export type MarketCategory = 'crypto' | 'wallstreet';

export interface MarketSpec {
  symbol: AssetSymbol;
  hlCoin: string;
  dex: string | null;
  category: MarketCategory;
  label: string;
  shortName: string;
  priceDecimals: number;
  defaultRefAsset: AssetSymbol;
}

export const MARKET_SPECS: Record<AssetSymbol, MarketSpec> = {
  HYPE: {
    symbol: 'HYPE',
    hlCoin: 'HYPE',
    dex: null,
    category: 'crypto',
    label: 'Hyperliquid',
    shortName: 'HYPE',
    priceDecimals: 3,
    defaultRefAsset: 'BTC',
  },
  BTC: {
    symbol: 'BTC',
    hlCoin: 'BTC',
    dex: null,
    category: 'crypto',
    label: 'Bitcoin',
    shortName: 'BTC',
    priceDecimals: 1,
    defaultRefAsset: 'ETH',
  },
  ETH: {
    symbol: 'ETH',
    hlCoin: 'ETH',
    dex: null,
    category: 'crypto',
    label: 'Ethereum',
    shortName: 'ETH',
    priceDecimals: 2,
    defaultRefAsset: 'BTC',
  },
  SOL: {
    symbol: 'SOL',
    hlCoin: 'SOL',
    dex: null,
    category: 'crypto',
    label: 'Solana',
    shortName: 'SOL',
    priceDecimals: 2,
    defaultRefAsset: 'BTC',
  },
  NVDA: {
    symbol: 'NVDA',
    hlCoin: 'xyz:NVDA',
    dex: 'xyz',
    category: 'wallstreet',
    label: 'Nvidia 24/7 Perp',
    shortName: 'NVDA',
    priceDecimals: 2,
    defaultRefAsset: 'SP500',
  },
  TSLA: {
    symbol: 'TSLA',
    hlCoin: 'xyz:TSLA',
    dex: 'xyz',
    category: 'wallstreet',
    label: 'Tesla 24/7 Perp',
    shortName: 'TSLA',
    priceDecimals: 2,
    defaultRefAsset: 'SP500',
  },
  SP500: {
    symbol: 'SP500',
    hlCoin: 'xyz:SP500',
    dex: 'xyz',
    category: 'wallstreet',
    label: 'S&P 500 24/7 Perp',
    shortName: 'S&P 500',
    priceDecimals: 1,
    defaultRefAsset: 'NVDA',
  },
  OIL: {
    symbol: 'OIL',
    hlCoin: 'xyz:BRENTOIL',
    dex: 'xyz',
    category: 'wallstreet',
    label: 'Brent Oil 24/7 Perp',
    shortName: 'BRENT OIL',
    priceDecimals: 3,
    defaultRefAsset: 'SP500',
  },
};

const HL_COIN_TO_ASSET: ReadonlyMap<string, AssetSymbol> = (() => {
  const map = new Map<string, AssetSymbol>();
  for (const asset of ASSETS) {
    const spec = MARKET_SPECS[asset];
    map.set(spec.symbol.toLowerCase(), asset);
    map.set(spec.hlCoin.toLowerCase(), asset);
    const colonIdx = spec.hlCoin.indexOf(':');
    if (colonIdx !== -1) {
      map.set(spec.hlCoin.slice(colonIdx + 1).toLowerCase(), asset);
    }
  }
  return map;
})();

const UNIQUE_HIP3_DEXES: readonly string[] = Object.freeze(
  Array.from(
    new Set(
      ASSETS.map((asset) => MARKET_SPECS[asset].dex).filter((dex): dex is string => dex !== null),
    ),
  ),
);

const NY_SESSION_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function getHyperliquidCoin(asset: AssetSymbol): string {
  return MARKET_SPECS[asset].hlCoin;
}

export function getAssetFromHyperliquidCoin(hlCoin: string): AssetSymbol | null {
  if (typeof hlCoin !== 'string') {
    return null;
  }
  return HL_COIN_TO_ASSET.get(hlCoin.trim().toLowerCase()) ?? null;
}

export function getMarketCategory(asset: AssetSymbol): MarketCategory {
  return MARKET_SPECS[asset].category;
}

export function isWallStreetAsset(asset: AssetSymbol): boolean {
  return MARKET_SPECS[asset].category === 'wallstreet';
}

export function getUniqueHip3Dexes(): string[] {
  return [...UNIQUE_HIP3_DEXES];
}

export interface WallStreetSessionStatus {
  isNyseOpen: boolean;
  isWeekend: boolean;
  badge: string;
  headline: string;
}

export function getWallStreetMarketStatus(nowMs = Date.now()): WallStreetSessionStatus {
  const parts = NY_SESSION_FORMATTER.formatToParts(new Date(nowMs));
  let weekday = '';
  let hour = 0;
  let minute = 0;
  for (const part of parts) {
    if (part.type === 'weekday') {
      weekday = part.value;
    } else if (part.type === 'hour') {
      const parsed = Number(part.value);
      hour = parsed === 24 ? 0 : parsed;
    } else if (part.type === 'minute') {
      minute = Number(part.value);
    }
  }

  if (weekday === 'Sat' || weekday === 'Sun') {
    return {
      isNyseOpen: false,
      isWeekend: true,
      badge: 'WEEKEND GAP ORACLE · NYSE CLOSED',
      headline: 'Wall Street Closed — AI Trading 24/7',
    };
  }

  const minutes = hour * 60 + minute;
  if (minutes >= 9 * 60 + 30 && minutes < 16 * 60) {
    return {
      isNyseOpen: true,
      isWeekend: false,
      badge: 'NYSE OPEN · HL HIP-3 LIVE',
      headline: 'Wall Street & Hyperliquid Live',
    };
  }

  return {
    isNyseOpen: false,
    isWeekend: false,
    badge: 'NYSE CLOSED · HL HIP-3 24/7 LIVE',
    headline: 'After-Hours Wall Street AI Live',
  };
}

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
  degradedAssets?: AssetSymbol[];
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
