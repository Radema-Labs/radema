import {
  createPublicClient,
  createWalletClient,
  encodePacked,
  http,
  isAddress,
  keccak256,
  toBytes,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  ASSETS,
  BAR_MS,
  canonicalPrint,
  computeEnsembleSignals,
  createEmptyMapElitesArchive,
  createFeatureContext,
  EPOCH_BARS,
  evaluateStrategy,
  fetchAlignedMarketBundle,
  GENESIS_GENOMES,
  isWallStreetAsset,
  MARKET_SPECS,
  mutateWithOptionalLLM,
  parseRademaDSL,
  PREVIEW_BARS,
  runStrategyDiagnostics,
  scoreEpochStrategies,
  settleEpoch,
  updateMapElitesArchive,
  type AlignedMarketBundle,
  type AssetSymbol,
  type AstNode,
  type EnsembleSignal,
  type FeatureContext,
  type PublicPeerSimulation,
  type ScoredStrategy,
  type StakerWeightInput,
  type StrategyDiagnosticsResult,
  type StrategyGenome,
  type StrategyOrigin,
} from '@radema/engine';
import { getActiveChain, getRpcUrl } from '@/lib/chains';
import { REDACTED_USER_DSL } from '@/lib/api-types';
import { RADEMA_VAULT_ABI } from '@/lib/vault-abi';
import {
  getRepository,
  type AgentBrainSnapshot,
  type ArenaState,
  type BattleEvent,
  type BattleEventType,
  type BenchmarkAnchor,
  type EpochProofSnapshot,
  type EpochProofStrategy,
  type LineageEdge,
  type LineageNode,
  type LiveAnchor,
  type MarketSnapshotSummary,
  type PublicQueuedStrategy,
  type RecentCandle,
  type SerializedScoredStrategy,
  type StateRepository,
  type UserStrategyEntry,
} from '@/lib/repo';
import {
  buildAgentBrainsFromBundle,
  buildRecentCandlesFromBundle,
  extractAgentBrain,
} from './agent-brain';

export { extractAgentBrain };

export const DIAGNOSTIC_PREVIEW_BADGE = 'DIAGNOSTIC ONLY — NOT SCORED' as const;
export { REDACTED_USER_DSL };
export const STAKER_UNLOCK_THRESHOLD_WEI = 10_000n * 10n ** 18n;
export const DEFAULT_EPOCH_DURATION_MS = 30 * 60 * 1000; // 30 minutes (30 x 1m bars)
export const EPOCH_DURATION_MS = EPOCH_BARS * BAR_MS; // 30 minutes (30 x 1m bars)
export const MUTATION_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes (3 fresh mutations per round)
export const LAZY_REFRESH_STALE_MS = 60 * 1000; // 1 minute for fresh 1m live charts & tape
export const MAX_LINEAGE_NODES = 120;
export const MAX_EVOLVED_GENOMES = 48;
export const MAX_EVOLVED_PER_ASSET = 5;

const DEFAULT_GENESIS_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
const PREVIEW_BUNDLE_CACHE_TTL_MS = 60_000;
const ONCHAIN_READ_CACHE_TTL_MS = 15_000;
const MAX_STAKER_BALANCE_CACHE_ENTRIES = 500;
const STAKED_LOG_CHUNK_BLOCKS = 50_000n;
const MULTICALL_BATCH_SIZE = 400;
const MULTICALL_MAX_CONCURRENCY = 6;
const MULTICALL_FALLBACK_CONCURRENCY = 10;
const SETTLEMENT_CANDLE_GRACE_MS = 15_000;
const MAX_HISTORICAL_SETTLE_AGE_MS = 4_800 * BAR_MS;
const SETTLEMENT_MIN_REAL_BAR_COVERAGE = 0.9;
const MAX_CATCHUP_EPOCHS_PER_TICK = 8;
const CATCHUP_TIME_BUDGET_MS = 25_000;
const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as const;

interface PreviewPeersCacheEntry {
  cacheKey: string;
  simulatedPublicPeers: PublicPeerSimulation[];
  ghostPeer: StrategyGenome & { origin: Exclude<StrategyOrigin, 'user'> };
  ghostEntry: PublicPeerSimulation;
  ghostScored: ScoredStrategy | undefined;
}

type SeriesWithCoverage = AlignedMarketBundle['series'][AssetSymbol] & {
  matchedEvalBars?: number;
  hasFinalEvalBar?: boolean;
};

let activeSettlementPromise: Promise<TickResult> | null = null;
let activeRefreshPromise: Promise<TickResult> | null = null;
let previewBundleCache: {
  cutoffMs: number;
  fetchedAtMs: number;
  bundle: AlignedMarketBundle;
  featureContext: FeatureContext;
} | null = null;
let previewPeersCache: PreviewPeersCacheEntry | null = null;
const currentEpochIdCache = new Map<string, { epochId: number; expiresAtMs: number }>();
const stakerBalanceCache = new Map<string, { stakedWei: bigint; expiresAtMs: number }>();

export class SettlementAbortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettlementAbortError';
  }
}

export interface TickOptions {
  repo?: StateRepository;
  nowMs?: number;
  fetcher?: typeof fetch;
  forceMutation?: boolean;
  allowSettlement?: boolean;
}

export interface TickResult {
  state: ArenaState;
  mutated: boolean;
  settledEpochId: number | null;
}

export interface PreviewAttribution {
  grossReturnPct: number;
  feeDragPct: number;
  fundingPnlPct: number;
  netReturnPct: number;
}

export interface PreviewGhostLeader {
  id: string;
  name: string;
  asset: AssetSymbol;
  origin: Exclude<StrategyOrigin, 'user'>;
  netReturnPct: number;
  qualityScore: number;
  epochSharpe: number;
  equityCurve: number[];
  deltaNetReturnPct: number;
  deltaQualityScore: number;
}

export interface PreviewSimulationResult {
  diagnosticBadge: typeof DIAGNOSTIC_PREVIEW_BADGE;
  canonicalDSL: string;
  astStats: {
    nodes: number;
    depth: number;
  };
  metrics: {
    netReturnPct: number;
    epochSharpe: number;
    annualizedSharpe: number;
    tStat: number;
    maxDrawdown: number;
    subWinPos: number;
    activeBars: number;
    totalTurnover: number;
    realizedVol: number;
    stopLossTriggers: number;
    passedGate: boolean;
  };
  attribution: PreviewAttribution;
  ghostLeader: PreviewGhostLeader;
  diagnostics: StrategyDiagnosticsResult;
  equityCurve: number[];
  timestamps: number[];
  lastSignal: number;
  marketStatus: 'LIVE';
}

export type PublicScoredStrategy = Omit<SerializedScoredStrategy, 'simulation'> & {
  simulation: Omit<SerializedScoredStrategy['simulation'], 'lastSignal' | 'positions'> & {
    lastSignal?: number;
    positions?: number[];
  };
};

export type PublicArenaState = Omit<
  ArenaState,
  | 'scoredStrategies'
  | 'knownStakers'
  | 'lastStakerScanBlock'
  | 'liveAnchors'
  | 'benchmarkAnchor'
  | 'protocolTradeEvents'
  | 'recentCandles'
  | 'agentBrains'
> & {
  scoredStrategies: PublicScoredStrategy[];
  liveAnchors: Record<string, LiveAnchor>;
  benchmarkAnchor: BenchmarkAnchor | null;
  recentCandles: Partial<Record<AssetSymbol, RecentCandle[]>>;
  agentBrains: Record<string, AgentBrainSnapshot>;
};

const LIVE_POS_THRESHOLD = 0.05;
const MAX_PROTOCOL_TRADE_EVENTS = 45;
const MAX_PUBLIC_BATTLE_EVENTS = 30;

function clampPositionWeight(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return raw < -1 ? -1 : raw > 1 ? 1 : raw;
}

function toDiscreteLivePosition(raw: number | undefined): -1 | 0 | 1 {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  if (raw > LIVE_POS_THRESHOLD) return 1;
  if (raw < -LIVE_POS_THRESHOLD) return -1;
  return 0;
}

// Mirrors simulator.ts stop-loss cooldown tracking to determine whether the forming bar is forced flat.
function isFormingBarInCooldown(item: ScoredStrategy): boolean {
  const { stopLossTriggers, positions, returns } = item.simulation;
  const { stopLossBps, cooldownBars } = item.genome;
  if (stopLossTriggers <= 0 || cooldownBars <= 0 || positions.length === 0) {
    return false;
  }
  const slThreshold = stopLossBps > 0 ? stopLossBps / 10_000 : 0;
  if (slThreshold <= 0) return false;

  let cooldownLeft = 0;
  let tradeEq = 1;
  let tradePeak = 1;
  let prevPos = 0;
  const len = Math.min(positions.length, returns.length);

  for (let k = 0; k < len; k += 1) {
    const pos = positions[k]!;
    const rk = returns[k]!;
    if (cooldownLeft > 0) {
      cooldownLeft -= 1;
    }
    if (Math.abs(pos) < 1e-6 || (prevPos !== 0 && Math.sign(pos) !== Math.sign(prevPos))) {
      tradeEq = 1;
      tradePeak = 1;
    }
    if (Math.abs(pos) >= 1e-6) {
      tradeEq *= 1 + rk;
      if (tradeEq > tradePeak) tradePeak = tradeEq;
      if (tradePeak > 0 && 1 - tradeEq / tradePeak >= slThreshold) {
        cooldownLeft = cooldownBars;
        tradeEq = 1;
        tradePeak = 1;
      }
    }
    prevPos = pos;
  }

  return cooldownLeft > 0;
}

