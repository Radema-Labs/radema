import { ASSETS, type AssetSymbol } from '@radema/engine';
import type { LiveAnchor, MarketSnapshotSummary } from '@/lib/repo/types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';
import type { AssetMidState } from '@/lib/hooks/useHyperCoreStream';
import { BASE_NOTIONAL_USD, type LiveAgentMetrics } from '@/lib/hooks/useLiveArenaMetrics';
import { formatSignedPct, formatSignedUsd } from '@/lib/format';

export type MarketMood = 'Calm' | 'Active' | 'Volatile' | 'Turbulent';

export interface MarketPulseItem {
  asset: AssetSymbol;
  price: number | null;
  change30mPct: number | null;
  volRatio: number;
  mood: MarketMood;
  upCount: number;
  downCount: number;
  flatCount: number;
  totalBots: number;
  upPct: number;
  downPct: number;
  flatPct: number;
  dominantDirection: 'UP' | 'DOWN' | 'FLAT';
  consensusLabel: string;
}

export interface ComputeMarketPulseParams {
  strategies: readonly PublicScoredStrategy[];
  marketSnapshots: readonly MarketSnapshotSummary[];
  mids?: Partial<Record<AssetSymbol, AssetMidState>>;
  liveAnchors?: Record<string, LiveAnchor>;
}

export interface LiveRaceNarrationParams {
  activeAsset: AssetSymbol;
  marketPulse: readonly MarketPulseItem[];
  strategies: readonly PublicScoredStrategy[];
  metricsById: Record<string, LiveAgentMetrics>;
  liveRankedIds: readonly string[];
  liveAnchors?: Record<string, LiveAnchor>;
  remainingMs?: number | null;
  replayMinute?: number | null;
  replayTotalMinutes?: number;
}

const DIRECTION_THRESHOLD = 0.05;

export function classifyMarketMood(volRatio: number): MarketMood {
  if (!Number.isFinite(volRatio) || volRatio < 0.85) return 'Calm';
  if (volRatio < 1.25) return 'Active';
  if (volRatio < 1.75) return 'Volatile';
  return 'Turbulent';
}

function resolvePublicBotDirection(
  strategy: PublicScoredStrategy,
  liveAnchors: Record<string, LiveAnchor> | undefined,
): -1 | 0 | 1 {
  const anchor = liveAnchors?.[strategy.genome.id];
  if (anchor && Number.isFinite(anchor.livePosition)) {
    if (anchor.livePosition >= DIRECTION_THRESHOLD) return 1;
    if (anchor.livePosition <= -DIRECTION_THRESHOLD) return -1;
    return 0;
  }

  const positions = strategy.simulation.positions;
  if (positions && positions.length > 0) {
    const lastPos = positions[positions.length - 1];
    if (typeof lastPos === 'number' && Number.isFinite(lastPos)) {
      if (lastPos >= DIRECTION_THRESHOLD) return 1;
      if (lastPos <= -DIRECTION_THRESHOLD) return -1;
    }
  }
  return 0;
}

/**
 * Allocates integer percentages summing exactly to 100 via largest-remainder rounding.
 */
function allocatePercentages(
  upCount: number,
  downCount: number,
  flatCount: number,
): { upPct: number; downPct: number; flatPct: number } {
  const total = upCount + downCount + flatCount;
  if (total <= 0) {
    return { upPct: 0, downPct: 0, flatPct: 0 };
  }

  const exact = [
    { key: 'up' as const, val: (upCount / total) * 100 },
    { key: 'down' as const, val: (downCount / total) * 100 },
    { key: 'flat' as const, val: (flatCount / total) * 100 },
  ];

  const floors = exact.map((e) => ({
    key: e.key,
    floor: Math.floor(e.val),
    rem: e.val - Math.floor(e.val),
  }));

  let remainder = 100 - floors.reduce((acc, item) => acc + item.floor, 0);
  const byRem = [...floors].sort((a, b) => b.rem - a.rem);
  for (let i = 0; i < byRem.length && remainder > 0; i += 1) {
    byRem[i]!.floor += 1;
    remainder -= 1;
  }

  const out = { upPct: 0, downPct: 0, flatPct: 0 };
  for (const item of floors) {
    if (item.key === 'up') out.upPct = item.floor;
    else if (item.key === 'down') out.downPct = item.floor;
    else out.flatPct = item.floor;
  }
  return out;
}

