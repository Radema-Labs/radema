import {
  CRYPTO_ASSETS,
  getMarketCategory,
  getWallStreetMarketStatus,
  MARKET_SPECS,
  WALL_STREET_ASSETS,
  type AssetSymbol,
  type MarketCategory,
  type StrategyOrigin,
  type WallStreetSessionStatus,
} from '@radema/engine';
import { formatSignedPct } from '@/lib/format';
import type { LiveAnchor, MarketSnapshotSummary } from '@/lib/repo/types';

export interface CategoryPerformanceSummary {
  category: MarketCategory;
  label: string;
  assetCount: number;
  activeBotCount: number;
  leaderName: string | null;
  leaderAsset: AssetSymbol | null;
  leaderPnlPct: number;
  avgPnlPct: number;
  totalWins: number;
}

export interface AssetAiConsensus {
  asset: AssetSymbol;
  hlCoin: string;
  label: string;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  convictionPct: number; // 0..100
  netSignal: number; // -1..+1 weighted by live performance
  bullishBots: number;
  bearishBots: number;
  flatBots: number;
  topBotName: string | null;
  topBotId: string | null;
  topBotPnlPct: number;
  markPrice: number | null;
}

export interface WallStreetOverview {
  session: WallStreetSessionStatus;
  crypto: CategoryPerformanceSummary;
  wallStreet: CategoryPerformanceSummary;
  leadingCategory: 'crypto' | 'wallstreet' | 'tied';
  consensus: AssetAiConsensus[]; // ordered NVDA, TSLA, SP500, OIL
}

export interface WallStreetAgentInput {
  genome: {
    id: string;
    name: string;
    asset: AssetSymbol;
    origin?: StrategyOrigin;
  };
  simulation: {
    netReturnPct: number;
    lastSignal?: number;
    positions?: readonly number[];
  };
  epochSharpe?: number;
  qualityScore?: number;
  passedGate?: boolean;
  wins?: number;
}

export interface WallStreetLiveMetricOverride {
  liveReturnPct: number;
  livePosition?: -1 | 0 | 1;
  positionWeight?: number;
  hasLiveAnchor?: boolean;
}

export type LiveMidInput = number | null | undefined | { price: number | null };

export interface ComputeWallStreetOverviewParams {
  agents: readonly WallStreetAgentInput[];
  liveMids?: Partial<Record<AssetSymbol, LiveMidInput>>;
  liveAnchors?: Record<string, LiveAnchor>;
  metricsById?: Record<string, WallStreetLiveMetricOverride>;
  marketSnapshots?: readonly MarketSnapshotSummary[];
  nowMs?: number | null;
}

export interface WallStreetShareXParams {
  title: string;
  asset?: AssetSymbol;
  pnlPct?: number;
  deltaVsChampPct?: number;
  sessionBadge?: string;
  customHeadline?: string;
}

const CONSENSUS_DIRECTION_THRESHOLD = 0.12;
const BOT_ACTIVE_SIGNAL_THRESHOLD = 0.05;
const CATEGORY_TIE_EPSILON = 1e-4;
const MAX_TWEET_CHARS = 260;
const SHARE_SUFFIX = '@radematrade https://radema.trade';
const SSR_STATIC_SESSION_STATUS: WallStreetSessionStatus = {
  isNyseOpen: false,
  isWeekend: false,
  badge: 'HL HIP-3 · 24/7 LIVE',
  headline: 'Wall Street 24/7 AI Arena',
};

function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

function finiteOr(val: number | undefined, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function resolveMarkPrice(
  asset: AssetSymbol,
  liveMids: Partial<Record<AssetSymbol, LiveMidInput>> | undefined,
  snapshotByAsset: ReadonlyMap<AssetSymbol, MarketSnapshotSummary>,
): number | null {
  const rawMid = liveMids?.[asset];
  const candidate =
    typeof rawMid === 'number'
      ? rawMid
      : rawMid && typeof rawMid === 'object'
        ? rawMid.price
        : null;
  if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
    return candidate;
  }
  const snapPrice = snapshotByAsset.get(asset)?.lastPrice;
  if (typeof snapPrice === 'number' && Number.isFinite(snapPrice) && snapPrice > 0) {
    return snapPrice;
  }
  return null;
}

function resolveBotSignal(
  agent: WallStreetAgentInput,
  liveAnchor: LiveAnchor | undefined,
  metric: WallStreetLiveMetricOverride | undefined,
): number {
  if (metric && metric.hasLiveAnchor !== false) {
    if (typeof metric.positionWeight === 'number' && Number.isFinite(metric.positionWeight)) {
      return clamp(metric.positionWeight, -1, 1);
    }
    if (typeof metric.livePosition === 'number' && Number.isFinite(metric.livePosition)) {
      return clamp(metric.livePosition, -1, 1);
    }
  }
  if (liveAnchor) {
    if (
      typeof liveAnchor.positionWeight === 'number' &&
      Number.isFinite(liveAnchor.positionWeight)
    ) {
      return clamp(liveAnchor.positionWeight, -1, 1);
    }
    if (Number.isFinite(liveAnchor.livePosition)) {
      return clamp(liveAnchor.livePosition, -1, 1);
    }
  }
  if (typeof agent.simulation.lastSignal === 'number' && Number.isFinite(agent.simulation.lastSignal)) {
    return clamp(agent.simulation.lastSignal, -1, 1);
  }
  const positions = agent.simulation.positions;
  if (positions && positions.length > 0) {
    const lastPos = positions[positions.length - 1];
    if (typeof lastPos === 'number' && Number.isFinite(lastPos)) {
      return clamp(lastPos, -1, 1);
    }
  }
  return 0;
}