function formatEventPrice(asset: AssetSymbol, price: number): string {
  if (!Number.isFinite(price) || price <= 0) return '0.00';
  const digits = MARKET_SPECS[asset]?.priceDecimals ?? 2;
  return price.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

const MUTATION_OP_DESCRIPTIONS: Record<string, string> = {
  subtree_crossover: 'blended signals from two top agents',
  lookback_perturb: 'tuned lookback window timing',
  const_jitter: 'adaptive parameter mutation',
  op_swap: 'swapped signal logic operator',
  regime_gate_wrap: 'added volatility regime filter',
  llm_semantic: 'AI semantic strategy redesign',
};

function describeMutationOp(mutationOp?: string): string {
  if (mutationOp && mutationOp in MUTATION_OP_DESCRIPTIONS) {
    return MUTATION_OP_DESCRIPTIONS[mutationOp]!;
  }
  return 'adaptive parameter mutation';
}

function buildLiveAnchorsFromBundle(
  scored: readonly ScoredStrategy[],
  bundle: AlignedMarketBundle,
): Record<string, LiveAnchor> {
  const anchors: Record<string, LiveAnchor> = {};

  for (const item of scored) {
    const asset = item.genome.asset;
    const series = bundle.series[asset];
    if (!series || series.candles.length === 0) continue;
    const candles = series.candles;
    const evalStart = series.evalStartIndex;
    const positions = item.simulation.positions;
    const len = positions.length;

    const lastCandleIdx =
      len > 0 ? Math.min(evalStart + len - 1, candles.length - 1) : candles.length - 1;
    const lastClosePx = lastCandleIdx >= 0 ? (candles[lastCandleIdx]?.c ?? 0) : 0;

    // Forming-bar position comes from post-close lastSignal unless stop-loss cooldown forces flat.
    const inCooldown = isFormingBarInCooldown(item);
    const rawWeight = inCooldown
      ? 0
      : Number.isFinite(item.simulation.lastSignal)
        ? item.simulation.lastSignal
        : len > 0
          ? positions[len - 1]
          : 0;
    const positionWeight = clampPositionWeight(rawWeight);
    const livePosition = toDiscreteLivePosition(positionWeight);

    let barsHeld = 0;
    let entryPx = 0;

    if (livePosition !== 0) {
      if (len > 0 && toDiscreteLivePosition(positions[len - 1]) === livePosition) {
        let entryBarIdx = len - 1;
        for (let i = len - 1; i >= 0; i -= 1) {
          if (toDiscreteLivePosition(positions[i]) === livePosition) {
            barsHeld += 1;
            entryBarIdx = i;
          } else {
            break;
          }
        }
        // simulator.ts enters positions[k] at candles[evalStart + k - 1].c (prior bar close).
        const entryCandleIdx = Math.max(0, Math.min(evalStart + entryBarIdx - 1, candles.length - 1));
        entryPx = candles[entryCandleIdx]?.c ?? lastClosePx;
      } else {
        // Freshly opened or flipped at the latest bar close for the currently forming bar.
        entryPx = lastClosePx;
        barsHeld = 0;
      }
    }

    anchors[item.genome.id] = {
      strategyId: item.genome.id,
      asset,
      lastClosePx,
      livePosition,
      positionWeight,
      entryPx,
      stopLossBps: item.genome.stopLossBps,
      barsHeld,
    };
  }

  return anchors;
}

function buildBenchmarkAnchorFromBundle(bundle: AlignedMarketBundle): BenchmarkAnchor | null {
  const hypeSeries = bundle.series.HYPE;
  if (!hypeSeries || hypeSeries.candles.length === 0) {
    return null;
  }
  const candles = hypeSeries.candles;
  const lastCandle = candles[candles.length - 1];
  const startCandle = candles[Math.max(0, hypeSeries.evalStartIndex - 1)];
  if (!lastCandle || !startCandle || lastCandle.c <= 0 || startCandle.c <= 0) {
    return null;
  }
  return {
    asset: 'HYPE',
    lastClosePx: lastCandle.c,
    initialClosePx: startCandle.c,
  };
}

function buildProtocolTradeEventsFromBundle(
  scored: readonly ScoredStrategy[],
  bundle: AlignedMarketBundle,
): BattleEvent[] {
  const events: BattleEvent[] = [];

  for (const item of scored) {
    // Strictly exclude user strategies so live user trade signals never leak publicly.
    if (item.genome.origin === 'user') {
      continue;
    }

    const asset = item.genome.asset;
    const series = bundle.series[asset];
    if (!series || series.candles.length === 0) continue;
    const candles = series.candles;
    const evalStart = series.evalStartIndex;
    const positions = item.simulation.positions;
    const timestamps = item.simulation.timestamps;

    for (let i = 0; i < positions.length; i += 1) {
      const prevSide: -1 | 0 | 1 = i === 0 ? 0 : toDiscreteLivePosition(positions[i - 1]);
      const currSide = toDiscreteLivePosition(positions[i]);
      if (currSide === prevSide) continue;

      let type: BattleEventType;
      if (prevSide === 0 && currSide === 1) type = 'OPEN_LONG';
      else if (prevSide === 0 && currSide === -1) type = 'OPEN_SHORT';
      else if (prevSide === -1 && currSide === 1) type = 'FLIP_LONG';
      else if (prevSide === 1 && currSide === -1) type = 'FLIP_SHORT';
      else type = 'CLOSE';

      const fillCandleIdx = Math.max(0, Math.min(evalStart + i - 1, candles.length - 1));
      const fillCandle = candles[fillCandleIdx];
      const transitionCandleIdx = Math.min(evalStart + i, candles.length - 1);
      const transitionCandle = transitionCandleIdx >= 0 ? candles[transitionCandleIdx] : undefined;
      const timestampMs = timestamps[i] ?? transitionCandle?.t ?? fillCandle?.T ?? bundle.cutoffMs;
      const price = fillCandle?.c ?? 0;
      const pxStr = formatEventPrice(asset, price);

      let detail: string;
      if (type === 'OPEN_LONG') detail = `Opened LONG ${asset} at $${pxStr}`;
      else if (type === 'OPEN_SHORT') detail = `Opened SHORT ${asset} at $${pxStr}`;
      else if (type === 'FLIP_LONG') detail = `Flipped SHORT to LONG ${asset} at $${pxStr}`;
      else if (type === 'FLIP_SHORT') detail = `Flipped LONG to SHORT ${asset} at $${pxStr}`;
      else detail = `Closed ${prevSide > 0 ? 'LONG' : 'SHORT'} ${asset} at $${pxStr}`;

      events.push({
        id: `trade:${item.genome.id}:${timestampMs}:${type}`,
        type,
        timestampMs,
        strategyId: item.genome.id,
        strategyName: item.genome.name,
        asset,
        price,
        detail,
      });
    }
  }

  return events
    .sort((a, b) => b.timestampMs - a.timestampMs || a.id.localeCompare(b.id))
    .slice(0, MAX_PROTOCOL_TRADE_EVENTS);
}

function isOwnedByViewer(
  genome: { origin: StrategyOrigin; wallet?: string },
  viewerWallet?: string | null,
): boolean {
  return (
    genome.origin === 'user' &&
    typeof viewerWallet === 'string' &&
    viewerWallet.length > 0 &&
    typeof genome.wallet === 'string' &&
    genome.wallet.toLowerCase() === viewerWallet.toLowerCase()
  );
}

function buildPrivateOwnerLiveAnchor(
  item: SerializedScoredStrategy,
  state: ArenaState,
): LiveAnchor {
  const asset = item.genome.asset;
  const positions = item.simulation.positions;
  const len = positions.length;
  const candles = state.recentCandles?.[asset] ?? [];
  const snapshotPrice =
    state.marketSnapshots.find((s) => s.asset === asset)?.lastPrice ?? 0;
  const lastClosePx =
    candles.length > 0 ? (candles[candles.length - 1]?.c ?? snapshotPrice) : snapshotPrice;

  const rawWeight = Number.isFinite(item.simulation.lastSignal)
    ? item.simulation.lastSignal
    : len > 0
      ? positions[len - 1]
      : 0;
  const positionWeight = clampPositionWeight(rawWeight);
  const livePosition = toDiscreteLivePosition(positionWeight);

  let barsHeld = 0;
  let entryPx = 0;
  if (livePosition !== 0) {
    if (len > 0 && toDiscreteLivePosition(positions[len - 1]) === livePosition) {
      let entryBarIdx = len - 1;
      for (let i = len - 1; i >= 0; i -= 1) {
        if (toDiscreteLivePosition(positions[i]) === livePosition) {
          barsHeld += 1;
          entryBarIdx = i;
        } else {
          break;
        }
      }
      if (candles.length > 0) {
        // recentCandles aligns with the trailing eval bars; entry fill occurs on the prior bar close.
        const candleOffset = Math.max(0, candles.length - len);
        const entryCandleIdx = Math.max(
          0,
          Math.min(candleOffset + entryBarIdx - 1, candles.length - 1),
        );
        entryPx = candles[entryCandleIdx]?.c ?? lastClosePx;
      } else {
        entryPx = lastClosePx;
      }
    } else {
      entryPx = lastClosePx;
      barsHeld = 0;
    }
  }

  return {
    strategyId: item.genome.id,
    asset,
    lastClosePx,
    livePosition,
    positionWeight,
    entryPx,
    stopLossBps: item.genome.stopLossBps,
    barsHeld,
  };
}

function buildPrivateOwnerTradeEvents(
  item: SerializedScoredStrategy,
  state: ArenaState,
): BattleEvent[] {
  const events: BattleEvent[] = [];
  const asset = item.genome.asset;
  const positions = item.simulation.positions;
  const timestamps = item.simulation.timestamps;
  const candles = state.recentCandles?.[asset] ?? [];
  const fallbackPrice =
    state.marketSnapshots.find((s) => s.asset === asset)?.lastPrice ?? 0;
  const candleOffset = Math.max(0, candles.length - positions.length);

  for (let i = 0; i < positions.length; i += 1) {
    const prevSide: -1 | 0 | 1 = i === 0 ? 0 : toDiscreteLivePosition(positions[i - 1]);
    const currSide = toDiscreteLivePosition(positions[i]);
    if (currSide === prevSide) continue;

    let type: BattleEventType;
    if (prevSide === 0 && currSide === 1) type = 'OPEN_LONG';
    else if (prevSide === 0 && currSide === -1) type = 'OPEN_SHORT';
    else if (prevSide === -1 && currSide === 1) type = 'FLIP_LONG';
    else if (prevSide === 1 && currSide === -1) type = 'FLIP_SHORT';
    else type = 'CLOSE';

    const fillCandleIdx = Math.max(0, Math.min(candleOffset + i - 1, candles.length - 1));
    const fillCandle = candles.length > 0 ? candles[fillCandleIdx] : undefined;
    const timestampMs = timestamps[i] ?? fillCandle?.t ?? state.lastTickAtMs ?? Date.now();
    const price = fillCandle?.c ?? fallbackPrice;
    const pxStr = formatEventPrice(asset, price);

    let detail: string;
    if (type === 'OPEN_LONG') detail = `Opened LONG ${asset} at $${pxStr}`;
    else if (type === 'OPEN_SHORT') detail = `Opened SHORT ${asset} at $${pxStr}`;
    else if (type === 'FLIP_LONG') detail = `Flipped SHORT to LONG ${asset} at $${pxStr}`;
    else if (type === 'FLIP_SHORT') detail = `Flipped LONG to SHORT ${asset} at $${pxStr}`;
    else detail = `Closed ${prevSide > 0 ? 'LONG' : 'SHORT'} ${asset} at $${pxStr}`;

    events.push({
      id: `owner-trade:${item.genome.id}:${timestampMs}:${type}`,
      type,
      timestampMs,
      strategyId: item.genome.id,
      strategyName: item.genome.name,
      asset,
      price,
      detail,
    });
  }

  return events;
}

function buildPublicLiveAnchors(
  state: ArenaState,
  unlocked: boolean,
  viewerWallet?: string | null,
): Record<string, LiveAnchor> {
  const originById = new Map(state.scoredStrategies.map((s) => [s.genome.id, s.genome.origin]));
  const result: Record<string, LiveAnchor> = {};

  if (state.liveAnchors) {
    for (const [strategyId, anchor] of Object.entries(state.liveAnchors)) {
      const origin = originById.get(strategyId);
      // Never expose liveAnchors for sealed mid-epoch user strategies to other viewers.
      if (!origin || origin === 'user') continue;
      const rawWeight: unknown = anchor.positionWeight;
      const positionWeight = unlocked
        ? typeof rawWeight === 'number' && Number.isFinite(rawWeight)
          ? clampPositionWeight(rawWeight)
          : anchor.livePosition
        : anchor.livePosition;
      result[strategyId] = {
        ...anchor,
        positionWeight,
      };
    }
  } else {
    // Fallback for legacy states persisted before liveAnchors was stored.
    const priceByAsset = new Map(state.marketSnapshots.map((s) => [s.asset, s.lastPrice]));
    for (const item of state.scoredStrategies) {
      if (item.genome.origin === 'user') continue;
      const positions = item.simulation.positions;
      const len = positions.length;
      const rawWeight = Number.isFinite(item.simulation.lastSignal)
        ? item.simulation.lastSignal
        : len > 0
          ? positions[len - 1]
          : 0;
      const fullWeight = clampPositionWeight(rawWeight);
      const livePosition = toDiscreteLivePosition(fullWeight);
      const positionWeight = unlocked ? fullWeight : livePosition;
      const lastClosePx = priceByAsset.get(item.genome.asset) ?? 0;
      let barsHeld = 0;
      if (livePosition !== 0 && len > 0 && toDiscreteLivePosition(positions[len - 1]) === livePosition) {
        for (let i = len - 1; i >= 0; i -= 1) {
          if (toDiscreteLivePosition(positions[i]) === livePosition) barsHeld += 1;
          else break;
        }
      }
      result[item.genome.id] = {
        strategyId: item.genome.id,
        asset: item.genome.asset,
        lastClosePx,
        livePosition,
        positionWeight,
        entryPx: livePosition !== 0 ? lastClosePx : 0,
        stopLossBps: item.genome.stopLossBps,
        barsHeld,
      };
    }
  }

  // Strictly for the EIP-191 verified owner: include private live anchor for their own live agent.
  if (viewerWallet) {
    for (const item of state.scoredStrategies) {
      if (isOwnedByViewer(item.genome, viewerWallet)) {
        result[item.genome.id] = buildPrivateOwnerLiveAnchor(item, state);
      }
    }
  }

  return result;
}

function buildPublicBenchmarkAnchor(state: ArenaState): BenchmarkAnchor | null {
  if (state.benchmarkAnchor !== undefined) {
    return state.benchmarkAnchor;
  }
  const hype = state.marketSnapshots.find((s) => s.asset === 'HYPE');
  if (!hype || hype.lastPrice <= 0) return null;
  if (typeof hype.windowStartPrice === 'number' && hype.windowStartPrice > 0) {
    return {
      asset: 'HYPE',
      lastClosePx: hype.lastPrice,
      initialClosePx: hype.windowStartPrice,
    };
  }
  const pct = hype.change30mPct ?? hype.change4hPct ?? 0;
  const denom = 1 + pct / 100;
  const initialClosePx = denom > 0.01 ? hype.lastPrice / denom : hype.lastPrice;
  return {
    asset: 'HYPE',
    lastClosePx: hype.lastPrice,
    initialClosePx,
  };
}

export function buildPublicBattleEvents(
  state: ArenaState,
  queuedStrategies: readonly PublicQueuedStrategy[],
  viewerWallet?: string | null,
): BattleEvent[] {
  const userIds = new Set<string>();
  const nameById = new Map<string, string>();
  for (const s of state.scoredStrategies) {
    nameById.set(s.genome.id, s.genome.name);
    if (s.genome.origin === 'user') userIds.add(s.genome.id);
  }
  for (const g of state.genomes) {
    nameById.set(g.id, g.name);
    if (g.origin === 'user') userIds.add(g.id);
  }
  for (const n of state.lineageNodes) {
    nameById.set(n.id, n.name);
    if (n.origin === 'user') userIds.add(n.id);
  }

  const combined: BattleEvent[] = [];

  for (const evt of state.protocolTradeEvents ?? []) {
    if (evt.strategyId && userIds.has(evt.strategyId)) continue;
    combined.push(evt);
  }

  for (const node of state.lineageNodes) {
    if (node.origin === 'user' || node.parentIds.length === 0) continue;
    const parentId = node.parentIds[0]!;
    const parentName = nameById.get(parentId) ?? parentId;
    combined.push({
      id: `mut:${node.id}:${node.createdAtMs}`,
      type: 'MUTATION',
      timestampMs: node.createdAtMs,
      strategyId: node.id,
      strategyName: node.name,
      asset: node.asset,
      detail: `Evolved from ${parentName} · ${describeMutationOp(node.mutationOp)}`,
    });
  }

  for (const entry of queuedStrategies) {
    const walletShort =
      entry.wallet.length > 12
        ? `${entry.wallet.slice(0, 6)}…${entry.wallet.slice(-4)}`
        : entry.wallet;
    combined.push({
      id: `entry:${entry.id}:${entry.committedAt}`,
      type: 'USER_ENTRY',
      timestampMs: entry.committedAt,
      strategyName: entry.name,
      asset: entry.asset,
      detail: `${walletShort} entered Round #${entry.epochId} on ${entry.asset} (sealed)`,
    });
  }

  // Strictly for the EIP-191 verified owner: include private live trade events for their own agent.
  if (viewerWallet) {
    for (const item of state.scoredStrategies) {
      if (isOwnedByViewer(item.genome, viewerWallet)) {
        combined.push(...buildPrivateOwnerTradeEvents(item, state));
      }
    }
  }

  const seen = new Set<string>();
  const deduped: BattleEvent[] = [];
  for (const evt of combined) {
    if (seen.has(evt.id)) continue;
    seen.add(evt.id);
    deduped.push(evt);
  }

  return deduped
    .sort((a, b) => b.timestampMs - a.timestampMs || a.id.localeCompare(b.id))
    .slice(0, MAX_PUBLIC_BATTLE_EVENTS);
}

export function resetOnChainReadCachesForTesting(): void {
  currentEpochIdCache.clear();
  stakerBalanceCache.clear();
}

export function resetPreviewMarketCacheForTesting(): void {
  previewBundleCache = null;
  previewPeersCache = null;
  resetOnChainReadCachesForTesting();
}

export function getConfiguredVaultAddress(): Address | null {
  const raw = process.env.NEXT_PUBLIC_VAULT_ADDRESS?.trim();
  if (!raw || !isAddress(raw)) {
    return null;
  }
  return raw;
}

export function createElysiumPublicClient() {
  return createPublicClient({
    chain: getActiveChain(),
    transport: http(getRpcUrl()),
  });
}

function setBoundedStakerBalanceCache(key: string, stakedWei: bigint, nowMs: number): void {
  if (stakerBalanceCache.has(key)) {
    stakerBalanceCache.delete(key);
  } else if (stakerBalanceCache.size >= MAX_STAKER_BALANCE_CACHE_ENTRIES) {
    for (const [k, entry] of stakerBalanceCache) {
      if (entry.expiresAtMs <= nowMs) {
        stakerBalanceCache.delete(k);
      }
    }
    while (stakerBalanceCache.size >= MAX_STAKER_BALANCE_CACHE_ENTRIES) {
      const oldestKey = stakerBalanceCache.keys().next().value;
      if (oldestKey === undefined) break;
      stakerBalanceCache.delete(oldestKey);
    }
  }
  stakerBalanceCache.set(key, {
    stakedWei,
    expiresAtMs: nowMs + ONCHAIN_READ_CACHE_TTL_MS,
  });
}

export async function checkStakerUnlocked(wallet: string | null | undefined): Promise<boolean> {
  if (!wallet || !isAddress(wallet)) {
    return false;
  }
  const vaultAddress = getConfiguredVaultAddress();
  if (!vaultAddress) {
    return false;
  }
  const nowMs = Date.now();
  const cacheKey = `${vaultAddress.toLowerCase()}:${wallet.toLowerCase()}`;
  const cached = stakerBalanceCache.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs) {
    // Refresh insertion order for LRU eviction.
    stakerBalanceCache.delete(cacheKey);
    stakerBalanceCache.set(cacheKey, cached);
    return cached.stakedWei >= STAKER_UNLOCK_THRESHOLD_WEI;
  }
  try {
    const client = createElysiumPublicClient();
    const staked = await client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'stakedBalanceOf',
      args: [wallet],
    });
    const stakedWei = BigInt(staked);
    setBoundedStakerBalanceCache(cacheKey, stakedWei, nowMs);
    return stakedWei >= STAKER_UNLOCK_THRESHOLD_WEI;
  } catch (err) {
    console.error('[RADEMA] Staker balance check failed:', err);
    return false;
  }
}

export function applyStakerGate(
  signals: readonly EnsembleSignal[],
  unlocked: boolean,
): EnsembleSignal[] {
  if (unlocked) {
    return signals.map((sig) => ({ ...sig, unlocked: true }));
  }
  return signals.map((sig) => ({
    ...sig,
    consensusPos: null,
    conviction: null,
    unlocked: false,
    contributors: [],
  }));
}

function redactGenomeIfUser(genome: StrategyGenome): StrategyGenome {
  if (genome.origin !== 'user') {
    return genome;
  }
  const { salt: _salt, ...safeGenome } = genome as StrategyGenome & { salt?: unknown };
  return {
    ...safeGenome,
    dsl: REDACTED_USER_DSL,
  };
}

export function redactQueuedStrategies(
  entries: readonly UserStrategyEntry[],
): PublicQueuedStrategy[] {
  return entries
    .map((entry): PublicQueuedStrategy => ({
      id: entry.id,
      name:
        entry.name && entry.name.trim().length > 0
          ? entry.name.trim()
          : `Agent ${entry.wallet.slice(0, 6)}…${entry.wallet.slice(-4)}`,
      wallet: entry.wallet,
      asset: entry.asset,
      stopLossBps: entry.stopLossBps,
      cooldownBars: entry.cooldownBars,
      commitmentHash: entry.commitmentHash,
      committedAt: entry.committedAtMs,
      epochId: entry.epochId,
    }))
    .sort((a, b) => b.committedAt - a.committedAt);
}

export async function resolveNextEpochIdForArena(fallbackCurrentEpochId: number): Promise<number> {
  const vaultAddress = getConfiguredVaultAddress();
  if (!vaultAddress) {
    return fallbackCurrentEpochId + 1;
  }
  const nowMs = Date.now();
  const cacheKey = vaultAddress.toLowerCase();
  const cached = currentEpochIdCache.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs) {
    return cached.epochId + 1;
  }
  try {
    const client = createElysiumPublicClient();
    const onChainCurrentBig = await client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'currentEpochId',
    });
    const onChainCurrent = Number(onChainCurrentBig);
    if (Number.isInteger(onChainCurrent) && onChainCurrent > 0 && onChainCurrent < 1_000_000_000) {
      currentEpochIdCache.set(cacheKey, {
        epochId: onChainCurrent,
        expiresAtMs: nowMs + ONCHAIN_READ_CACHE_TTL_MS,
      });
      return onChainCurrent + 1;
    }
  } catch (err) {
    console.error('[RADEMA] Failed to read on-chain currentEpochId for queued strategies:', err);
  }
  return fallbackCurrentEpochId + 1;
}