/**
 * Computes real-time 4-market pulse cards (price, 30m move, mood, and public AI consensus).
 * Strictly filters to public protocol bots (`origin !== 'user'`) to preserve mid-epoch privacy.
 */
export function computeMarketPulseSummary({
  strategies,
  marketSnapshots,
  mids,
  liveAnchors,
}: ComputeMarketPulseParams): MarketPulseItem[] {
  const publicStrategies = strategies.filter((s) => s.genome.origin !== 'user');
  const snapshotByAsset = new Map<AssetSymbol, MarketSnapshotSummary>();
  for (const snap of marketSnapshots) {
    snapshotByAsset.set(snap.asset, snap);
  }

  return ASSETS.map((asset) => {
    const snapshot = snapshotByAsset.get(asset);
    const liveMid = mids?.[asset]?.price;
    const price =
      typeof liveMid === 'number' && Number.isFinite(liveMid) && liveMid > 0
        ? liveMid
        : snapshot && Number.isFinite(snapshot.lastPrice) && snapshot.lastPrice > 0
          ? snapshot.lastPrice
          : null;

    let change30mPct: number | null = null;
    if (
      price !== null &&
      snapshot?.windowStartPrice !== undefined &&
      Number.isFinite(snapshot.windowStartPrice) &&
      snapshot.windowStartPrice > 0
    ) {
      change30mPct = ((price - snapshot.windowStartPrice) / snapshot.windowStartPrice) * 100;
    } else if (snapshot && Number.isFinite(snapshot.change30mPct)) {
      change30mPct = snapshot.change30mPct;
    }

    const volRatio =
      snapshot && Number.isFinite(snapshot.volRatio) ? snapshot.volRatio : 1;
    const mood = classifyMarketMood(volRatio);

    let upCount = 0;
    let downCount = 0;
    let flatCount = 0;

    for (const s of publicStrategies) {
      if (s.genome.asset !== asset) continue;
      const dir = resolvePublicBotDirection(s, liveAnchors);
      if (dir > 0) upCount += 1;
      else if (dir < 0) downCount += 1;
      else flatCount += 1;
    }

    const totalBots = upCount + downCount + flatCount;
    const { upPct, downPct, flatPct } = allocatePercentages(upCount, downCount, flatCount);

    let dominantDirection: 'UP' | 'DOWN' | 'FLAT' = 'FLAT';
    let consensusLabel = 'Waiting';

    if (totalBots > 0) {
      if (upCount > downCount && upCount >= flatCount) {
        dominantDirection = 'UP';
        consensusLabel = `${upPct}% UP ↑`;
      } else if (downCount > upCount && downCount >= flatCount) {
        dominantDirection = 'DOWN';
        consensusLabel = `${downPct}% DOWN ↓`;
      } else if (upCount === downCount && upCount > flatCount) {
        dominantDirection = 'FLAT';
        consensusLabel = `${upPct}/${downPct} Split`;
      } else {
        dominantDirection = 'FLAT';
        consensusLabel = 'Waiting';
      }
    }

    return {
      asset,
      price,
      change30mPct,
      volRatio,
      mood,
      upCount,
      downCount,
      flatCount,
      totalBots,
      upPct,
      downPct,
      flatPct,
      dominantDirection,
      consensusLabel,
    };
  });
}

function pctToUsdDelta(pct: number): number {
  return (pct / 100) * BASE_NOTIONAL_USD;
}

/**
 * Deterministic 1-sentence plain-English race narrator for the Live Arena stage.
 * Strictly reads public protocol bots (`origin !== 'user'`) only.
 */