function resolveBotPnlPct(
  agent: WallStreetAgentInput,
  metric: WallStreetLiveMetricOverride | undefined,
): number {
  if (metric && Number.isFinite(metric.liveReturnPct)) {
    return metric.liveReturnPct;
  }
  return finiteOr(agent.simulation.netReturnPct, 0);
}

function computePerformanceWeight(pnlPct: number, sharpe: number): number {
  const upsideBoost = Math.max(0, pnlPct) * 0.5 + Math.max(0, sharpe) * 0.35;
  const downsidePenalty = Math.max(-0.75, Math.min(0, pnlPct * 0.25));
  return clamp(1 + Math.min(4, upsideBoost) + downsidePenalty, 0.25, 5);
}

function buildCategorySummary(
  category: MarketCategory,
  items: ReadonlyArray<{
    agent: WallStreetAgentInput;
    pnlPct: number;
    qualityScore: number;
  }>,
): CategoryPerformanceSummary {
  const label = category === 'crypto' ? 'Crypto Perps' : 'Wall Street 24/7';
  const assetCount = category === 'crypto' ? CRYPTO_ASSETS.length : WALL_STREET_ASSETS.length;

  if (items.length === 0) {
    return {
      category,
      label,
      assetCount,
      activeBotCount: 0,
      leaderName: null,
      leaderAsset: null,
      leaderPnlPct: 0,
      avgPnlPct: 0,
      totalWins: 0,
    };
  }

  let pnlSum = 0;
  let totalWins = 0;
  let leader = items[0]!;

  for (const item of items) {
    pnlSum += item.pnlPct;
    if (typeof item.agent.wins === 'number' && Number.isFinite(item.agent.wins)) {
      totalWins += Math.max(0, Math.trunc(item.agent.wins));
    } else if (item.pnlPct > 0) {
      totalWins += 1;
    }

    if (
      item.pnlPct > leader.pnlPct ||
      (item.pnlPct === leader.pnlPct && item.qualityScore > leader.qualityScore) ||
      (item.pnlPct === leader.pnlPct &&
        item.qualityScore === leader.qualityScore &&
        item.agent.genome.id.localeCompare(leader.agent.genome.id) < 0)
    ) {
      leader = item;
    }
  }

  return {
    category,
    label,
    assetCount,
    activeBotCount: items.length,
    leaderName: leader.agent.genome.name,
    leaderAsset: leader.agent.genome.asset,
    leaderPnlPct: leader.pnlPct,
    avgPnlPct: pnlSum / items.length,
    totalWins,
  };
}

/**
 * Computes real-time Crypto vs Wall Street 24/7 showdown metrics and performance-weighted
 * AI directional consensus for NVDA, TSLA, SP500, and OIL.
 * Strictly excludes sealed `origin === 'user'` strategies to preserve mid-epoch privacy.
 */