/**
 * Redacts mid-epoch user strategy DSLs, salts, per-bar positions, lastSignal, returns, and
 * equityCurve for ALL callers (preventing copy/front-running before post-epoch proof reveal),
 * and strips live position signals from non-stakers so the staker gate on ensembleSignals
 * cannot be bypassed via scoredStrategies.
 */
function buildPublicAgentBrains(
  state: ArenaState,
  unlocked: boolean,
): Record<string, AgentBrainSnapshot> {
  if (!state.agentBrains) return {};
  const originById = new Map(state.scoredStrategies.map((s) => [s.genome.id, s.genome.origin]));
  const userIds = new Set<string>();
  for (const s of state.scoredStrategies) {
    if (s.genome.origin === 'user') userIds.add(s.genome.id);
  }
  for (const g of state.genomes) {
    if (g.origin === 'user') userIds.add(g.id);
  }
  for (const n of state.lineageNodes) {
    if (n.origin === 'user') userIds.add(n.id);
  }

  const result: Record<string, AgentBrainSnapshot> = {};
  for (const [strategyId, brain] of Object.entries(state.agentBrains)) {
    const origin = originById.get(strategyId);
    // Security invariant: never expose agentBrains for sealed mid-epoch user strategies (even when unlocked).
    if (!origin || origin === 'user' || userIds.has(strategyId)) continue;
    result[strategyId] = unlocked
      ? brain
      : {
          ...brain,
          conviction: brain.livePosition,
          plainThought: brain.plainThought.replace(/holding \d+% (LONG|SHORT)/, 'holding $1'),
          tradeMarkers: [],
        };
  }
  return result;
}

function buildPublicRecentCandles(
  state: ArenaState,
): Partial<Record<AssetSymbol, RecentCandle[]>> {
  if (!state.recentCandles) return {};
  const result: Partial<Record<AssetSymbol, RecentCandle[]>> = {};
  for (const asset of ASSETS) {
    const raw = state.recentCandles[asset];
    if (!Array.isArray(raw)) continue;
    result[asset] = raw.filter(
      (c) =>
        Number.isFinite(c.t) &&
        Number.isFinite(c.o) &&
        Number.isFinite(c.h) &&
        Number.isFinite(c.l) &&
        Number.isFinite(c.c) &&
        Number.isFinite(c.v) &&
        c.o > 0 &&
        c.h > 0 &&
        c.l > 0 &&
        c.c > 0 &&
        c.v >= 0,
    );
  }
  return result;
}

export function sanitizeArenaStateForPublic(
  state: ArenaState,
  unlocked: boolean,
  viewerWallet?: string | null,
): PublicArenaState {
  const {
    knownStakers: _stakers,
    lastStakerScanBlock: _cursor,
    liveAnchors: _rawAnchors,
    benchmarkAnchor: _rawBenchmark,
    protocolTradeEvents: _rawTradeEvents,
    recentCandles: _rawCandles,
    agentBrains: _rawBrains,
    ...publicBase
  } = state;

  const scoredStrategies: PublicScoredStrategy[] = state.scoredStrategies.map((item) => {
    if (item.genome.origin === 'user') {
      // Private Owner View: ONLY the cryptographically verified EIP-191 owner sees their own live
      // telemetry mid-epoch (salt is ALWAYS stripped). Every other viewer receives full redaction.
      if (isOwnedByViewer(item.genome, viewerWallet)) {
        const { salt: _salt, ...ownerGenome } = item.genome as StrategyGenome & { salt?: unknown };
        return {
          ...item,
          genome: ownerGenome,
        };
      }

      const genome = redactGenomeIfUser(item.genome);
      // Strictly strip every per-bar vector, live signal, and scalar performance telemetry from
      // sealed mid-epoch user strategies, regardless of caller staker unlock status.
      const { lastSignal: _ls, positions: _pos, ...restSim } = item.simulation;
      return {
        ...item,
        genome,
        epochSharpe: 0,
        annualizedSharpe: 0,
        tStat: 0,
        epochMmc: 0,
        annualizedMmc: 0,
        subWinPos: 0,
        subWindowPosRatio: 0,
        maxDrawdown: 0,
        returnStd: 0,
        passedMaxDrawdown: false,
        passedSubWindows: false,
        passedTStat: false,
        passedGate: false,
        uniqueness: 0,
        qualityScore: 0,
        pureSkillWeight: 0,
        stakeBackedWeight: 0,
        projectedPayoutWei: undefined,
        simulation: {
          ...restSim,
          returns: [],
          equityCurve: [],
          timestamps: [],
          activeBars: 0,
          totalTurnover: 0,
          netReturnPct: 0,
          grossReturnPct: 0,
          feeDragPct: 0,
          fundingPnlPct: 0,
          maxDrawdown: 0,
          normalizedMaxDrawdown: 0,
          meanAbsPosition: 0,
          rebalanceBars: 0,
          realizedVol: 0,
          stopLossTriggers: 0,
        },
      };
    }

    const genome = redactGenomeIfUser(item.genome);
    if (unlocked) {
      return {
        ...item,
        genome,
      };
    }
    const { lastSignal: _ls, positions: _pos, ...safeSim } = item.simulation;
    return {
      ...item,
      genome,
      simulation: safeSim,
    };
  });

  const archiveCells: ArenaState['archive']['cells'] = {};
  for (const [key, cell] of Object.entries(state.archive.cells)) {
    archiveCells[key] = {
      ...cell,
      genome: redactGenomeIfUser(cell.genome),
    };
  }

  return {
    ...publicBase,
    genomes: state.genomes.map(redactGenomeIfUser),
    scoredStrategies,
    archive: {
      ...state.archive,
      cells: archiveCells,
    },
    ensembleSignals: applyStakerGate(state.ensembleSignals, unlocked),
    lineageNodes: state.lineageNodes.map((node) =>
      node.origin === 'user' ? { ...node, dsl: REDACTED_USER_DSL } : node,
    ),
    liveAnchors: buildPublicLiveAnchors(state, unlocked, viewerWallet),
    benchmarkAnchor: buildPublicBenchmarkAnchor(state),
    recentCandles: buildPublicRecentCandles(state),
    agentBrains: buildPublicAgentBrains(state, unlocked),
  };
}

function deriveLocalEpochWindow(nowMs: number): {
  epochId: number;
  epochStartMs: number;
  epochEndMs: number;
} {
  const elapsed = Math.max(0, nowMs - DEFAULT_GENESIS_MS);
  const idx = Math.floor(elapsed / EPOCH_DURATION_MS);
  const epochId = idx + 1;
  const epochStartMs = DEFAULT_GENESIS_MS + idx * EPOCH_DURATION_MS;
  const epochEndMs = epochStartMs + EPOCH_DURATION_MS;
  return { epochId, epochStartMs, epochEndMs };
}

interface AuthoritativeEpochWindow {
  epochId: number;
  epochStartMs: number;
  epochEndMs: number;
  lastFinalizedEpoch?: number;
  source: 'onchain' | 'local';
}

async function resolveAuthoritativeEpochWindow(
  nowMs: number,
  vaultAddress: Address | null,
): Promise<AuthoritativeEpochWindow> {
  if (!vaultAddress) {
    return { ...deriveLocalEpochWindow(nowMs), source: 'local' };
  }

  const client = createElysiumPublicClient();
  const [onChainCurrentBig, lastFinalizedBig] = await Promise.all([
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
  ]);

  const onChainCurrent = Number(onChainCurrentBig);
  const lastFinalized = Number(lastFinalizedBig);

  if (!Number.isInteger(onChainCurrent) || onChainCurrent <= 0) {
    return {
      epochId: 0,
      epochStartMs: nowMs,
      epochEndMs: nowMs,
      lastFinalizedEpoch: Number.isInteger(lastFinalized) && lastFinalized >= 0 ? lastFinalized : 0,
      source: 'onchain',
    };
  }

  // Always process sequential catch-up epochs (`lastFinalizedEpoch + 1`) before advancing to currentEpochId.
  const targetEpochId =
    lastFinalized + 1 < onChainCurrent ? lastFinalized + 1 : onChainCurrent;

  const [startSec, endSec] = await Promise.all([
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'epochStartTime',
      args: [BigInt(targetEpochId)],
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'epochEndTime',
      args: [BigInt(targetEpochId)],
    }),
  ]);

  return {
    epochId: targetEpochId,
    epochStartMs: Number(startSec) * 1000,
    epochEndMs: Number(endSec) * 1000,
    lastFinalizedEpoch: Number.isInteger(lastFinalized) && lastFinalized >= 0 ? lastFinalized : 0,
    source: 'onchain',
  };
}

function createInitialArenaState(
  nowMs: number,
  initialWindow: { epochId: number; epochStartMs: number; epochEndMs: number },
): ArenaState {
  const genesisClones = GENESIS_GENOMES.map((g) => ({
    ...g,
    parentIds: [...g.parentIds],
    createdAtMs: g.createdAtMs ?? nowMs,
  }));
  const lineageNodes: LineageNode[] = genesisClones.map((g) => ({
    id: g.id,
    name: g.name,
    asset: g.asset,
    dsl: g.dsl,
    origin: g.origin,
    generation: g.generation,
    parentIds: [],
    qualityScore: 0,
    epochSharpe: 0,
    netReturnPct: 0,
    passedGate: false,
    createdAtMs: nowMs,
  }));

  return {
    version: 1,
    currentEpochId: initialWindow.epochId,
    epochStartMs: initialWindow.epochStartMs,
    epochEndMs: initialWindow.epochEndMs,
    lastTickAtMs: null,
    lastMutationAtMs: null,
    marketStatus: 'INITIALIZING',
    marketError: null,
    marketSnapshots: [],
    genomes: genesisClones,
    scoredStrategies: [],
    archive: createEmptyMapElitesArchive(),
    ensembleSignals: [],
    lineageNodes,
    lineageEdges: [],
    recentEpochIds: [],
  };
}

function serializeScoredStrategy(item: ScoredStrategy): SerializedScoredStrategy {
  const { projectedPayoutWei, ...rest } = item;
  return projectedPayoutWei !== undefined
    ? { ...rest, projectedPayoutWei: projectedPayoutWei.toString() }
    : rest;
}

function userEntryToGenome(entry: UserStrategyEntry): StrategyGenome {
  return {
    id: entry.id,
    name: entry.name ?? `Strategist ${entry.wallet.slice(0, 6)}..${entry.wallet.slice(-4)}`,
    description: entry.description ?? `Committed strategy for Epoch ${entry.epochId}`,
    asset: entry.asset,
    dsl: entry.dsl,
    stopLossBps: entry.stopLossBps,
    cooldownBars: entry.cooldownBars,
    origin: 'user',
    generation: 0,
    parentIds: [],
    wallet: entry.wallet,
    commitmentHash: entry.commitmentHash,
    createdAtMs: entry.committedAtMs,
  };
}

function computeAssetVolRatios(
  bundle: AlignedMarketBundle,
  featureContext?: FeatureContext,
): Record<AssetSymbol, number> {
  const ctx = featureContext ?? createFeatureContext(bundle);
  const ratios = {} as Record<AssetSymbol, number>;

  for (const asset of ASSETS) {
    const series = bundle.series[asset];
    if (!series || series.candles.length === 0) {
      ratios[asset] = 1;
      continue;
    }
    const lastIdx = Math.max(0, series.candles.length - 1);
    const shortVolArr = ctx.getFeatureSeries(asset, { kind: 'feat1n', fn: 'vol', n: 12 });
    const longVolArr = ctx.getFeatureSeries(asset, { kind: 'feat1n', fn: 'vol', n: 72 });
    const shortVol = shortVolArr[lastIdx] ?? 0;
    const longVol = longVolArr[lastIdx] ?? 0;
    const ratio = longVol > 1e-9 && Number.isFinite(shortVol / longVol) ? shortVol / longVol : 1;
    ratios[asset] = Math.max(0.1, Math.min(5, ratio));
  }

  return ratios;
}

function buildMarketSnapshots(
  bundle: AlignedMarketBundle,
  volRatios: Record<AssetSymbol, number>,
  previousSnapshots?: readonly MarketSnapshotSummary[],
): MarketSnapshotSummary[] {
  const prevByAsset = new Map<AssetSymbol, MarketSnapshotSummary>();
  if (previousSnapshots) {
    for (const snap of previousSnapshots) {
      prevByAsset.set(snap.asset, snap);
    }
  }

  return ASSETS.map((asset) => {
    const series = bundle.series[asset];
    if (!series || series.candles.length === 0) {
      const prev = prevByAsset.get(asset);
      if (prev) {
        return {
          ...prev,
          volRatio: volRatios[asset] ?? prev.volRatio,
        };
      }
      return {
        asset,
        lastPrice: 0,
        windowStartPrice: 0,
        change30mPct: 0,
        hourlyFundingRate: 0,
        volRatio: volRatios[asset] ?? 1,
        barTimestampMs: bundle.cutoffMs,
      };
    }
    const candles = series.candles;
    const lastCandle = candles[candles.length - 1];
    const startCandle = candles[Math.max(0, series.evalStartIndex - 1)];
    const lastPrice = lastCandle?.c ?? 0;
    const startPrice = startCandle?.c ?? lastPrice;
    const change30mPct =
      startPrice > 0 ? ((lastPrice - startPrice) / startPrice) * 100 : 0;
    const lastFunding = series.fundingByBar[series.fundingByBar.length - 1] ?? 0;

    return {
      asset,
      lastPrice,
      windowStartPrice: startPrice,
      change30mPct: Number.isFinite(change30mPct) ? change30mPct : 0,
      hourlyFundingRate: Number.isFinite(lastFunding) ? lastFunding : 0,
      volRatio: volRatios[asset],
      barTimestampMs: lastCandle?.t ?? bundle.cutoffMs,
    };
  });
}

function evaluatePopulation(
  genomes: readonly StrategyGenome[],
  bundle: AlignedMarketBundle,
  evalBars: number,
  sharedFeatureContext?: FeatureContext,
): ScoredStrategy[] {
  const featureContext = sharedFeatureContext ?? createFeatureContext(bundle);
  const evalInputs: Array<{ genome: StrategyGenome; simulation: ReturnType<typeof evaluateStrategy> }> = [];

  for (const genome of genomes) {
    const series = bundle.series[genome.asset];
    if (!series || series.candles.length === 0) {
      continue;
    }
    try {
      const { ast } = parseRademaDSL(genome.dsl);
      const simulation = evaluateStrategy({
        ast,
        asset: genome.asset,
        stopLossBps: genome.stopLossBps,
        cooldownBars: genome.cooldownBars,
        bundle,
        evalBars,
        featureContext,
      });
      evalInputs.push({ genome, simulation });
    } catch {
      // Skip malformed legacy entries defensively.
    }
  }

  return scoreEpochStrategies(evalInputs);
}

function pruneLineage(
  nodes: LineageNode[],
  edges: LineageEdge[],
): { lineageNodes: LineageNode[]; lineageEdges: LineageEdge[] } {
  if (nodes.length <= MAX_LINEAGE_NODES) {
    return { lineageNodes: nodes, lineageEdges: edges };
  }

  const genesisNodes = nodes.filter((n) => n.origin === 'genesis');
  const otherNodes = nodes
    .filter((n) => n.origin !== 'genesis')
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
  const keepCount = Math.max(0, MAX_LINEAGE_NODES - genesisNodes.length);
  const kept = [...genesisNodes, ...otherNodes.slice(otherNodes.length - keepCount)];
  const keptIds = new Set(kept.map((n) => n.id));
  const keptEdges = edges.filter((e) => keptIds.has(e.childId) && keptIds.has(e.parentId));
  return { lineageNodes: kept, lineageEdges: keptEdges };
}

function isDegenerateSimulation(sim: ScoredStrategy['simulation']): boolean {
  return (
    (sim.rebalanceBars !== undefined && sim.rebalanceBars < 2) ||
    sim.activeBars < 4 ||
    !Number.isFinite(sim.realizedVol) ||
    sim.realizedVol < 1e-6
  );
}