export function buildLiveRaceNarration({
  activeAsset,
  marketPulse,
  strategies,
  metricsById,
  liveRankedIds,
  liveAnchors,
  remainingMs = null,
  replayMinute = null,
  replayTotalMinutes = 0,
}: LiveRaceNarrationParams): string {
  // Strict privacy guard: never read user strategy positions, returns, or anchors
  const publicStrategies = strategies.filter((s) => s.genome.origin !== 'user');

  // Replay mode narration
  if (
    replayMinute !== null &&
    Number.isFinite(replayMinute) &&
    replayTotalMinutes > 0
  ) {
    const safeTotal = Math.max(1, Math.floor(replayTotalMinutes));
    const safeMin = Math.max(1, Math.min(safeTotal, Math.floor(replayMinute)));
    const barIdx = safeMin - 1;

    let bestReplayBot: PublicScoredStrategy | null = null;
    let bestReplayPct = Number.NEGATIVE_INFINITY;

    for (const strat of publicStrategies) {
      const curve = strat.simulation.equityCurve;
      if (curve.length === 0) continue;
      const idx = Math.min(barIdx, curve.length - 1);
      const eq = curve[idx];
      if (typeof eq !== 'number' || !Number.isFinite(eq)) continue;
      const retPct = (eq - 1) * 100;
      if (retPct > bestReplayPct) {
        bestReplayPct = retPct;
        bestReplayBot = strat;
      }
    }

    if (!bestReplayBot || !Number.isFinite(bestReplayPct)) {
      return `Replaying Minute ${safeMin} of ${safeTotal} · Watching public AI bots on HyperCore 1m bars.`;
    }

    const replayUsd = pctToUsdDelta(bestReplayPct);
    const usdStr = formatSignedUsd(replayUsd, Math.abs(replayUsd) >= 100 ? 0 : 2);
    return `Replaying Minute ${safeMin} of ${safeTotal} · #1 ${bestReplayBot.genome.name} at ${usdStr} (${formatSignedPct(bestReplayPct, 2)})`;
  }

  // Live mode narration
  const activePulse = marketPulse.find((item) => item.asset === activeAsset);
  const change30m = activePulse?.change30mPct ?? null;

  let marketPhrase: string;
  if (change30m === null || !Number.isFinite(change30m)) {
    marketPhrase = `${activeAsset} is syncing live prices`;
  } else if (change30m >= 0.15) {
    marketPhrase = `${activeAsset} is climbing ${formatSignedPct(change30m, 2)} (30m)`;
  } else if (change30m <= -0.15) {
    marketPhrase = `${activeAsset} is slipping ${formatSignedPct(change30m, 2)} (30m)`;
  } else {
    marketPhrase = `${activeAsset} is trading flat (${formatSignedPct(change30m, 2)})`;
  }

  // Order public bots strictly by liveRankedIds with identical-clone deduplication so
  // LIVE CALL agrees 100% with Podium, Duel Bar, and Kinetic Race Track.
  const rankedPublic = selectDistinctPublicLeaders({
    strategies,
    liveRankedIds,
    metricsById,
    liveAnchors,
    limit: 2,
  });

  const leader = rankedPublic[0] ?? null;
  if (!leader) {
    return `${marketPhrase} · Waiting for public AI bots to sync this 30-minute round.`;
  }

  const leaderMetrics = metricsById[leader.genome.id];
  const leaderRetPct = leaderMetrics
    ? leaderMetrics.liveReturnPct
    : leader.simulation.netReturnPct;
  const leaderUsd = leaderMetrics
    ? leaderMetrics.liveDollarPnl
    : pctToUsdDelta(leaderRetPct);

  const leaderDir =
    leaderMetrics?.hasLiveAnchor
      ? leaderMetrics.livePosition
      : resolvePublicBotDirection(leader, liveAnchors);

  const dirPhrase =
    leaderDir > 0
      ? 'betting UP'
      : leaderDir < 0
        ? 'betting DOWN'
        : 'waiting in cash';

  const leaderUsdLabel = formatSignedUsd(leaderUsd, Math.abs(leaderUsd) >= 100 ? 0 : 2);

  const runnerUp = rankedPublic[1] ?? null;
  let leadPhrase = '';
  if (runnerUp) {
    const secondMetrics = metricsById[runnerUp.genome.id];
    const secondRetPct = secondMetrics
      ? secondMetrics.liveReturnPct
      : runnerUp.simulation.netReturnPct;
    const secondUsd = secondMetrics
      ? secondMetrics.liveDollarPnl
      : pctToUsdDelta(secondRetPct);
    const diffUsd = leaderUsd - secondUsd;

    if (Math.abs(diffUsd) < 1) {
      leadPhrase = ', neck-and-neck with #2';
    } else if (diffUsd > 0) {
      leadPhrase = `, leading #2 by ${formatSignedUsd(diffUsd, Math.abs(diffUsd) >= 100 ? 0 : 2)}`;
    } else {
      leadPhrase = ', holding #1 on quality';
    }
  }

  const timePhrase =
    typeof remainingMs === 'number' && Number.isFinite(remainingMs) && remainingMs > 0
      ? ` with ${Math.max(1, Math.ceil(remainingMs / 60_000))}m left`
      : '';

  const isFlatMarket = change30m !== null && Math.abs(change30m) < 0.15;
  const mostlyWaiting =
    activePulse !== undefined &&
    activePulse.totalBots > 0 &&
    activePulse.flatCount >= activePulse.upCount &&
    activePulse.flatCount >= activePulse.downCount;

  if (isFlatMarket && mostlyWaiting) {
    if (leaderDir === 0) {
      return `${marketPhrase} · Most AI bots are waiting in cash, with #1 ${leader.genome.name} holding flat (${leaderUsdLabel} on $10K)${leadPhrase}${timePhrase}.`;
    }
    return `${marketPhrase} · Most AI bots are waiting in cash while #1 ${leader.genome.name} is ${dirPhrase} (${leaderUsdLabel} on $10K)${leadPhrase}${timePhrase}.`;
  }

  return `${marketPhrase} · #1 ${leader.genome.name} is ${dirPhrase} (${leaderUsdLabel} on $10K)${leadPhrase}${timePhrase}.`;
}