export function computeWallStreetOverview(
  params: ComputeWallStreetOverviewParams,
): WallStreetOverview {
  const { agents, liveMids, liveAnchors, metricsById, marketSnapshots, nowMs } = params;
  const session =
    nowMs === null ? SSR_STATIC_SESSION_STATUS : getWallStreetMarketStatus(nowMs);

  const snapshotByAsset = new Map<AssetSymbol, MarketSnapshotSummary>();
  if (marketSnapshots) {
    for (const snap of marketSnapshots) {
      snapshotByAsset.set(snap.asset, snap);
    }
  }

  const publicAgents = agents.filter((a) => a.genome.origin !== 'user');
  const enriched = publicAgents.map((agent) => {
    const metric = metricsById?.[agent.genome.id];
    const anchor = liveAnchors?.[agent.genome.id];
    const pnlPct = resolveBotPnlPct(agent, metric);
    const sharpe = finiteOr(agent.epochSharpe, 0);
    const qualityScore = finiteOr(agent.qualityScore, 0);
    const signal = resolveBotSignal(agent, anchor, metric);
    return {
      agent,
      pnlPct,
      sharpe,
      qualityScore,
      signal,
      category: getMarketCategory(agent.genome.asset),
    };
  });

  const cryptoItems = enriched.filter((item) => item.category === 'crypto');
  const wallStreetItems = enriched.filter((item) => item.category === 'wallstreet');

  const crypto = buildCategorySummary('crypto', cryptoItems);
  const wallStreet = buildCategorySummary('wallstreet', wallStreetItems);

  let leadingCategory: WallStreetOverview['leadingCategory'] = 'tied';
  if (crypto.activeBotCount > 0 || wallStreet.activeBotCount > 0) {
    if (crypto.avgPnlPct - wallStreet.avgPnlPct > CATEGORY_TIE_EPSILON) {
      leadingCategory = 'crypto';
    } else if (wallStreet.avgPnlPct - crypto.avgPnlPct > CATEGORY_TIE_EPSILON) {
      leadingCategory = 'wallstreet';
    }
  }

  const consensus: AssetAiConsensus[] = WALL_STREET_ASSETS.map((asset) => {
    const spec = MARKET_SPECS[asset];
    const assetItems = wallStreetItems.filter((item) => item.agent.genome.asset === asset);
    const markPrice = resolveMarkPrice(asset, liveMids, snapshotByAsset);

    if (assetItems.length === 0) {
      return {
        asset,
        hlCoin: spec.hlCoin,
        label: spec.label,
        direction: 'NEUTRAL',
        convictionPct: 0,
        netSignal: 0,
        bullishBots: 0,
        bearishBots: 0,
        flatBots: 0,
        topBotName: null,
        topBotId: null,
        topBotPnlPct: 0,
        markPrice,
      };
    }

    let weightedSignalSum = 0;
    let totalWeight = 0;
    let bullishBots = 0;
    let bearishBots = 0;
    let flatBots = 0;
    let topBot = assetItems[0]!;

    for (const item of assetItems) {
      const weight = computePerformanceWeight(item.pnlPct, item.sharpe);
      weightedSignalSum += item.signal * weight;
      totalWeight += weight;

      if (item.signal > BOT_ACTIVE_SIGNAL_THRESHOLD) {
        bullishBots += 1;
      } else if (item.signal < -BOT_ACTIVE_SIGNAL_THRESHOLD) {
        bearishBots += 1;
      } else {
        flatBots += 1;
      }

      if (
        item.pnlPct > topBot.pnlPct ||
        (item.pnlPct === topBot.pnlPct && item.qualityScore > topBot.qualityScore) ||
        (item.pnlPct === topBot.pnlPct &&
          item.qualityScore === topBot.qualityScore &&
          item.agent.genome.id.localeCompare(topBot.agent.genome.id) < 0)
      ) {
        topBot = item;
      }
    }

    const netSignal = totalWeight > 0 ? clamp(weightedSignalSum / totalWeight, -1, 1) : 0;
    const direction: AssetAiConsensus['direction'] =
      netSignal > CONSENSUS_DIRECTION_THRESHOLD
        ? 'LONG'
        : netSignal < -CONSENSUS_DIRECTION_THRESHOLD
          ? 'SHORT'
          : 'NEUTRAL';
    const convictionPct = Math.round(Math.min(100, Math.abs(netSignal) * 100));

    return {
      asset,
      hlCoin: spec.hlCoin,
      label: spec.label,
      direction,
      convictionPct,
      netSignal,
      bullishBots,
      bearishBots,
      flatBots,
      topBotName: topBot.agent.genome.name,
      topBotId: topBot.agent.genome.id,
      topBotPnlPct: topBot.pnlPct,
      markPrice,
    };
  });

  return {
    session,
    crypto,
    wallStreet,
    leadingCategory,
    consensus,
  };
}

/**
 * Builds a concise, high-impact X (Twitter) intent URL (<= 260 chars, zero spammy hashtags)
 * referencing @radematrade and https://radema.trade.
 */
export function buildWallStreetShareOnXUrl(params: WallStreetShareXParams): string {
  const { title, asset, pnlPct, deltaVsChampPct, sessionBadge, customHeadline } = params;

  const headline = customHeadline?.trim() || title.trim() || 'RADEMA 24/7 Wall Street AI Arena';
  const statParts: string[] = [];

  if (asset) {
    const spec = MARKET_SPECS[asset];
    statParts.push(spec ? `${spec.shortName} (${spec.hlCoin})` : asset);
  }
  if (typeof pnlPct === 'number' && Number.isFinite(pnlPct)) {
    statParts.push(`${formatSignedPct(pnlPct, 2)} OOS`);
  }
  if (typeof deltaVsChampPct === 'number' && Number.isFinite(deltaVsChampPct)) {
    statParts.push(`${formatSignedPct(deltaVsChampPct, 2)} vs Top AI`);
  }
  if (sessionBadge && sessionBadge.trim().length > 0) {
    statParts.push(sessionBadge.trim());
  }

  const body = statParts.length > 0 ? `${headline} — ${statParts.join(' · ')}` : headline;
  const maxBodyLen = MAX_TWEET_CHARS - SHARE_SUFFIX.length - 1;
  const trimmedBody =
    body.length <= maxBodyLen ? body : `${body.slice(0, Math.max(0, maxBodyLen - 1)).trimEnd()}…`;
  const text = `${trimmedBody} ${SHARE_SUFFIX}`.trim();

  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`;
}