function formatBehavioralKey(asset: AssetSymbol, netReturnPct: number): string {
  const safeRet = Number.isFinite(netReturnPct) ? netReturnPct : 0;
  return `${asset}:${Math.round(safeRet * 100)}`;
}

function compareScoredForHygiene(a: ScoredStrategy, b: ScoredStrategy): number {
  const gateDiff = (b.passedGate ? 1 : 0) - (a.passedGate ? 1 : 0);
  if (gateDiff !== 0) return gateDiff;
  if (b.qualityScore !== a.qualityScore) return b.qualityScore - a.qualityScore;
  if (b.epochSharpe !== a.epochSharpe) return b.epochSharpe - a.epochSharpe;
  if (b.simulation.netReturnPct !== a.simulation.netReturnPct) {
    return b.simulation.netReturnPct - a.simulation.netReturnPct;
  }
  return a.genome.id.localeCompare(b.genome.id);
}

function pruneDegenerateAndCloneGenomes(
  genomes: readonly StrategyGenome[],
  scored: readonly ScoredStrategy[],
  degradedAssets?: ReadonlySet<AssetSymbol>,
): StrategyGenome[] {
  const hasEvolved = genomes.some((g) => g.origin !== 'genesis' && g.origin !== 'user');
  if (!hasEvolved) {
    return [...genomes];
  }

  // Preserve evolved genomes on transiently degraded HIP-3 assets so a 1-tick outage never deletes them.
  const preserved = genomes.filter(
    (g) => g.origin === 'genesis' || g.origin === 'user' || degradedAssets?.has(g.asset),
  );
  const scoreById = new Map(scored.map((s) => [s.genome.id, s]));

  // 1. Prune degenerate evolved bots (constant/saturated outputs or inactive signals).
  const healthyEvolved: ScoredStrategy[] = [];
  for (const g of genomes) {
    if (g.origin === 'genesis' || g.origin === 'user' || degradedAssets?.has(g.asset)) continue;
    const item = scoreById.get(g.id);
    if (!item || isDegenerateSimulation(item.simulation)) continue;
    healthyEvolved.push(item);
  }

  // 2. Deduplicate behavioral clones per asset, keeping the highest-ranked representative.
  const bestByCluster = new Map<string, ScoredStrategy>();
  for (const item of healthyEvolved) {
    const clusterKey = formatBehavioralKey(item.genome.asset, item.simulation.netReturnPct);
    const existing = bestByCluster.get(clusterKey);
    if (!existing || compareScoredForHygiene(item, existing) < 0) {
      bestByCluster.set(clusterKey, item);
    }
  }

  // 3. Enforce balanced per-asset cap across evolved protocol bots.
  const byAsset = new Map<AssetSymbol, ScoredStrategy[]>();
  for (const item of bestByCluster.values()) {
    const bucket = byAsset.get(item.genome.asset);
    if (bucket) bucket.push(item);
    else byAsset.set(item.genome.asset, [item]);
  }

  const keptEvolvedIds = new Set<string>();
  for (const bucket of byAsset.values()) {
    bucket.sort(compareScoredForHygiene);
    for (const item of bucket.slice(0, MAX_EVOLVED_PER_ASSET)) {
      keptEvolvedIds.add(item.genome.id);
    }
  }

  const seenEvolvedIds = new Set<string>();
  const keptEvolved: StrategyGenome[] = [];
  for (const g of genomes) {
    if (keptEvolvedIds.has(g.id) && !seenEvolvedIds.has(g.id)) {
      seenEvolvedIds.add(g.id);
      keptEvolved.push(g);
    }
  }

  return [...preserved, ...keptEvolved];
}

function pruneEvolvedPool(
  genomes: StrategyGenome[],
  scored: readonly ScoredStrategy[],
  archiveIds: Set<string>,
): StrategyGenome[] {
  const genesis = genomes.filter((g) => g.origin === 'genesis');
  const evolved = genomes.filter((g) => g.origin !== 'genesis' && g.origin !== 'user');
  if (evolved.length <= MAX_EVOLVED_GENOMES) {
    return [...genesis, ...evolved];
  }

  const scoreById = new Map(scored.map((s) => [s.genome.id, s]));
  const sorted = [...evolved].sort((a, b) => {
    const aElite = archiveIds.has(a.id) ? 1 : 0;
    const bElite = archiveIds.has(b.id) ? 1 : 0;
    if (aElite !== bElite) return bElite - aElite;
    const aScore = scoreById.get(a.id)?.qualityScore ?? -1;
    const bScore = scoreById.get(b.id)?.qualityScore ?? -1;
    if (aScore !== bScore) return bScore - aScore;
    return (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0);
  });

  return [...genesis, ...sorted.slice(0, MAX_EVOLVED_GENOMES)];
}

function getKeeperPrivateKey(): Hex | null {
  const rawKey = process.env.KEEPER_PRIVATE_KEY?.trim();
  if (!rawKey || !/^0x[0-9a-fA-F]{64}$/.test(rawKey)) {
    return null;
  }
  return rawKey as Hex;
}

async function pullMontraFeesBeforeSettlement(
  vaultAddress: Address,
  keeperKey: Hex,
): Promise<void> {
  const account = privateKeyToAccount(keeperKey);
  const chain = getActiveChain();
  const transport = http(getRpcUrl());
  const publicClient = createPublicClient({ chain, transport });
  const walletClient = createWalletClient({ account, chain, transport });

  try {
    const pullHash = await walletClient.writeContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'pullMontraFees',
      args: [],
    });
    await publicClient.waitForTransactionReceipt({ hash: pullHash });
  } catch (err) {
    // FeeSplitter pull may revert when vault is not yet bound or owed fees are zero; log and proceed.
    console.error('[RADEMA] pullMontraFees skipped or reverted:', err);
  }
}

async function submitKeeperFinalizeEpoch(
  vaultAddress: Address,
  keeperKey: Hex,
  epochId: number,
  merkleRoot: Hex,
  totalEpochPayoutWei: bigint,
  snapshotCid: Hex,
): Promise<Hex> {
  const account = privateKeyToAccount(keeperKey);
  const chain = getActiveChain();
  const transport = http(getRpcUrl());
  const publicClient = createPublicClient({ chain, transport });
  const walletClient = createWalletClient({ account, chain, transport });

  const finalizeHash = await walletClient.writeContract({
    address: vaultAddress,
    abi: RADEMA_VAULT_ABI,
    functionName: 'finalizeEpoch',
    args: [BigInt(epochId), merkleRoot, totalEpochPayoutWei, snapshotCid],
  });
  // Wait for 2 confirmations in production to mitigate 1-block reorgs; Vitest mocks pin latest == receipt block.
  const confirmations = process.env.VITEST ? 1 : 2;
  const receipt = await publicClient.waitForTransactionReceipt({
    hash: finalizeHash,
    confirmations,
  });
  if (receipt.status !== 'success') {
    throw new SettlementAbortError('finalizeEpoch transaction reverted on-chain');
  }
  return finalizeHash;
}

function requireVaultDeployBlock(): bigint {
  const deployEnv = process.env.VAULT_DEPLOY_BLOCK?.trim();
  if (!deployEnv || !/^\d+$/.test(deployEnv)) {
    throw new SettlementAbortError(
      'VAULT_DEPLOY_BLOCK is required when NEXT_PUBLIC_VAULT_ADDRESS is set',
    );
  }
  return BigInt(deployEnv);
}

function resolveLogStartBlock(deployBlock: bigint, persistedCursor?: string): bigint {
  if (persistedCursor && /^\d+$/.test(persistedCursor)) {
    const cursorNext = BigInt(persistedCursor) + 1n;
    return cursorNext > deployBlock ? cursorNext : deployBlock;
  }
  return deployBlock;
}

function computeCooldownSec(epochDurationSec: bigint): bigint {
  return epochDurationSec / 2n;
}

function isRpcLogRangeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('range') ||
    msg.includes('block') ||
    msg.includes('limit') ||
    msg.includes('too many') ||
    msg.includes('exceed') ||
    msg.includes('10000') ||
    msg.includes('max') ||
    msg.includes('query returned more')
  );
}

/**
 * Checks on-chain head timestamp & payout cooldown BEFORE fetching settlement market bundles
 * or submitting a gas-spending pullMontraFees() transaction.
 */
async function checkOnChainSettlementReadiness(
  vaultAddress: Address,
  epochEndSec: bigint,
): Promise<{ deferred: boolean }> {
  const client = createElysiumPublicClient();
  const [latestBlock, lastFinalizedAtSec, epochDurationSec] = await Promise.all([
    client.getBlock({ blockTag: 'latest' }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'lastFinalizedAt',
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'epochDuration',
    }),
  ]);

  if (latestBlock.timestamp < epochEndSec) {
    return { deferred: true };
  }

  const cooldownSec = computeCooldownSec(BigInt(epochDurationSec));
  if (
    BigInt(lastFinalizedAtSec) > 0n &&
    latestBlock.timestamp < BigInt(lastFinalizedAtSec) + cooldownSec
  ) {
    return { deferred: true };
  }

  return { deferred: false };
}

/**
 * Deterministic binary search for the canonical first block with block.timestamp >= epochEndSec.
 * Verifies prevBlock.timestamp < epochEndSec whenever blockNumber > 0 so all nodes converge on
 * the exact same block hash for Jackpot randomness.
 */
async function findCanonicalEpochEndBlock(
  client: ReturnType<typeof createElysiumPublicClient>,
  epochEndSec: bigint,
  deployBlock: bigint,
  searchLowerBound?: bigint,
): Promise<{
  pinnedBlockNumber: bigint;
  pinnedBlockHash: Hex;
  pinnedBlockTimestamp: bigint;
  latestBlockNumber: bigint;
  latestBlockTimestamp: bigint;
}> {
  const latestBlock = await client.getBlock({ blockTag: 'latest' });
  if (!latestBlock.hash || latestBlock.number === null) {
    throw new SettlementAbortError('Latest block hash unavailable for epoch settlement');
  }
  if (latestBlock.timestamp < epochEndSec) {
    throw new SettlementAbortError(
      `Chain head timestamp ${latestBlock.timestamp} has not reached epochEndSec ${epochEndSec}`,
    );
  }

  let lo = deployBlock <= latestBlock.number ? deployBlock : 0n;
  let hi = latestBlock.number;
  let loBlock: Awaited<ReturnType<typeof client.getBlock>> | null = null;

  // Start binary search from max(deployBlock, lastStakerScanBlock) when safely before epochEndSec.
  if (
    searchLowerBound !== undefined &&
    searchLowerBound > lo &&
    searchLowerBound <= latestBlock.number
  ) {
    const candidateLoBlock = await client.getBlock({ blockNumber: searchLowerBound });
    if (candidateLoBlock.timestamp < epochEndSec) {
      lo = searchLowerBound;
      loBlock = candidateLoBlock;
    }
  }

  if (loBlock === null) {
    loBlock = await client.getBlock({ blockNumber: lo });
  }
  if (loBlock.timestamp >= epochEndSec) {
    if (lo > 0n) {
      const zeroBlock = await client.getBlock({ blockNumber: 0n });
      if (zeroBlock.timestamp < epochEndSec) {
        hi = lo;
        lo = 0n;
        loBlock = zeroBlock;
      } else {
        if (!loBlock.hash || loBlock.number === null) {
          throw new SettlementAbortError('Pinned epoch-end block hash unavailable');
        }
        return {
          pinnedBlockNumber: loBlock.number,
          pinnedBlockHash: loBlock.hash,
          pinnedBlockTimestamp: loBlock.timestamp,
          latestBlockNumber: latestBlock.number,
          latestBlockTimestamp: latestBlock.timestamp,
        };
      }
    } else {
      if (!loBlock.hash || loBlock.number === null) {
        throw new SettlementAbortError('Pinned epoch-end block hash unavailable');
      }
      return {
        pinnedBlockNumber: loBlock.number,
        pinnedBlockHash: loBlock.hash,
        pinnedBlockTimestamp: loBlock.timestamp,
        latestBlockNumber: latestBlock.number,
        latestBlockTimestamp: latestBlock.timestamp,
      };
    }
  }

  // Invariant: timestamp(lo) < epochEndSec <= timestamp(hi)
  while (lo + 1n < hi) {
    const mid = (lo + hi) >> 1n;
    const midBlock = await client.getBlock({ blockNumber: mid });
    if (midBlock.timestamp >= epochEndSec) {
      hi = mid;
    } else {
      lo = mid;
    }
  }

  const pinnedBlock = await client.getBlock({ blockNumber: hi });
  if (!pinnedBlock.hash || pinnedBlock.number === null) {
    throw new SettlementAbortError('Canonical epoch-end block hash unavailable');
  }
  if (pinnedBlock.timestamp < epochEndSec) {
    throw new SettlementAbortError('Canonical epoch-end block timestamp invariant failed');
  }
  if (pinnedBlock.number > 0n) {
    const prevBlock = await client.getBlock({ blockNumber: pinnedBlock.number - 1n });
    if (
      prevBlock.number !== null &&
      prevBlock.number !== pinnedBlock.number &&
      prevBlock.timestamp >= epochEndSec
    ) {
      throw new SettlementAbortError('Canonical epoch-end block predecessor invariant failed');
    }
  }

  return {
    pinnedBlockNumber: pinnedBlock.number,
    pinnedBlockHash: pinnedBlock.hash,
    pinnedBlockTimestamp: pinnedBlock.timestamp,
    latestBlockNumber: latestBlock.number,
    latestBlockTimestamp: latestBlock.timestamp,
  };
}