export interface SelectDistinctLeadersParams {
  strategies: readonly PublicScoredStrategy[];
  liveRankedIds: readonly string[];
  metricsById: Record<string, LiveAgentMetrics>;
  liveAnchors?: Record<string, LiveAnchor>;
  focusAsset?: AssetSymbol | null;
  limit?: number;
}

/**
 * Shared single-source-of-truth selector for public Arena leaders (#1, #2, #3, ...).
 * Strictly excludes sealed `origin === 'user'` entries and deduplicates behaviorally identical
 * same-asset clones (`asset + rounded 0.01% return`) so Podium, Duel Bar, LIVE CALL, Race Track,
 * and Equity Race always agree 100% on who is #1, #2, and #3.
 */
export function selectDistinctPublicLeaders({
  strategies,
  liveRankedIds,
  metricsById,
  focusAsset = null,
  limit = 5,
}: SelectDistinctLeadersParams): PublicScoredStrategy[] {
  const publicById = new Map<string, PublicScoredStrategy>();
  const eligible: PublicScoredStrategy[] = [];
  for (const s of strategies) {
    if (s.genome.origin === 'user') continue;
    if (focusAsset && s.genome.asset !== focusAsset) continue;
    publicById.set(s.genome.id, s);
    eligible.push(s);
  }
  if (eligible.length === 0) return [];

  const ordered: PublicScoredStrategy[] = [];
  const seenIds = new Set<string>();
  for (const id of liveRankedIds) {
    const match = publicById.get(id);
    if (match && !seenIds.has(id)) {
      ordered.push(match);
      seenIds.add(id);
    }
  }
  for (const s of eligible) {
    if (!seenIds.has(s.genome.id)) {
      ordered.push(s);
      seenIds.add(s.genome.id);
    }
  }

  const seenBehaviors = new Set<string>();
  const distinct: PublicScoredStrategy[] = [];
  const duplicates: PublicScoredStrategy[] = [];
  for (const s of ordered) {
    const live = metricsById[s.genome.id];
    const pct =
      live && Number.isFinite(live.liveReturnPct)
        ? live.liveReturnPct
        : Number.isFinite(s.simulation.netReturnPct)
          ? s.simulation.netReturnPct
          : 0;
    const key = `${s.genome.asset}:${Math.round(pct * 100)}`;
    if (!seenBehaviors.has(key)) {
      seenBehaviors.add(key);
      distinct.push(s);
    } else {
      duplicates.push(s);
    }
  }

  const cap = Math.max(1, Math.floor(limit));
  return [...distinct, ...duplicates].slice(0, cap);
}