async function fetchOnChainSettlementInputs(
  vaultAddress: Address,
  epochId: number,
  epochEndMs: number,
  knownStakers: readonly Address[],
  lastStakerScanBlock?: string,
): Promise<{
  availableReserveWei: bigint;
  lastFinalizedAtSec: bigint;
  epochDurationSec: bigint;
  epochEndBlockNumber: number;
  epochEndBlockHash: Hex;
  latestBlockTimestampSec: bigint;
  stakers: StakerWeightInput[];
  discoveredStakers: Address[];
  scannedToBlock: string;
}> {
  const deployBlock = requireVaultDeployBlock();
  const client = createElysiumPublicClient();
  const stakedEvent = RADEMA_VAULT_ABI.find(
    (item) => item.type === 'event' && item.name === 'Staked',
  );
  if (!stakedEvent) {
    throw new SettlementAbortError('Staked event definition missing from ABI');
  }

  const epochEndSec = BigInt(Math.floor(epochEndMs / 1000));
  const parsedScanBlock =
    lastStakerScanBlock && /^\d+$/.test(lastStakerScanBlock)
      ? BigInt(lastStakerScanBlock)
      : undefined;
  // Binary-search ONLY to obtain canonical epoch-end block hash & number for Jackpot entropy.
  const canonical = await findCanonicalEpochEndBlock(
    client,
    epochEndSec,
    deployBlock,
    parsedScanBlock,
  );
  // Read live staker state at latestBlockNumber so non-archive RPC nodes never fail on pruned historical state.
  const stateBlockNumber = canonical.latestBlockNumber;

  // RademaVault v2 availableReserve() returns the exact 70% arena partition (excluding 30% passive stream & unclaimed allocations).
  const [
    availableReserveWei,
    lastFinalizedAtSec,
    epochDurationSec,
    totalStakedAtLatestBlock,
  ] = await Promise.all([
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'availableReserve',
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'lastFinalizedAt',
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'epochDuration',
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'totalStaked',
      blockNumber: stateBlockNumber,
    }),
  ]);

  const uniqueStakers = new Set<Address>(
    knownStakers.filter((a) => isAddress(a)).map((a) => a.toLowerCase() as Address),
  );

  let fromBlock = resolveLogStartBlock(deployBlock, lastStakerScanBlock);
  let chunkSize = STAKED_LOG_CHUNK_BLOCKS;
  while (fromBlock <= stateBlockNumber) {
    const toBlock =
      fromBlock + chunkSize - 1n < stateBlockNumber
        ? fromBlock + chunkSize - 1n
        : stateBlockNumber;

    try {
      const logs = await client.getLogs({
        address: vaultAddress,
        event: stakedEvent,
        fromBlock,
        toBlock,
      });

      for (const log of logs) {
        const user = (log as { args?: { user?: Address } }).args?.user;
        if (user && isAddress(user)) {
          uniqueStakers.add(user.toLowerCase() as Address);
        }
      }

      fromBlock = toBlock + 1n;
    } catch (err) {
      if (isRpcLogRangeError(err) && chunkSize > 1n) {
        chunkSize = chunkSize / 2n;
        if (chunkSize < 1n) chunkSize = 1n;
        continue;
      }
      throw err;
    }
  }

  const candidateList = Array.from(uniqueStakers).sort();
  const stakers: StakerWeightInput[] = [];
  const activeStakers: Address[] = [];
  let sumStakedBalances = 0n;

  const batches: Address[][] = [];
  for (let i = 0; i < candidateList.length; i += MULTICALL_BATCH_SIZE) {
    batches.push(candidateList.slice(i, i + MULTICALL_BATCH_SIZE));
  }

  interface StakerBatchResult {
    chunk: Address[];
    dwellTuples: Array<readonly [bigint, bigint, bigint, bigint, bigint]>;
    weights: Array<readonly [bigint, bigint, bigint]>;
  }

  const batchResults: Array<StakerBatchResult | undefined> = new Array(batches.length);
  let nextBatchIdx = 0;
  const workerCount = Math.min(MULTICALL_MAX_CONCURRENCY, batches.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const batchIdx = nextBatchIdx;
        nextBatchIdx += 1;
        if (batchIdx >= batches.length) break;
        const chunk = batches[batchIdx]!;
        let dwellTuples: Array<readonly [bigint, bigint, bigint, bigint, bigint]>;
        let weights: Array<readonly [bigint, bigint, bigint]>;

        try {
          const [mcDwell, mcWeights] = await Promise.all([
            client.multicall({
              contracts: chunk.map((account) => ({
                address: vaultAddress,
                abi: RADEMA_VAULT_ABI,
                functionName: 'dwellWeightedAt' as const,
                args: [account, canonical.latestBlockTimestamp] as const,
              })),
              allowFailure: false,
              blockNumber: stateBlockNumber,
            }),
            client.multicall({
              contracts: chunk.map((account) => ({
                address: vaultAddress,
                abi: RADEMA_VAULT_ABI,
                functionName: 'holderWeightForEpoch' as const,
                args: [account, BigInt(epochId)] as const,
              })),
              allowFailure: false,
              blockNumber: stateBlockNumber,
            }),
          ]);
          dwellTuples = [...mcDwell];
          weights = [...mcWeights];
        } catch (multicallErr) {
          console.warn(
            '[RADEMA] Multicall3 failed during staker scan; falling back to chunked readContract:',
            multicallErr,
          );
          dwellTuples = [];
          weights = [];
          for (let k = 0; k < chunk.length; k += MULTICALL_FALLBACK_CONCURRENCY) {
            const sub = chunk.slice(k, k + MULTICALL_FALLBACK_CONCURRENCY);
            const [subDwell, subWeights] = await Promise.all([
              Promise.all(
                sub.map((account) =>
                  client.readContract({
                    address: vaultAddress,
                    abi: RADEMA_VAULT_ABI,
                    functionName: 'dwellWeightedAt',
                    args: [account, canonical.latestBlockTimestamp],
                    blockNumber: stateBlockNumber,
                  }),
                ),
              ),
              Promise.all(
                sub.map((account) =>
                  client.readContract({
                    address: vaultAddress,
                    abi: RADEMA_VAULT_ABI,
                    functionName: 'holderWeightForEpoch',
                    args: [account, BigInt(epochId)],
                    blockNumber: stateBlockNumber,
                  }),
                ),
              ),
            ]);
            dwellTuples.push(...subDwell);
            weights.push(...subWeights);
          }
        }

        batchResults[batchIdx] = { chunk, dwellTuples, weights };
      }
    }),
  );

  for (const res of batchResults) {
    if (!res) continue;
    const { chunk, dwellTuples, weights } = res;
    for (let j = 0; j < chunk.length; j += 1) {
      const account = chunk[j]!;
      const [, , rawBalance, , rawLastUpdateTime] = dwellTuples[j]!;
      const stakedBal = BigInt(rawBalance);
      const lastUpdateTime = BigInt(rawLastUpdateTime);
      const [effectiveWeight] = weights[j]!;
      sumStakedBalances += stakedBal;

      if (effectiveWeight > 0n) {
        stakers.push({ account, weightWei: effectiveWeight });
      }
      // Retain active stakers, epoch-eligible stakers, and any wallet touched after epochEndSec
      // so zero-lockup stakers entering and exiting inside Epoch E+1 before stateBlockNumber are never pruned.
      if (stakedBal > 0n || effectiveWeight > 0n || lastUpdateTime > epochEndSec) {
        activeStakers.push(account);
      }
    }
  }

  if (sumStakedBalances !== BigInt(totalStakedAtLatestBlock)) {
    throw new SettlementAbortError(
      `Staker discovery invariant failed at block ${stateBlockNumber}: sum(stakedBalances)=${sumStakedBalances} !== vault.totalStaked()=${totalStakedAtLatestBlock}`,
    );
  }

  return {
    availableReserveWei: BigInt(availableReserveWei),
    lastFinalizedAtSec: BigInt(lastFinalizedAtSec),
    epochDurationSec: BigInt(epochDurationSec),
    epochEndBlockNumber: Number(canonical.pinnedBlockNumber),
    epochEndBlockHash: canonical.pinnedBlockHash,
    latestBlockTimestampSec: canonical.latestBlockTimestamp,
    stakers,
    discoveredStakers: activeStakers,
    // Never advance lastStakerScanBlock past the settled epoch's canonical end block.
    scannedToBlock: canonical.pinnedBlockNumber.toString(),
  };
}

async function resumePendingEpochSettlement(params: {
  repo: StateRepository;
  pending: EpochProofSnapshot;
  vaultAddress: Address | null;
  keeperKey: Hex | null;
}): Promise<{ finalized: boolean; deferred: boolean }> {
  const { repo, pending, vaultAddress, keeperKey } = params;
  if (!vaultAddress) {
    await repo.saveEpochProof({ ...pending, status: 'FINALIZED' });
    return { finalized: true, deferred: false };
  }
  if (repo.isEphemeral()) {
    throw new SettlementAbortError(
      'Refusing on-chain settlement on ephemeral storage; configure DATABASE_URL',
    );
  }

  const client = createElysiumPublicClient();
  const [onChainEpoch, lastFinalizedAtSec, epochDurationSec, latestBlock] = await Promise.all([
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'epochs',
      args: [BigInt(pending.epochId)],
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'lastFinalizedAt',
    }),
    client.readContract({
      address: vaultAddress,
      abi: RADEMA_VAULT_ABI,
      functionName: 'epochDuration',
    }),
    client.getBlock({ blockTag: 'latest' }),
  ]);

  const [onChainRoot, , , , onChainFinalizedAt, , onChainVetoed] = onChainEpoch;
  if (onChainFinalizedAt > 0n) {
    if (onChainVetoed) {
      throw new SettlementAbortError(
        `Epoch ${pending.epochId} was vetoed on-chain; refusing to promote PENDING proof`,
      );
    }
    if (onChainRoot.toLowerCase() !== pending.merkleRoot.toLowerCase()) {
      throw new SettlementAbortError(
        `On-chain merkleRoot mismatch for epoch ${pending.epochId}: on-chain=${onChainRoot}, pending=${pending.merkleRoot}`,
      );
    }
    await repo.saveEpochProof({ ...pending, status: 'FINALIZED' });
    return { finalized: true, deferred: false };
  }

  if (!keeperKey) {
    throw new SettlementAbortError('KEEPER_PRIVATE_KEY is required for on-chain settlement');
  }

  const pendingEpochEndSec = BigInt(Math.floor(pending.epochEndMs / 1000));
  if (latestBlock.timestamp < pendingEpochEndSec) {
    return { finalized: false, deferred: true };
  }

  const totalPayoutWei = BigInt(pending.totalEpochPayoutWei);
  const cooldownSec = computeCooldownSec(BigInt(epochDurationSec));
  if (
    totalPayoutWei > 0n &&
    lastFinalizedAtSec > 0n &&
    latestBlock.timestamp < lastFinalizedAtSec + cooldownSec
  ) {
    return { finalized: false, deferred: true };
  }

  let finalizedTxHash: Hex;
  try {
    finalizedTxHash = await submitKeeperFinalizeEpoch(
      vaultAddress,
      keeperKey,
      pending.epochId,
      pending.merkleRoot === ZERO_BYTES32 ? ZERO_BYTES32 : pending.merkleRoot,
      totalPayoutWei,
      pending.snapshotCid,
    );
  } catch (err) {
    console.error(`[RADEMA] Retry finalizeEpoch failed for epoch ${pending.epochId}:`, err);
    throw new SettlementAbortError(
      'Epoch settlement retry aborted because finalizeEpoch transaction failed',
    );
  }

  await repo.saveEpochProof({
    ...pending,
    status: 'FINALIZED',
    finalizedTxHash,
  });
  return { finalized: true, deferred: false };
}

async function settleCompletedEpoch(params: {
  repo: StateRepository;
  epochId: number;
  epochStartMs: number;
  epochEndMs: number;
  scored: readonly ScoredStrategy[];
  userEntries: readonly UserStrategyEntry[];
  nowMs: number;
  knownStakers: readonly Address[];
  lastStakerScanBlock?: string;
  skipReadinessCheck?: boolean;
  skipFeePull?: boolean;
}): Promise<{
  snapshot: EpochProofSnapshot | null;
  deferred: boolean;
  discoveredStakers: Address[];
  scannedToBlock?: string;
}> {
  const {
    repo,
    epochId,
    epochStartMs,
    epochEndMs,
    scored,
    userEntries,
    nowMs,
    knownStakers,
    lastStakerScanBlock,
    skipReadinessCheck,
    skipFeePull,
  } = params;
  const vaultAddress = getConfiguredVaultAddress();
  const keeperKey = getKeeperPrivateKey();

  if (vaultAddress) {
    if (repo.isEphemeral()) {
      throw new SettlementAbortError(
        'Refusing on-chain settlement on ephemeral storage; configure DATABASE_URL',
      );
    }
    if (!keeperKey) {
      throw new SettlementAbortError('KEEPER_PRIVATE_KEY is required for on-chain settlement');
    }
    // Fail fast if VAULT_DEPLOY_BLOCK is missing before submitting any fee pull transaction.
    requireVaultDeployBlock();
  }

  let availableReserveWei = 0n;
  let lastFinalizedAtSec = 0n;
  let epochDurationSec = 0n;
  let latestBlockTimestampSec = 0n;
  let epochEndBlockNumber: number | undefined;
  let stakers: StakerWeightInput[] = [];
  let epochEndBlockHash: Hex = keccak256(
    encodePacked(['uint256', 'uint256'], [BigInt(epochId), BigInt(epochEndMs)]),
  );
  let discoveredStakers = [...knownStakers];
  let scannedToBlock = lastStakerScanBlock;

  if (vaultAddress && keeperKey) {
    if (!skipReadinessCheck) {
      try {
        const epochEndSec = BigInt(Math.floor(epochEndMs / 1000));
        const readiness = await checkOnChainSettlementReadiness(vaultAddress, epochEndSec);
        if (readiness.deferred) {
          return {
            snapshot: null,
            deferred: true,
            discoveredStakers,
            scannedToBlock,
          };
        }
      } catch (err) {
        console.error(`[RADEMA] Aborting epoch ${epochId} settlement preflight RPC check:`, err);
        if (err instanceof SettlementAbortError) {
          throw err;
        }
        throw new SettlementAbortError('Epoch settlement aborted because on-chain state read failed');
      }
    }

    // Pull Montra fees BEFORE reading availableReserve() so freshly pulled native HYPE enters this epoch's 70% arena partition.
    if (!skipFeePull) {
      await pullMontraFeesBeforeSettlement(vaultAddress, keeperKey);
    }

    try {
      const chainData = await fetchOnChainSettlementInputs(
        vaultAddress,
        epochId,
        epochEndMs,
        knownStakers,
        lastStakerScanBlock,
      );
      availableReserveWei = chainData.availableReserveWei;
      lastFinalizedAtSec = chainData.lastFinalizedAtSec;
      epochDurationSec = chainData.epochDurationSec;
      epochEndBlockNumber = chainData.epochEndBlockNumber;
      epochEndBlockHash = chainData.epochEndBlockHash;
      latestBlockTimestampSec = chainData.latestBlockTimestampSec;
      stakers = chainData.stakers;
      discoveredStakers = chainData.discoveredStakers;
      scannedToBlock = chainData.scannedToBlock;
    } catch (err) {
      console.error(`[RADEMA] Aborting epoch ${epochId} settlement due to RPC failure:`, err);
      if (err instanceof SettlementAbortError) {
        throw err;
      }
      throw new SettlementAbortError('Epoch settlement aborted because on-chain state read failed');
    }
  }

  // Pass on-chain availableReserve() directly (already excludes passivePoolReserved & totalUnclaimedAllocated).
  const settlement = settleEpoch({
    epochId,
    epochEndBlockHash,
    vaultBalanceWei: availableReserveWei,
    totalUnclaimedAllocatedWei: 0n,
    scoredStrategies: scored,
    stakers,
  });

  // Check on-chain payout cooldown (epochDuration / 2) BEFORE persisting or broadcasting non-zero finalizeEpoch.
  const cooldownSec = computeCooldownSec(epochDurationSec);
  if (
    vaultAddress &&
    settlement.totalEpochPayoutWei > 0n &&
    lastFinalizedAtSec > 0n &&
    latestBlockTimestampSec < lastFinalizedAtSec + cooldownSec
  ) {
    return {
      snapshot: null,
      deferred: true,
      discoveredStakers,
      scannedToBlock,
    };
  }

  const entryById = new Map(userEntries.map((e) => [e.id, e]));
  const strategies: EpochProofStrategy[] = scored.map((item) => {
    const userEntry = entryById.get(item.genome.id);
    return {
      id: item.genome.id,
      wallet: item.genome.wallet,
      origin: item.genome.origin,
      asset: item.genome.asset,
      canonicalDSL: item.genome.dsl,
      stopLossBps: item.genome.stopLossBps,
      cooldownBars: item.genome.cooldownBars,
      commitmentHash: userEntry?.commitmentHash ?? item.genome.commitmentHash,
      salt: userEntry?.salt,
      epochSharpe: item.epochSharpe,
      epochMmc: item.epochMmc,
      tStat: item.tStat,
      maxDrawdown: item.maxDrawdown,
      subWinPos: item.subWinPos,
      passedGate: item.passedGate,
      uniqueness: item.uniqueness,
      qualityScore: item.qualityScore,
      netReturnPct: item.simulation.netReturnPct,
    };
  });

  const snapshotBody = {
    epochId,
    epochStartMs,
    epochEndMs,
    ...(epochEndBlockNumber !== undefined ? { epochEndBlockNumber } : {}),
    epochEndBlockHash: settlement.epochEndBlockHash,
    merkleRoot: settlement.merkleRoot,
    totalEpochPayoutWei: settlement.totalEpochPayoutWei.toString(),
    strategies,
  };
  const snapshotCid = keccak256(toBytes(JSON.stringify(snapshotBody)));

  const baseSnapshot: EpochProofSnapshot = {
    epochId,
    status: vaultAddress ? 'PENDING' : 'FINALIZED',
    settledAtMs: nowMs,
    epochStartMs,
    epochEndMs,
    ...(epochEndBlockNumber !== undefined ? { epochEndBlockNumber } : {}),
    epochEndBlockHash: settlement.epochEndBlockHash,
    snapshotCid,
    merkleRoot: settlement.merkleRoot,
    epochBudgetWei: settlement.epochBudgetWei.toString(),
    totalEpochPayoutWei: settlement.totalEpochPayoutWei.toString(),
    unallocatedReserveWei: settlement.unallocatedReserveWei.toString(),
    activeSkillPoolWei: settlement.activeSkillPoolWei.toString(),
    activeStakePoolWei: settlement.activeStakePoolWei.toString(),
    holderYieldPoolWei: settlement.holderYieldPoolWei.toString(),
    superDrawPoolWei: settlement.superDrawPoolWei.toString(),
    emptyActiveFallbackApplied: settlement.emptyActiveFallbackApplied,
    superDrawWinners: settlement.superDrawWinners.map((w) => ({
      account: w.account,
      amountWei: w.amountWei.toString(),
      rank: w.rank,
    })),
    entries: settlement.entries.map((e) => ({
      account: e.account,
      amountWei: e.amountWei.toString(),
      activeSkillWei: e.activeSkillWei.toString(),
      activeStakeWei: e.activeStakeWei.toString(),
      holderYieldWei: e.holderYieldWei.toString(),
      superDrawWei: e.superDrawWei.toString(),
    })),
    proofs: settlement.proofs,
    strategies,
  };

  // Phase 1: Persist PENDING proof BEFORE broadcasting finalizeEpoch so crash/timeout never orphans Merkle proofs.
  await repo.saveEpochProof(baseSnapshot);

  if (vaultAddress && keeperKey) {
    let finalizedTxHash: Hex;
    try {
      finalizedTxHash = await submitKeeperFinalizeEpoch(
        vaultAddress,
        keeperKey,
        epochId,
        settlement.merkleRoot === ZERO_BYTES32 ? ZERO_BYTES32 : settlement.merkleRoot,
        settlement.totalEpochPayoutWei,
        snapshotCid,
      );
    } catch (err) {
      console.error(`[RADEMA] finalizeEpoch failed for epoch ${epochId} (PENDING proof preserved for safe retry):`, err);
      throw new SettlementAbortError('Epoch settlement aborted because finalizeEpoch transaction failed');
    }

    // Phase 2: Promote persisted proof to FINALIZED with on-chain tx hash.
    const finalizedSnapshot: EpochProofSnapshot = {
      ...baseSnapshot,
      status: 'FINALIZED',
      finalizedTxHash,
    };
    await repo.saveEpochProof(finalizedSnapshot);
    return {
      snapshot: finalizedSnapshot,
      deferred: false,
      discoveredStakers,
      scannedToBlock,
    };
  }

  return {
    snapshot: baseSnapshot,
    deferred: false,
    discoveredStakers,
    scannedToBlock,
  };
}

function collectAstRefAssets(node: AstNode, out: Set<AssetSymbol>): void {
  switch (node.kind) {
    case 'beta_spread':
    case 'lead_ret':
      out.add(node.refAsset);
      return;
    case 'neg':
    case 'fn1':
      collectAstRefAssets(node.arg, out);
      return;
    case 'ntz':
      collectAstRefAssets(node.x, out);
      return;
    case 'bin':
      collectAstRefAssets(node.left, out);
      collectAstRefAssets(node.right, out);
      return;
    case 'fn2':
      collectAstRefAssets(node.a, out);
      collectAstRefAssets(node.b, out);
      return;
    case 'clip':
      collectAstRefAssets(node.x, out);
      collectAstRefAssets(node.lo, out);
      collectAstRefAssets(node.hi, out);
      return;
    case 'if_gt':
      collectAstRefAssets(node.a, out);
      collectAstRefAssets(node.b, out);
      collectAstRefAssets(node.thenBranch, out);
      collectAstRefAssets(node.elseBranch, out);
      return;
    case 'num':
    case 'funding':
    case 'basis':
    case 'feat1n':
      return;
  }
}

export function collectCommittedSettlementAssets(
  entries: ReadonlyArray<Pick<UserStrategyEntry, 'asset' | 'dsl'>>,
): Set<AssetSymbol> {
  const assets = new Set<AssetSymbol>();
  for (const entry of entries) {
    assets.add(entry.asset);
    try {
      const parsed = parseRademaDSL(entry.dsl);
      collectAstRefAssets(parsed.ast, assets);
    } catch {
      // Ignore unparseable DSL strings; primary entry.asset remains strictly enforced.
    }
  }
  return assets;
}

export interface SettlementCoverageResult {
  blockingAssets: string[];
  warningAssets: string[];
  degradedAssets: AssetSymbol[];
}

/**
 * Enforces the strict 90% real-bar coverage gate on all core crypto markets AND on any
 * Wall Street HIP-3 market with an active committed user strategy in the settling epoch.
 * Uncommitted Wall Street markets during quiet off-hours or transient HIP-3 outages log a
 * warning without stalling on-chain HYPE settlement for the protocol.
 */
export function evaluateSettlementCoverage(params: {
  bundle: AlignedMarketBundle;
  settleBars: number;
  committedAssets: ReadonlySet<AssetSymbol>;
  minRealBarCoverage?: number;
}): SettlementCoverageResult {
  const {
    bundle,
    settleBars,
    committedAssets,
    minRealBarCoverage = SETTLEMENT_MIN_REAL_BAR_COVERAGE,
  } = params;
  const minRequiredBars = Math.ceil(settleBars * minRealBarCoverage);
  const blockingAssets: string[] = [];
  const warningAssets: string[] = [];
  const degradedAssets: AssetSymbol[] = [];
  const degradedSet = new Set<AssetSymbol>(bundle.degradedAssets ?? []);

  for (const asset of ASSETS) {
    const isMandatory = !isWallStreetAsset(asset) || committedAssets.has(asset);
    const series = bundle.series[asset] as SeriesWithCoverage | undefined;
    if (!series || series.candles.length === 0 || degradedSet.has(asset)) {
      degradedAssets.push(asset);
      const reason = `${asset}(missing)`;
      if (isMandatory) {
        blockingAssets.push(reason);
      } else {
        warningAssets.push(reason);
      }
      continue;
    }
    const hasFinalBar = series.hasFinalEvalBar ?? true;
    const matchedBars = series.matchedEvalBars ?? settleBars;
    if (hasFinalBar === false || matchedBars < minRequiredBars) {
      const reason = `${asset}(final=${hasFinalBar},matched=${matchedBars}/${settleBars})`;
      if (isMandatory) {
        blockingAssets.push(reason);
      } else {
        warningAssets.push(reason);
      }
    }
  }

  return { blockingAssets, warningAssets, degradedAssets };
}

async function executeEngineTick(options: TickOptions = {}): Promise<TickResult> {
  const repo = getRepository(options.repo);
  const nowMs = options.nowMs ?? Date.now();
  const fetcher = options.fetcher ?? globalThis.fetch;
  const allowSettlement = options.allowSettlement !== false;
  const vaultAddress = getConfiguredVaultAddress();

  const existingState = await repo.getArenaState();
  let authoritativeWindow: AuthoritativeEpochWindow | null = null;

  if (vaultAddress) {
    try {
      authoritativeWindow = await resolveAuthoritativeEpochWindow(nowMs, vaultAddress);
    } catch (err) {
      console.error('[RADEMA] Failed to sync epoch window from RademaVault:', err);
      if (
        allowSettlement &&
        existingState &&
        existingState.currentEpochId > 0 &&
        nowMs >= existingState.epochEndMs + SETTLEMENT_CANDLE_GRACE_MS
      ) {
        throw new SettlementAbortError('Epoch settlement aborted because vault epoch sync failed');
      }
    }
  } else {
    authoritativeWindow = { ...deriveLocalEpochWindow(nowMs), source: 'local' };
  }

  let state: ArenaState;
  if (existingState) {
    state = { ...existingState, genomes: [...existingState.genomes] };
    // When vault is configured, on-chain epoch clock is strictly authoritative (prevents local-clock desync).
    if (authoritativeWindow && authoritativeWindow.source === 'onchain') {
      state.currentEpochId = authoritativeWindow.epochId;
      state.epochStartMs = authoritativeWindow.epochStartMs;
      state.epochEndMs = authoritativeWindow.epochEndMs;
    }
  } else {
    const bootWindow = authoritativeWindow ?? { epochId: 0, epochStartMs: nowMs, epochEndMs: nowMs };
    state = createInitialArenaState(nowMs, bootWindow);
  }

  // Ensure all Genesis genomes (GEN-001..GEN-010) are always present and synced with canonical DSLs.
  const genesisById = new Map(GENESIS_GENOMES.map((g) => [g.id, g]));
  state.genomes = state.genomes.map((g) => {
    const canonical = genesisById.get(g.id);
    if (canonical && g.origin === 'genesis' && g.dsl !== canonical.dsl) {
      return { ...g, dsl: canonical.dsl };
    }
    return g;
  });
  const existingIds = new Set(state.genomes.map((g) => g.id));
  const existingLineageIds = new Set(state.lineageNodes.map((n) => n.id));
  const nextLineageNodes = [...state.lineageNodes];
  for (const genesis of GENESIS_GENOMES) {
    if (!existingIds.has(genesis.id)) {
      state.genomes.unshift({ ...genesis, parentIds: [...genesis.parentIds], createdAtMs: nowMs });
      existingIds.add(genesis.id);
    }
    if (!existingLineageIds.has(genesis.id)) {
      nextLineageNodes.push({
        id: genesis.id,
        name: genesis.name,
        asset: genesis.asset,
        dsl: genesis.dsl,
        origin: genesis.origin,
        generation: genesis.generation,
        parentIds: [],
        qualityScore: 0,
        epochSharpe: 0,
        netReturnPct: 0,
        passedGate: false,
        createdAtMs: nowMs,
      });
      existingLineageIds.add(genesis.id);
    }
  }
  state.lineageNodes = nextLineageNodes;

  // Phase 0: Reconcile any orphaned PENDING proofs (e.g. process crash after on-chain broadcast
  // before DB Phase 2 promotion) so post-broadcast recovery is always reachable.
  let settledEpochId: number | null = null;
  let knownStakers = [...(state.knownStakers ?? [])];
  let lastStakerScanBlock = state.lastStakerScanBlock;

  if (allowSettlement && vaultAddress && authoritativeWindow?.source === 'onchain') {
    const lastFinalized = authoritativeWindow.lastFinalizedEpoch ?? 0;
    const reconcileCutoffEpochId = Math.max(lastFinalized, state.currentEpochId - 1);
    const pendingProofs = await repo.listPendingEpochProofs();
    for (const pending of pendingProofs) {
      if (pending.epochId > reconcileCutoffEpochId) continue;
      try {
        const resumed = await resumePendingEpochSettlement({
          repo,
          pending,
          vaultAddress,
          keeperKey: getKeeperPrivateKey(),
        });
        if (resumed.finalized) {
          settledEpochId = pending.epochId;
        }
      } catch (err) {
        // Strictly historical already-finalized epochs that were vetoed on-chain or mismatched
        // must not permanently brick subsequent epoch settlements.
        if (pending.epochId < state.currentEpochId && err instanceof SettlementAbortError) {
          console.error(
            `[RADEMA] Skipping unrecoverable historical PENDING proof for epoch ${pending.epochId}:`,
            err.message,
          );
          continue;
        }
        throw err;
      }
    }
  }

  // Phase 1: Settle any ended epoch BEFORE mutations using its exact [epochStartMs, epochEndMs] market window.
  // Wait SETTLEMENT_CANDLE_GRACE_MS past epochEndMs so Hyperliquid's final 1m candle is committed.
  // Public read routes pass allowSettlement: false so only authenticated cron ticks settle epochs.
  // Bounded catch-up loop drains consecutive zero-payout historical backlog epochs within a safe time budget.
  if (
    allowSettlement &&
    state.currentEpochId > 0 &&
    nowMs >= state.epochEndMs + SETTLEMENT_CANDLE_GRACE_MS
  ) {
    const catchUpLoopStartMs = Date.now();
    let catchUpCount = 0;

    while (
      state.currentEpochId > 0 &&
      nowMs >= state.epochEndMs + SETTLEMENT_CANDLE_GRACE_MS &&
      catchUpCount < MAX_CATCHUP_EPOCHS_PER_TICK &&
      (catchUpCount === 0 || Date.now() - catchUpLoopStartMs < CATCHUP_TIME_BUDGET_MS)
    ) {
      const prevEpochId = state.currentEpochId;
      const existingProof = await repo.getEpochProof(state.currentEpochId);
      let settlementDeferred = false;
      let settledPayoutWei = 0n;

      if (existingProof && existingProof.status === 'PENDING') {
        const resumed = await resumePendingEpochSettlement({
          repo,
          pending: existingProof,
          vaultAddress,
          keeperKey: getKeeperPrivateKey(),
        });
        if (resumed.finalized) {
          settledEpochId = state.currentEpochId;
          settledPayoutWei = BigInt(existingProof.totalEpochPayoutWei);
        } else {
          settlementDeferred = resumed.deferred;
        }
      } else if (existingProof && vaultAddress) {
        // Guard against 1-block reorg or pre-vault local proof where DB has FINALIZED for targetEpochId
        // (lastFinalized + 1) while on-chain epochs(targetEpochId).finalizedAt === 0.
        let onChainFinalizedAt = 0n;
        try {
          const client = createElysiumPublicClient();
          const onChainEpoch = await client.readContract({
            address: vaultAddress,
            abi: RADEMA_VAULT_ABI,
            functionName: 'epochs',
            args: [BigInt(state.currentEpochId)],
          });
          onChainFinalizedAt = onChainEpoch[4];
        } catch (err) {
          console.error(
            `[RADEMA] Aborting epoch ${state.currentEpochId} finalization verification:`,
            err,
          );
          throw new SettlementAbortError(
            'Epoch settlement aborted because on-chain state read failed',
          );
        }
        if (onChainFinalizedAt === 0n) {
          const resumed = await resumePendingEpochSettlement({
            repo,
            pending: existingProof,
            vaultAddress,
            keeperKey: getKeeperPrivateKey(),
          });
          if (resumed.finalized) {
            settledEpochId = state.currentEpochId;
            settledPayoutWei = BigInt(existingProof.totalEpochPayoutWei);
          } else {
            settlementDeferred = resumed.deferred;
          }
        } else {
          settledPayoutWei = BigInt(existingProof.totalEpochPayoutWei);
        }
      } else if (!existingProof) {
        const isExpiredCandleWindow = nowMs - state.epochEndMs > MAX_HISTORICAL_SETTLE_AGE_MS;

        if (isExpiredCandleWindow) {
          // Older than Hyperliquid's ~5,000-bar 1m retention window (~3.47 days): bypass market fetch
          // and finalize an empty zero-payout epoch so sequential catch-up self-heals cleanly.
          const keeperKey = getKeeperPrivateKey();
          if (vaultAddress) {
            if (repo.isEphemeral()) {
              throw new SettlementAbortError(
                'Refusing on-chain settlement on ephemeral storage; configure DATABASE_URL',
              );
            }
            if (!keeperKey) {
              throw new SettlementAbortError('KEEPER_PRIVATE_KEY is required for on-chain settlement');
            }
            try {
              const client = createElysiumPublicClient();
              const latestBlock = await client.getBlock({ blockTag: 'latest' });
              const epochEndSec = BigInt(Math.floor(state.epochEndMs / 1000));
              if (latestBlock.timestamp < epochEndSec) {
                settlementDeferred = true;
              }
            } catch (err) {
              console.error(
                `[RADEMA] Aborting expired epoch ${state.currentEpochId} catch-up preflight:`,
                err,
              );
              throw new SettlementAbortError(
                'Epoch settlement aborted because on-chain state read failed',
              );
            }
          }

          if (!settlementDeferred) {
            const emptySnapshot: EpochProofSnapshot = {
              epochId: state.currentEpochId,
              status: vaultAddress ? 'PENDING' : 'FINALIZED',
              settledAtMs: nowMs,
              epochStartMs: state.epochStartMs,
              epochEndMs: state.epochEndMs,
              epochEndBlockHash: ZERO_BYTES32,
              snapshotCid: ZERO_BYTES32,
              merkleRoot: ZERO_BYTES32,
              epochBudgetWei: '0',
              totalEpochPayoutWei: '0',
              unallocatedReserveWei: '0',
              activeSkillPoolWei: '0',
              activeStakePoolWei: '0',
              holderYieldPoolWei: '0',
              superDrawPoolWei: '0',
              emptyActiveFallbackApplied: false,
              superDrawWinners: [],
              entries: [],
              proofs: {},
              strategies: [],
            };
            await repo.saveEpochProof(emptySnapshot);

            if (vaultAddress && keeperKey) {
              let finalizedTxHash: Hex;
              try {
                finalizedTxHash = await submitKeeperFinalizeEpoch(
                  vaultAddress,
                  keeperKey,
                  state.currentEpochId,
                  ZERO_BYTES32,
                  0n,
                  ZERO_BYTES32,
                );
              } catch (err) {
                console.error(
                  `[RADEMA] Empty catch-up finalizeEpoch failed for expired epoch ${state.currentEpochId}:`,
                  err,
                );
                throw new SettlementAbortError(
                  'Epoch settlement aborted because finalizeEpoch transaction failed',
                );
              }
              await repo.saveEpochProof({
                ...emptySnapshot,
                status: 'FINALIZED',
                finalizedTxHash,
              });
            }

            settledEpochId = state.currentEpochId;
          }
        } else {
          if (vaultAddress) {
            if (repo.isEphemeral()) {
              throw new SettlementAbortError(
                'Refusing on-chain settlement on ephemeral storage; configure DATABASE_URL',
              );
            }
            if (!getKeeperPrivateKey()) {
              throw new SettlementAbortError('KEEPER_PRIVATE_KEY is required for on-chain settlement');
            }
            requireVaultDeployBlock();
            try {
              const epochEndSec = BigInt(Math.floor(state.epochEndMs / 1000));
              const readiness = await checkOnChainSettlementReadiness(vaultAddress, epochEndSec);
              if (readiness.deferred) {
                settlementDeferred = true;
              }
            } catch (err) {
              console.error(`[RADEMA] Aborting epoch ${state.currentEpochId} settlement preflight:`, err);
              if (err instanceof SettlementAbortError) {
                throw err;
              }
              throw new SettlementAbortError(
                'Epoch settlement aborted because on-chain state read failed',
              );
            }
          }

          if (!settlementDeferred) {
            const settleBars = Math.max(1, Math.floor((state.epochEndMs - state.epochStartMs) / BAR_MS));
            let settlementBundle: AlignedMarketBundle;
            try {
              settlementBundle = await fetchAlignedMarketBundle({
                assets: ASSETS,
                evalStartMs: state.epochStartMs,
                evalEndMs: state.epochEndMs,
                cutoffMs: state.epochEndMs,
                fetcher,
              });
            } catch (err) {
              console.error(`[RADEMA] Settlement market fetch failed for epoch ${state.currentEpochId}:`, err);
              const staleState: ArenaState = {
                ...state,
                lastTickAtMs: nowMs,
                marketStatus: 'STALE',
                marketError: 'HyperCore market feed unavailable',
              };
              await repo.saveArenaState(staleState);
              return { state: staleState, mutated: false, settledEpochId };
            }

            const endedUserEntries = await repo.getUserStrategies(state.currentEpochId);
            const committedAssets = collectCommittedSettlementAssets(endedUserEntries);

            // Real-bar coverage gate: strictly enforce >=90% on crypto + committed Wall Street markets;
            // warn without stalling on-chain HYPE settlement when uncommitted Wall Street markets are thin/degraded.
            const coverage = evaluateSettlementCoverage({
              bundle: settlementBundle,
              settleBars,
              committedAssets,
            });
            if (coverage.warningAssets.length > 0) {
              console.warn(
                `[RADEMA] Epoch ${state.currentEpochId} continuing settlement with thin/degraded uncommitted Wall Street markets: ${coverage.warningAssets.join(', ')}`,
              );
            }
            if (coverage.blockingAssets.length > 0) {
              console.warn(
                `[RADEMA] Aborting epoch ${state.currentEpochId} settlement due to incomplete real-bar coverage: ${coverage.blockingAssets.join(', ')}`,
              );
              const staleState: ArenaState = {
                ...state,
                lastTickAtMs: nowMs,
                marketStatus: 'STALE',
                marketError: `Incomplete settlement candle coverage: ${coverage.blockingAssets.join(', ')}`,
              };
              await repo.saveArenaState(staleState);
              return { state: staleState, mutated: false, settledEpochId };
            }

            const endedUserGenomes = endedUserEntries.map(userEntryToGenome);
            const preMutationPool: StrategyGenome[] = [...state.genomes, ...endedUserGenomes];
            const settledScored = evaluatePopulation(preMutationPool, settlementBundle, settleBars);

            const settlementResult = await settleCompletedEpoch({
              repo,
              epochId: state.currentEpochId,
              epochStartMs: state.epochStartMs,
              epochEndMs: state.epochEndMs,
              scored: settledScored,
              userEntries: endedUserEntries,
              nowMs,
              knownStakers,
              lastStakerScanBlock,
              skipReadinessCheck: true,
              skipFeePull: catchUpCount > 0,
            });

            knownStakers = settlementResult.discoveredStakers;
            lastStakerScanBlock = settlementResult.scannedToBlock;
            if (settlementResult.deferred) {
              settlementDeferred = true;
            } else {
              settledEpochId = state.currentEpochId;
              if (settlementResult.snapshot) {
                settledPayoutWei = BigInt(settlementResult.snapshot.totalEpochPayoutWei);
              }
            }
          }
        }
      }

      // Advance epoch window only after verified finalization (not when cooldown deferred).
      if (!settlementDeferred) {
        if (vaultAddress) {
          currentEpochIdCache.delete(vaultAddress.toLowerCase());
          try {
            const refreshed = await resolveAuthoritativeEpochWindow(nowMs, vaultAddress);
            state.currentEpochId = refreshed.epochId;
            state.epochStartMs = refreshed.epochStartMs;
            state.epochEndMs = refreshed.epochEndMs;
          } catch (err) {
            console.error('[RADEMA] Failed to refresh post-settlement epoch window:', err);
            state.currentEpochId += 1;
            state.epochStartMs = state.epochEndMs;
            state.epochEndMs = state.epochEndMs + EPOCH_DURATION_MS;
          }
        } else {
          const localWindow = deriveLocalEpochWindow(nowMs);
          if (localWindow.epochId > state.currentEpochId) {
            state.currentEpochId = localWindow.epochId;
            state.epochStartMs = localWindow.epochStartMs;
            state.epochEndMs = localWindow.epochEndMs;
          } else {
            state.currentEpochId += 1;
            state.epochStartMs = state.epochEndMs;
            state.epochEndMs = state.epochEndMs + EPOCH_DURATION_MS;
          }
        }
      }

      catchUpCount += 1;
      // Stop immediately after deferred settlement, any non-zero payout (triggers cooldown), or non-monotonic epoch.
      if (settlementDeferred || settledPayoutWei > 0n || state.currentEpochId <= prevEpochId) {
        break;
      }
    }
  } else if (
    allowSettlement &&
    !vaultAddress &&
    authoritativeWindow &&
    authoritativeWindow.epochId > state.currentEpochId &&
    (state.currentEpochId === 0 || nowMs < state.epochEndMs)
  ) {
    state.currentEpochId = authoritativeWindow.epochId;
    state.epochStartMs = authoritativeWindow.epochStartMs;
    state.epochEndMs = authoritativeWindow.epochEndMs;
  }

  // Phase 2: Evaluate live rolling window for the active epoch and run scheduled mutation.
  const cutoffMs = Math.floor(nowMs / BAR_MS) * BAR_MS;
  const evalEndMs = cutoffMs;
  const evalStartMs = evalEndMs - EPOCH_BARS * BAR_MS;

  let bundle: AlignedMarketBundle;
  try {
    bundle = await fetchAlignedMarketBundle({
      assets: ASSETS,
      evalStartMs,
      evalEndMs,
      cutoffMs,
      fetcher,
    });
  } catch (err) {
    console.error('[RADEMA] Live HyperCore market fetch failed:', err);
    const staleState: ArenaState = {
      ...state,
      lastTickAtMs: nowMs,
      marketStatus: 'STALE',
      marketError: 'HyperCore market feed unavailable',
      knownStakers,
      ...(lastStakerScanBlock !== undefined ? { lastStakerScanBlock } : {}),
    };
    await repo.saveArenaState(staleState);
    return { state: staleState, mutated: false, settledEpochId };
  }

  const degradedAssetsSet = new Set<AssetSymbol>(
    ASSETS.filter((asset) => {
      const series = bundle.series[asset];
      return !series || series.candles.length === 0;
    }),
  );
  if (bundle.degradedAssets) {
    for (const asset of bundle.degradedAssets) {
      degradedAssetsSet.add(asset);
    }
  }
  const availableAssets = ASSETS.filter((asset) => !degradedAssetsSet.has(asset));

  const userEntries =
    state.currentEpochId > 0 ? await repo.getUserStrategies(state.currentEpochId) : [];
  const userGenomes = userEntries.map(userEntryToGenome);

  const liveFeatureContext = createFeatureContext(bundle);
  // Score protocol bots strictly separately from sealed mid-epoch user strategies so user return
  // vectors never perturb public bots' live epochMmc or uniqueness metrics.
  let genomes = [...state.genomes];
  let protocolScored = evaluatePopulation(genomes, bundle, EPOCH_BARS, liveFeatureContext);

  // Automatic population hygiene: purge degenerate/clone evolved bots and balance per-asset caps.
  const prunedGenomes = pruneDegenerateAndCloneGenomes(
    genomes,
    protocolScored,
    degradedAssetsSet,
  );
  let archive = state.archive;
  if (prunedGenomes.length !== genomes.length) {
    genomes = prunedGenomes;
    protocolScored = evaluatePopulation(genomes, bundle, EPOCH_BARS, liveFeatureContext);
    const survivingIds = new Set(genomes.map((g) => g.id));
    const cleanedCells: ArenaState['archive']['cells'] = {};
    for (const [cellKey, cell] of Object.entries(state.archive.cells)) {
      if (survivingIds.has(cell.strategyId)) {
        cleanedCells[cellKey] = cell;
      }
    }
    archive = updateMapElitesArchive({ ...state.archive, cells: cleanedCells }, protocolScored);
  } else {
    archive = updateMapElitesArchive(state.archive, protocolScored);
  }
  let lineageNodes = [...state.lineageNodes];
  let lineageEdges = [...state.lineageEdges];
  let lastMutationAtMs = state.lastMutationAtMs;
  let mutated = false;

  const shouldMutate =
    options.forceMutation === true ||
    lastMutationAtMs === null ||
    nowMs - lastMutationAtMs >= MUTATION_INTERVAL_MS;

  if (shouldMutate && availableAssets.length > 0) {
    // Balance parent selection across under-represented available assets
    // so evolutionary mutations do not collapse into a single-asset clone monoculture.
    const assetCounts = new Map<AssetSymbol, number>(availableAssets.map((a) => [a, 0]));
    for (const g of genomes) {
      if (g.origin !== 'user' && !degradedAssetsSet.has(g.asset)) {
        assetCounts.set(g.asset, (assetCounts.get(g.asset) ?? 0) + 1);
      }
    }
    const minAssetCount = Math.min(...Array.from(assetCounts.values()));
    const maxAssetCount = Math.max(...Array.from(assetCounts.values()));
    const underRepresentedAssets = new Set<AssetSymbol>(
      availableAssets.filter((a) => (assetCounts.get(a) ?? 0) <= minAssetCount + 1),
    );

    const availableGenesis = GENESIS_GENOMES.filter((g) => !degradedAssetsSet.has(g.asset));
    const archiveElites = Object.values(archive.cells)
      .filter((cell) => cell.genome.origin !== 'user' && !degradedAssetsSet.has(cell.genome.asset))
      .sort((a, b) => b.fitness - a.fitness)
      .map((cell) => cell.genome);

    let parentPool: StrategyGenome[];
    if (maxAssetCount >= minAssetCount + 4) {
      // Force breeding from the least-represented markets first until asset balance recovers.
      const scarceCandidates = [
        ...archiveElites.filter((g) => underRepresentedAssets.has(g.asset)),
        ...availableGenesis.filter((g) => underRepresentedAssets.has(g.asset)),
      ];
      parentPool =
        scarceCandidates.length > 0 ? scarceCandidates.slice(0, 6) : [...availableGenesis];
    } else {
      parentPool = archiveElites.length > 0 ? archiveElites.slice(0, 6) : [...availableGenesis];
    }

    const seed = (Math.floor(nowMs / 1000) ^ (state.currentEpochId * 2654435761)) >>> 0;
    const topScore = protocolScored.reduce((best, s) => Math.max(best, s.qualityScore), 0);
    const telemetrySummary = `Epoch ${state.currentEpochId}, active=${protocolScored.length}, bestQuality=${topScore.toFixed(3)}, archiveCells=${Object.keys(archive.cells).length}/16`;

    const existingProtocolReturnKeys = new Set(
      protocolScored
        .filter((s) => s.genome.origin !== 'user')
        .map((s) => formatBehavioralKey(s.genome.asset, s.simulation.netReturnPct)),
    );

    const isAcceptableCandidate = (genome: StrategyGenome): boolean => {
      if (degradedAssetsSet.has(genome.asset) || !bundle.series[genome.asset]) return false;
      if (genomes.some((g) => g.id === genome.id)) return false;
      try {
        const { ast } = parseRademaDSL(genome.dsl);
        const sim = evaluateStrategy({
          ast,
          asset: genome.asset,
          stopLossBps: genome.stopLossBps,
          cooldownBars: genome.cooldownBars,
          bundle,
          evalBars: EPOCH_BARS,
          featureContext: liveFeatureContext,
        });
        if (isDegenerateSimulation(sim)) return false;
        return !existingProtocolReturnKeys.has(
          formatBehavioralKey(genome.asset, sim.netReturnPct),
        );
      } catch {
        return false;
      }
    };

    let candidate = await mutateWithOptionalLLM({
      parents: parentPool,
      seed,
      geminiApiKey: process.env.GEMINI_API_KEY,
      groqApiKey: process.env.GROQ_API_KEY,
      telemetrySummary,
      fetcher,
    });
    let candidateAccepted = isAcceptableCandidate(candidate.genome);
    let fallbackCandidate = candidate;

    for (let attempt = 1; !candidateAccepted && attempt <= 3; attempt += 1) {
      const retrySeed = (seed + attempt * 7919) >>> 0;
      const retryCandidate = await mutateWithOptionalLLM({
        parents: parentPool,
        seed: retrySeed,
        mode: 'symbolic',
      });
      if (
        !genomes.some((g) => g.id === retryCandidate.genome.id) &&
        genomes.some((g) => g.id === fallbackCandidate.genome.id)
      ) {
        fallbackCandidate = retryCandidate;
      }
      if (isAcceptableCandidate(retryCandidate.genome)) {
        candidate = retryCandidate;
        candidateAccepted = true;
      }
    }

    if (!candidateAccepted) {
      candidate = fallbackCandidate;
    }

    const shouldAcceptChild = candidateAccepted || options.forceMutation === true;
    const childGenome: StrategyGenome = {
      ...candidate.genome,
      createdAtMs: nowMs,
    };

    if (shouldAcceptChild && !genomes.some((g) => g.id === childGenome.id)) {
      genomes.push(childGenome);
      protocolScored = evaluatePopulation(genomes, bundle, EPOCH_BARS, liveFeatureContext);
      archive = updateMapElitesArchive(archive, protocolScored);

      const childScored = protocolScored.find((s) => s.genome.id === childGenome.id);
      lineageNodes.push({
        id: childGenome.id,
        name: childGenome.name,
        asset: childGenome.asset,
        dsl: childGenome.dsl,
        origin: childGenome.origin,
        generation: childGenome.generation,
        parentIds: [...candidate.parentIds],
        mutationOp: candidate.mutationOp,
        mutationDiff: candidate.mutationDiff,
        rationale: candidate.rationale,
        qualityScore: childScored?.qualityScore ?? 0,
        epochSharpe: childScored?.epochSharpe ?? 0,
        netReturnPct: childScored?.simulation.netReturnPct ?? 0,
        passedGate: childScored?.passedGate ?? false,
        createdAtMs: nowMs,
      });

      for (const parentId of candidate.parentIds) {
        lineageEdges.push({
          parentId,
          childId: childGenome.id,
          mutationOp: candidate.mutationOp,
          mutationDiff: candidate.mutationDiff,
          createdAtMs: nowMs,
        });
      }

      const prunedLineage = pruneLineage(lineageNodes, lineageEdges);
      lineageNodes = prunedLineage.lineageNodes;
      lineageEdges = prunedLineage.lineageEdges;
      mutated = true;
    }

    lastMutationAtMs = nowMs;
  }

  // Score sealed mid-epoch user entries in isolation (never co-scored with protocol bots mid-epoch).
  const userScored =
    userGenomes.length > 0
      ? evaluatePopulation(userGenomes, bundle, EPOCH_BARS, liveFeatureContext)
      : [];
  const scored = [...protocolScored, ...userScored];

  // Sync latest scores into existing lineage nodes so the evolution graph stays accurate.
  const scoredById = new Map(protocolScored.map((s) => [s.genome.id, s]));
  lineageNodes = lineageNodes.map((node) => {
    const match = scoredById.get(node.id);
    if (!match) return node;
    return {
      ...node,
      qualityScore: match.qualityScore,
      epochSharpe: match.epochSharpe,
      netReturnPct: match.simulation.netReturnPct,
      passedGate: match.passedGate,
    };
  });

  const archiveIds = new Set(Object.values(archive.cells).map((cell) => cell.strategyId));
  genomes = pruneEvolvedPool(genomes, protocolScored, archiveIds);

  const assetVolRatios = computeAssetVolRatios(bundle, liveFeatureContext);
  // Strictly exclude sealed mid-epoch user strategies from ensembleSignals so user positions never leak into contributors[].
  const currentPositions: Record<string, number> = {};
  for (const s of protocolScored) {
    currentPositions[s.genome.id] = s.simulation.lastSignal;
  }
  const ensembleSignals = computeEnsembleSignals({
    genomes: protocolScored,
    currentPositions,
    assetVolRatios,
    unlocked: true,
  });
  const marketSnapshots = buildMarketSnapshots(bundle, assetVolRatios, state.marketSnapshots);
  const liveAnchors = buildLiveAnchorsFromBundle(protocolScored, bundle);
  const benchmarkAnchor = buildBenchmarkAnchorFromBundle(bundle);
  const protocolTradeEvents = buildProtocolTradeEventsFromBundle(protocolScored, bundle);
  const recentCandles = buildRecentCandlesFromBundle(bundle, EPOCH_BARS);
  const agentBrains = buildAgentBrainsFromBundle(
    protocolScored,
    bundle,
    liveAnchors,
    liveFeatureContext,
  );

  // Preserve previous telemetry for transiently degraded HIP-3 assets so available markets keep ticking cleanly.
  const serializedScored = scored.map(serializeScoredStrategy);
  if (degradedAssetsSet.size > 0) {
    const freshlyScoredIds = new Set(serializedScored.map((s) => s.genome.id));
    const activeGenomeIds = new Set([...genomes, ...userGenomes].map((g) => g.id));
    for (const prevScored of state.scoredStrategies) {
      if (
        degradedAssetsSet.has(prevScored.genome.asset) &&
        activeGenomeIds.has(prevScored.genome.id) &&
        !freshlyScoredIds.has(prevScored.genome.id)
      ) {
        serializedScored.push(prevScored);
        freshlyScoredIds.add(prevScored.genome.id);
      }
    }
    if (state.liveAnchors) {
      for (const [id, anchor] of Object.entries(state.liveAnchors)) {
        if (degradedAssetsSet.has(anchor.asset) && activeGenomeIds.has(id) && !(id in liveAnchors)) {
          liveAnchors[id] = anchor;
        }
      }
    }
    if (state.agentBrains) {
      for (const [id, brain] of Object.entries(state.agentBrains)) {
        if (degradedAssetsSet.has(brain.asset) && activeGenomeIds.has(id) && !(id in agentBrains)) {
          agentBrains[id] = brain;
        }
      }
    }
    if (state.recentCandles) {
      for (const asset of degradedAssetsSet) {
        const prevCandles = state.recentCandles[asset];
        if (Array.isArray(prevCandles) && prevCandles.length > 0 && !recentCandles[asset]) {
          recentCandles[asset] = prevCandles;
        }
      }
    }
  }
  const rawEpochIds = await repo.listEpochIds();
  // When RademaVault is active, exclude legacy pre-vault local-clock epoch IDs (> on-chain ceiling).
  const maxRecentEpochId =
    vaultAddress && state.currentEpochId > 0
      ? Math.max(
          state.currentEpochId,
          (await resolveNextEpochIdForArena(state.currentEpochId)) - 1,
        )
      : null;
  const recentEpochIds =
    maxRecentEpochId !== null
      ? rawEpochIds.filter((id) => id > 0 && id <= maxRecentEpochId)
      : rawEpochIds;

  const nextState: ArenaState = {
    version: 1,
    currentEpochId: state.currentEpochId,
    epochStartMs: state.epochStartMs,
    epochEndMs: state.epochEndMs,
    lastTickAtMs: nowMs,
    lastMutationAtMs,
    marketStatus: 'LIVE',
    marketError: null,
    marketSnapshots,
    genomes,
    scoredStrategies: serializedScored,
    archive,
    ensembleSignals,
    lineageNodes,
    lineageEdges,
    recentEpochIds,
    knownStakers,
    ...(lastStakerScanBlock !== undefined ? { lastStakerScanBlock } : {}),
    liveAnchors,
    benchmarkAnchor,
    protocolTradeEvents,
    recentCandles,
    agentBrains,
  };

  await repo.saveArenaState(nextState);
  return { state: nextState, mutated, settledEpochId };
}

export async function runEngineTick(options: TickOptions = {}): Promise<TickResult> {
  const allowSettlement = options.allowSettlement !== false;
  const repo = getRepository(options.repo);

  const executeLocked = async (): Promise<TickResult> => {
    if (repo.withTickLock) {
      const lockedResult = await repo.withTickLock(() => executeEngineTick(options));
      if (lockedResult !== null) {
        return lockedResult;
      }
      // Another replica holds the advisory lock; return latest persisted state cleanly.
      const nowMs = options.nowMs ?? Date.now();
      const persisted = await repo.getArenaState();
      return {
        state: persisted ?? createInitialArenaState(nowMs, deriveLocalEpochWindow(nowMs)),
        mutated: false,
        settledEpochId: null,
      };
    }
    return executeEngineTick(options);
  };

  if (!allowSettlement) {
    // Never block or fail public page loads while an authoritative settlement tick is in flight.
    if (activeSettlementPromise) {
      const nowMs = options.nowMs ?? Date.now();
      const persisted = await repo.getArenaState();
      return {
        state: persisted ?? createInitialArenaState(nowMs, deriveLocalEpochWindow(nowMs)),
        mutated: false,
        settledEpochId: null,
      };
    }
    if (activeRefreshPromise) {
      return activeRefreshPromise;
    }
    activeRefreshPromise = executeLocked().finally(() => {
      activeRefreshPromise = null;
    });
    return activeRefreshPromise;
  }

  // Settlement callers MUST never be satisfied by an in-flight allowSettlement: false refresh.
  if (activeSettlementPromise) {
    return activeSettlementPromise;
  }
  activeSettlementPromise = (async () => {
    if (activeRefreshPromise) {
      await activeRefreshPromise.catch(() => undefined);
    }
    return executeLocked();
  })().finally(() => {
    activeSettlementPromise = null;
  });
  return activeSettlementPromise;
}

async function fetchPreviewMarketBundleWithContext(
  nowMs = Date.now(),
  fetcher: typeof fetch = globalThis.fetch,
): Promise<{ bundle: AlignedMarketBundle; featureContext: FeatureContext }> {
  const cutoffMs = Math.floor(nowMs / BAR_MS) * BAR_MS;
  if (
    previewBundleCache &&
    previewBundleCache.cutoffMs === cutoffMs &&
    nowMs - previewBundleCache.fetchedAtMs < PREVIEW_BUNDLE_CACHE_TTL_MS
  ) {
    return {
      bundle: previewBundleCache.bundle,
      featureContext: previewBundleCache.featureContext,
    };
  }

  const evalEndMs = cutoffMs;
  const evalStartMs = evalEndMs - PREVIEW_BARS * BAR_MS;
  const bundle = await fetchAlignedMarketBundle({
    assets: ASSETS,
    evalStartMs,
    evalEndMs,
    cutoffMs,
    fetcher,
  });
  const featureContext = createFeatureContext(bundle);

  previewBundleCache = { cutoffMs, fetchedAtMs: nowMs, bundle, featureContext };
  previewPeersCache = null;
  return { bundle, featureContext };
}

export async function fetchPreviewMarketBundle(
  nowMs = Date.now(),
  fetcher: typeof fetch = globalThis.fetch,
): Promise<AlignedMarketBundle> {
  const { bundle } = await fetchPreviewMarketBundleWithContext(nowMs, fetcher);
  return bundle;
}

const MAX_PREVIEW_PUBLIC_PEERS = 12;

interface ParsedPublicPeer {
  genome: StrategyGenome & { origin: Exclude<StrategyOrigin, 'user'> };
  ast: AstNode;
}

function tryParsePublicPeer(genome: StrategyGenome): ParsedPublicPeer | null {
  // Security invariant: never simulate or correlate private user submissions in preview.
  if (genome.origin === 'user') return null;
  if (typeof genome.dsl !== 'string') return null;
  const trimmed = genome.dsl.trim();
  if (trimmed.length === 0 || trimmed === REDACTED_USER_DSL) return null;
  try {
    const parsed = parseRademaDSL(trimmed);
    return {
      genome: { ...genome, origin: genome.origin },
      ast: parsed.ast,
    };
  } catch {
    return null;
  }
}

export async function runPreviewSimulation(params: {
  dsl: string;
  asset: AssetSymbol;
  stopLossBps: number;
  cooldownBars: number;
  nowMs?: number;
  fetcher?: typeof fetch;
}): Promise<PreviewSimulationResult> {
  const parsed = parseRademaDSL(params.dsl);
  const canonicalDSL = canonicalPrint(parsed.ast);
  const { bundle, featureContext } = await fetchPreviewMarketBundleWithContext(
    params.nowMs,
    params.fetcher,
  );

  const simulation = evaluateStrategy({
    ast: parsed.ast,
    asset: params.asset,
    stopLossBps: params.stopLossBps,
    cooldownBars: params.cooldownBars,
    bundle,
    evalBars: PREVIEW_BARS,
    featureContext,
  });

  const previewGenome: StrategyGenome = {
    id: 'PREVIEW',
    name: 'Preview Diagnostic',
    description: '6h Diagnostic Preview',
    asset: params.asset,
    dsl: canonicalDSL,
    stopLossBps: params.stopLossBps,
    cooldownBars: params.cooldownBars,
    origin: 'user',
    generation: 0,
    parentIds: [],
  };
  const [scored] = scoreEpochStrategies([{ genome: previewGenome, simulation }]);

  const arenaState = await getRepository()
    .getArenaState()
    .catch(() => null);

  // Strictly filter to public protocol bots (origin !== 'user') sorted by qualityScore descending.
  const publicScoredGenomes: StrategyGenome[] = [];
  if (arenaState && Array.isArray(arenaState.scoredStrategies)) {
    const publicScored = arenaState.scoredStrategies
      .filter((item) => item.genome.origin !== 'user')
      .sort((a, b) => b.qualityScore - a.qualityScore || a.genome.id.localeCompare(b.genome.id));
    for (const item of publicScored) {
      publicScoredGenomes.push(item.genome);
    }
  }

  const peerCacheKey = `${bundle.cutoffMs}|${publicScoredGenomes
    .map((g) => `${g.id}:${g.asset}:${g.stopLossBps}:${g.cooldownBars}:${g.dsl}`)
    .join(';')}`;

  let peersEntry = previewPeersCache;
  if (!peersEntry || peersEntry.cacheKey !== peerCacheKey) {
    const rankedPublicArenaPeers: ParsedPublicPeer[] = [];
    for (const genome of publicScoredGenomes) {
      const parsedPeer = tryParsePublicPeer(genome);
      if (parsedPeer) {
        rankedPublicArenaPeers.push(parsedPeer);
      }
    }

    const parsedGenesisPeers: ParsedPublicPeer[] = [];
    for (const genome of GENESIS_GENOMES) {
      const parsedPeer = tryParsePublicPeer(genome);
      if (parsedPeer) {
        parsedGenesisPeers.push(parsedPeer);
      }
    }

    const seenPeerIds = new Set<string>();
    const publicPeerPool: ParsedPublicPeer[] = [];
    for (const peer of [...rankedPublicArenaPeers, ...parsedGenesisPeers]) {
      const peerSeries = bundle.series[peer.genome.asset];
      if (!peerSeries || peerSeries.candles.length === 0) continue;
      if (seenPeerIds.has(peer.genome.id)) continue;
      seenPeerIds.add(peer.genome.id);
      publicPeerPool.push(peer);
      if (publicPeerPool.length >= MAX_PREVIEW_PUBLIC_PEERS) break;
    }

    const ghostPeer =
      rankedPublicArenaPeers.find((p) => {
        const s = bundle.series[p.genome.asset];
        return Boolean(s && s.candles.length > 0);
      }) ??
      parsedGenesisPeers.find((p) => {
        const s = bundle.series[p.genome.asset];
        return Boolean(s && s.candles.length > 0);
      })!;

    const simulatedPublicPeers: PublicPeerSimulation[] = publicPeerPool.map((peer) => ({
      genome: peer.genome,
      simulation: evaluateStrategy({
        ast: peer.ast,
        asset: peer.genome.asset,
        stopLossBps: peer.genome.stopLossBps,
        cooldownBars: peer.genome.cooldownBars,
        bundle,
        evalBars: PREVIEW_BARS,
        featureContext,
      }),
    }));

    const ghostEntry = simulatedPublicPeers.find((p) => p.genome.id === ghostPeer.genome.id) ?? {
      genome: ghostPeer.genome,
      simulation: evaluateStrategy({
        ast: ghostPeer.ast,
        asset: ghostPeer.genome.asset,
        stopLossBps: ghostPeer.genome.stopLossBps,
        cooldownBars: ghostPeer.genome.cooldownBars,
        bundle,
        evalBars: PREVIEW_BARS,
        featureContext,
      }),
    };

    const [ghostScored] = scoreEpochStrategies([ghostEntry]);
    peersEntry = {
      cacheKey: peerCacheKey,
      simulatedPublicPeers,
      ghostPeer: ghostPeer.genome,
      ghostEntry,
      ghostScored,
    };
    previewPeersCache = peersEntry;
  }

  const { simulatedPublicPeers, ghostPeer, ghostEntry, ghostScored } = peersEntry;
  const userQualityScore = scored?.qualityScore ?? 0;
  const ghostQualityScore = ghostScored?.qualityScore ?? 0;

  const ghostLeader: PreviewGhostLeader = {
    id: ghostPeer.id,
    name: ghostPeer.name,
    asset: ghostPeer.asset,
    origin: ghostPeer.origin,
    netReturnPct: ghostEntry.simulation.netReturnPct,
    qualityScore: ghostQualityScore,
    epochSharpe: ghostScored?.epochSharpe ?? 0,
    equityCurve: ghostEntry.simulation.equityCurve,
    deltaNetReturnPct: simulation.netReturnPct - ghostEntry.simulation.netReturnPct,
    deltaQualityScore: userQualityScore - ghostQualityScore,
  };

  const diagnostics = runStrategyDiagnostics({
    genome: previewGenome,
    simulation,
    bundle,
    publicPeers: simulatedPublicPeers,
    featureContext,
  });

  return {
    diagnosticBadge: DIAGNOSTIC_PREVIEW_BADGE,
    canonicalDSL,
    astStats: {
      nodes: parsed.nodes,
      depth: parsed.depth,
    },
    metrics: {
      netReturnPct: simulation.netReturnPct,
      epochSharpe: scored?.epochSharpe ?? 0,
      annualizedSharpe: scored?.annualizedSharpe ?? 0,
      tStat: scored?.tStat ?? 0,
      maxDrawdown: simulation.maxDrawdown,
      subWinPos: scored?.subWinPos ?? 0,
      activeBars: simulation.activeBars,
      totalTurnover: simulation.totalTurnover,
      realizedVol: simulation.realizedVol,
      stopLossTriggers: simulation.stopLossTriggers,
      passedGate: scored?.passedGate ?? false,
    },
    attribution: {
      grossReturnPct: simulation.grossReturnPct,
      feeDragPct: simulation.feeDragPct,
      fundingPnlPct: simulation.fundingPnlPct,
      netReturnPct: simulation.netReturnPct,
    },
    ghostLeader,
    diagnostics,
    equityCurve: simulation.equityCurve,
    timestamps: simulation.timestamps,
    lastSignal: simulation.lastSignal,
    marketStatus: 'LIVE',
  };
}
