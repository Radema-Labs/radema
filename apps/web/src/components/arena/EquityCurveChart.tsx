'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  Activity,
  CandlestickChart,
  ChevronDown,
  ChevronUp,
  Flag,
  Layers,
  LineChart,
  Pause,
  Play,
  Share2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { ASSETS, type AssetSymbol } from '@radema/engine';
import { playArenaSound } from '@/lib/audio-fx';
import { REDACTED_USER_DSL, type ArenaStageMode, type ArenaUnitMode } from '@/lib/api-types';
import type {
  AgentBrainSnapshot,
  LiveAnchor,
  MarketSnapshotSummary,
  RecentCandle,
} from '@/lib/repo/types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';
import type { AssetMidState, OrderbookMicrostructure } from '@/lib/hooks/useHyperCoreStream';
import {
  BASE_NOTIONAL_USD,
  type BenchmarkLiveMetrics,
  type LiveAgentMetrics,
} from '@/lib/hooks/useLiveArenaMetrics';
import { PANEL_VARIANTS, RADEMA_EASE } from '@/lib/motion';
import { selectDistinctPublicLeaders } from '@/lib/arena-clarity';
import {
  formatAssetPrice,
  formatSignedPct,
  formatSignedUsd,
  formatUsdValue,
  formatUtcTime,
} from '@/lib/format';
import {
  AgentSigil,
  AgentSigilCrest,
  getAgentAccentColor,
  getAgentColorIndex,
  getAgentShortName,
} from './AgentSigil';
import { LiveCandleExecutionChart } from './LiveCandleExecutionChart';
import { ArenaRaceTrack } from './ArenaRaceTrack';

export interface EquityCurveChartProps {
  strategies: readonly PublicScoredStrategy[];
  metricsById: Record<string, LiveAgentMetrics>;
  liveRankedIds: readonly string[];
  benchmarkLive: BenchmarkLiveMetrics | null;
  unitMode: ArenaUnitMode;
  onChangeUnitMode: (mode: ArenaUnitMode) => void;
  stageMode?: ArenaStageMode;
  onChangeStageMode?: (mode: ArenaStageMode) => void;
  activeAsset: AssetSymbol;
  focusAsset?: AssetSymbol | null;
  onClearFocusAsset?: () => void;
  highlightedGenomeId?: string | null;
  selectedGenomeId?: string | null;
  myUserAgentId?: string | null;
  canVerifyOwner?: boolean;
  isVerifyingOwner?: boolean;
  onVerifyOwner?: () => void;
  onHighlightGenome?: (genomeId: string | null) => void;
  onSelectAsset: (asset: AssetSymbol) => void;
  onInspectStrategy: (strategyId: string) => void;
  onShareAgent?: (strategy: PublicScoredStrategy) => void;
  orderbook: OrderbookMicrostructure | null;
  liveMid: AssetMidState | undefined;
  mids?: Record<AssetSymbol, AssetMidState>;
  recentCandles?: Partial<Record<AssetSymbol, RecentCandle[]>>;
  agentBrains?: Record<string, AgentBrainSnapshot>;
  liveAnchors?: Record<string, LiveAnchor>;
  pinnedOverlayBotId?: string | null;
  onSelectOverlayBotId?: (botId: string | null) => void;
  marketSnapshots: readonly MarketSnapshotSummary[];
  replayBarIdx?: number | null;
  onReplayBarIdxChange?: (barIdx: number | null) => void;
  soundEnabled?: boolean;
  onToggleSound?: () => void;
  epochEndMs?: number | null;
  nowMs?: number;
  isLoading: boolean;
}

interface PlottedSeries {
  id: string;
  label: string;
  shortLabel: string;
  duplicateTag: string | null;
  baseName: string;
  asset: AssetSymbol;
  color: string;
  crestIndex: number;
  strokeWidth: number;
  pctPoints: number[];
  livePct: number;
  liveDollarPnl: number;
  liveDollarValue: number;
  livePosition: -1 | 0 | 1;
}

function shortGenomeTag(id: string): string {
  const seg = id.split('-').filter(Boolean).pop() ?? id;
  const clean = seg.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return (clean.slice(-4) || id.slice(-4).toUpperCase()).trim();
}

const CHART_W = 860;
const CHART_H = 312;
const PAD_L = 62;
const PAD_R = 192;
const PAD_T = 22;
const PAD_B = 34;
const PLOT_W = CHART_W - PAD_L - PAD_R;
const PLOT_H = CHART_H - PAD_T - PAD_B;
const PILL_W = 166;
const PILL_H = 24;
const PILL_MIN_GAP = 32;
const MAX_PLOTTED_AGENTS = 4;

/**
 * Deterministic vertical anti-collision solver for right-edge callout pills.
 * Guarantees minGap separation while staying strictly inside [minY, maxY].
 */
export function resolveCalloutYPositions(
  targets: ReadonlyArray<{ id: string; targetY: number }>,
  minY: number,
  maxY: number,
  minGap = PILL_MIN_GAP,
): Record<string, number> {
  if (targets.length === 0) return {};

  const safeMinY = Number.isFinite(minY) ? minY : 0;
  const safeMaxY = Number.isFinite(maxY) && maxY >= safeMinY ? maxY : safeMinY;
  const safeGap = Number.isFinite(minGap) && minGap >= 0 ? minGap : PILL_MIN_GAP;
  const fallbackY = (safeMinY + safeMaxY) / 2;

  const sorted = [...targets]
    .map((item, idx) => {
      const rawY = Number.isFinite(item.targetY) ? item.targetY : fallbackY;
      return {
        id: item.id,
        order: idx,
        y: Math.max(safeMinY, Math.min(safeMaxY, rawY)),
      };
    })
    .sort((a, b) => a.y - b.y || a.order - b.order);

  // Forward push pass
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]!;
    const curr = sorted[i]!;
    if (curr.y - prev.y < safeGap) {
      curr.y = prev.y + safeGap;
    }
  }

  // Clamp bottom and backward pull pass
  const last = sorted[sorted.length - 1]!;
  if (last.y > safeMaxY) {
    last.y = safeMaxY;
    for (let i = sorted.length - 2; i >= 0; i -= 1) {
      const next = sorted[i + 1]!;
      const curr = sorted[i]!;
      if (next.y - curr.y < safeGap) {
        curr.y = next.y - safeGap;
      }
    }
  }

  // Final guard if top overflowed
  if (sorted[0]!.y < safeMinY) {
    sorted[0]!.y = safeMinY;
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = sorted[i - 1]!;
      const curr = sorted[i]!;
      if (curr.y - prev.y < safeGap) {
        curr.y = Math.min(safeMaxY, prev.y + safeGap);
      }
    }
  }

  const out: Record<string, number> = {};
  for (const item of sorted) {
    out[item.id] = Math.max(safeMinY, Math.min(safeMaxY, item.y));
  }
  return out;
}

function buildPolylinePath(
  values: readonly number[],
  minY: number,
  maxY: number,
  totalLen: number,
): string {
  if (values.length === 0) return '';
  const spanY = Math.max(0.2, maxY - minY);
  const denomX = Math.max(1, totalLen - 1);

  const coords: string[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const x = PAD_L + (i / denomX) * PLOT_W;
    const val = values[i] ?? 0;
    const y = PAD_T + ((maxY - val) / spanY) * PLOT_H;
    coords.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return coords.join(' ');
}

function buildAreaPath(
  values: readonly number[],
  minY: number,
  maxY: number,
  totalLen: number,
): string {
  if (values.length < 2) return '';
  const line = buildPolylinePath(values, minY, maxY, totalLen);
  const denomX = Math.max(1, totalLen - 1);
  const lastX = PAD_L + ((values.length - 1) / denomX) * PLOT_W;
  const bottomY = PAD_T + PLOT_H;
  return `${line} L${lastX.toFixed(2)},${bottomY.toFixed(2)} L${PAD_L.toFixed(2)},${bottomY.toFixed(2)} Z`;
}

function pctToUsdDelta(pct: number): number {
  return (pct / 100) * BASE_NOTIONAL_USD;
}

function formatAxisLabel(pct: number, unitMode: ArenaUnitMode): string {
  if (unitMode === 'usd') {
    const usdVal = BASE_NOTIONAL_USD * (1 + pct / 100);
    return formatUsdValue(usdVal, 0);
  }
  return pct > 0 ? `+${pct.toFixed(2)}%` : `${pct.toFixed(2)}%`;
}

function formatPillValue(pct: number, unitMode: ArenaUnitMode): string {
  if (unitMode === 'usd') {
    const delta = pctToUsdDelta(pct);
    return formatSignedUsd(delta, Math.abs(delta) >= 100 ? 0 : 2);
  }
  return formatSignedPct(pct, 2);
}

export function EquityCurveChart({
  strategies,
  metricsById,
  liveRankedIds,
  benchmarkLive,
  unitMode,
  onChangeUnitMode,
  stageMode: controlledStageMode,
  onChangeStageMode,
  activeAsset,
  focusAsset = null,
  onClearFocusAsset,
  highlightedGenomeId = null,
  selectedGenomeId = null,
  myUserAgentId = null,
  canVerifyOwner = false,
  isVerifyingOwner = false,
  onVerifyOwner,
  onHighlightGenome,
  onSelectAsset,
  onInspectStrategy,
  onShareAgent,
  orderbook,
  liveMid,
  mids,
  recentCandles,
  agentBrains,
  liveAnchors,
  pinnedOverlayBotId = null,
  onSelectOverlayBotId,
  marketSnapshots,
  replayBarIdx: controlledReplayBarIdx,
  onReplayBarIdxChange,
  soundEnabled: controlledSoundEnabled,
  onToggleSound,
  epochEndMs,
  nowMs,
  isLoading,
}: EquityCurveChartProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [showOrderbook, setShowOrderbook] = useState<boolean>(false);
  const [localStageMode, setLocalStageMode] = useState<ArenaStageMode>('track');
  const [localReplayBarIdx, setLocalReplayBarIdx] = useState<number | null>(null);
  const [localSoundEnabled, setLocalSoundEnabled] = useState<boolean>(false);
  const [isReplaying, setIsReplaying] = useState<boolean>(false);
  const prefersReducedMotion = useReducedMotion();

  const stageMode = controlledStageMode ?? localStageMode;
  const setStageMode = onChangeStageMode ?? setLocalStageMode;
  const replayBarIdx =
    controlledReplayBarIdx !== undefined ? controlledReplayBarIdx : localReplayBarIdx;
  const setReplayBarIdx = onReplayBarIdxChange ?? setLocalReplayBarIdx;
  const soundEnabled = controlledSoundEnabled ?? localSoundEnabled;
  const toggleSound = useCallback(() => {
    if (onToggleSound) {
      onToggleSound();
      return;
    }
    setLocalSoundEnabled((prev) => {
      const next = !prev;
      if (next) playArenaSound('tick', true);
      return next;
    });
  }, [onToggleSound]);

  const hypeSnapshot = useMemo(
    () => marketSnapshots.find((s) => s.asset === 'HYPE') ?? null,
    [marketSnapshots],
  );

  const chartModel = useMemo(() => {
    const withCurve = strategies.filter((s) => s.simulation.equityCurve.length >= 2);
    if (withCurve.length === 0) {
      return null;
    }

    const byId = new Map<string, PublicScoredStrategy>();
    for (const s of withCurve) {
      byId.set(s.genome.id, s);
    }

    // Hard cap: Top 3 behaviorally distinct public leaders + optional 4th (highlighted / selected / user's agent)
    const plotted: PublicScoredStrategy[] = selectDistinctPublicLeaders({
      strategies: withCurve,
      liveRankedIds,
      metricsById,
      limit: 3,
    });
    if (plotted.length === 0) {
      for (const id of liveRankedIds) {
        const match = byId.get(id);
        if (match) plotted.push(match);
        if (plotted.length >= 3) break;
      }
      if (plotted.length === 0) {
        plotted.push(...withCurve.slice(0, 3));
      }
    }

    const extraCandidateIds = [myUserAgentId, highlightedGenomeId, selectedGenomeId];
    for (const extraId of extraCandidateIds) {
      if (plotted.length >= MAX_PLOTTED_AGENTS) break;
      if (!extraId) continue;
      if (plotted.some((p) => p.genome.id === extraId)) continue;
      const match = byId.get(extraId);
      if (match) {
        plotted.push(match);
      }
    }

    const nameCounts = new Map<string, number>();
    for (const strat of plotted) {
      nameCounts.set(strat.genome.name, (nameCounts.get(strat.genome.name) ?? 0) + 1);
    }

    const reference = plotted[0]!;
    const baseLen = reference.simulation.equityCurve.length;
    const totalLen = baseLen + 1; // closed bars + live ticking tip
    const timestamps = reference.simulation.timestamps;

    const agentSeries: PlottedSeries[] = plotted.map((strat, idx) => {
      const live = metricsById[strat.genome.id];
      const closedPct = strat.simulation.equityCurve
        .slice(0, baseLen)
        .map((v) => (v - 1) * 100);
      const livePct = live ? live.liveReturnPct : (closedPct[closedPct.length - 1] ?? 0);
      const pctPoints = [...closedPct, livePct];
      const duplicateTag =
        (nameCounts.get(strat.genome.name) ?? 0) > 1 ? shortGenomeTag(strat.genome.id) : null;
      const displayLabel = duplicateTag
        ? `${strat.genome.name} · ${duplicateTag}`
        : strat.genome.name;

      return {
        id: strat.genome.id,
        label: displayLabel,
        shortLabel: getAgentShortName(displayLabel, 9),
        duplicateTag,
        baseName: strat.genome.name,
        asset: strat.genome.asset,
        color: getAgentAccentColor(strat.genome.id, idx),
        crestIndex: getAgentColorIndex(strat.genome.id, idx),
        strokeWidth: idx === 0 ? 2.25 : 1.75,
        pctPoints,
        livePct,
        liveDollarPnl: live ? live.liveDollarPnl : pctToUsdDelta(livePct),
        liveDollarValue: live ? live.liveDollarValue : BASE_NOTIONAL_USD * (1 + livePct / 100),
        livePosition: live ? live.livePosition : 0,
      };
    });

    const hypeClosedEnd = hypeSnapshot?.change30mPct ?? hypeSnapshot?.change4hPct ?? 0;
    const hypeLiveEnd = benchmarkLive ? benchmarkLive.returnPct : hypeClosedEnd;
    const benchmarkPoints: number[] = Array.from({ length: baseLen }, (_, idx) =>
      baseLen > 1 ? (idx / (baseLen - 1)) * hypeClosedEnd : 0,
    );
    benchmarkPoints.push(hypeLiveEnd);

    let minVal = Math.min(0, hypeClosedEnd, hypeLiveEnd);
    let maxVal = Math.max(0, hypeClosedEnd, hypeLiveEnd);
    for (const s of agentSeries) {
      for (const p of s.pctPoints) {
        if (p < minVal) minVal = p;
        if (p > maxVal) maxVal = p;
      }
    }

    const rawSpan = Math.max(0.4, maxVal - minVal);
    const pad = rawSpan * 0.16;
    const minY = minVal - pad;
    const maxY = maxVal + pad;
    const spanY = Math.max(0.2, maxY - minY);

    const getYSync = (val: number) => PAD_T + ((maxY - val) / spanY) * PLOT_H;
    const pillTargets = agentSeries.map((s) => ({
      id: s.id,
      targetY: getYSync(s.livePct),
    }));
    const calloutYById = resolveCalloutYPositions(
      pillTargets,
      PAD_T + PILL_H / 2,
      PAD_T + PLOT_H - PILL_H / 2,
      PILL_MIN_GAP,
    );

    return {
      baseLen,
      totalLen,
      timestamps,
      agentSeries,
      benchmarkPoints,
      hypeLiveEnd,
      minY,
      maxY,
      calloutYById,
    };
  }, [
    benchmarkLive,
    highlightedGenomeId,
    hypeSnapshot,
    liveRankedIds,
    metricsById,
    myUserAgentId,
    selectedGenomeId,
    strategies,
  ]);

  const closedCandleCount = recentCandles?.[activeAsset]?.length ?? 0;
  const maxReplayBars =
    stageMode === 'candles' ? closedCandleCount : (chartModel?.baseLen ?? 0);

  const effectiveReplayIdx =
    replayBarIdx !== null && maxReplayBars >= 2
      ? Math.max(0, Math.min(maxReplayBars - 1, replayBarIdx))
      : null;
  const isReplayActive = effectiveReplayIdx !== null;
  const displayReplayMinute =
    effectiveReplayIdx !== null ? effectiveReplayIdx + 1 : Math.max(1, maxReplayBars);

  // Stop active playback whenever caller resets to Live (epoch rollover) or replay bars drop below 2
  useEffect(() => {
    if (replayBarIdx === null || maxReplayBars < 2) {
      setIsReplaying(false);
    }
  }, [maxReplayBars, replayBarIdx]);

  // Ref to read latest replayBarIdx & soundEnabled inside playback interval without restarting it
  const replayIdxRef = useRef<number | null>(effectiveReplayIdx);
  replayIdxRef.current = effectiveReplayIdx;
  const soundEnabledRef = useRef<boolean>(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  useEffect(() => {
    if (!isReplaying || maxReplayBars < 2) return;
    const stepMs = prefersReducedMotion ? 380 : 240;
    const timer = setInterval(() => {
      const curr = replayIdxRef.current ?? 0;
      const next = curr + 1;
      if (next >= maxReplayBars - 1) {
        setReplayBarIdx(maxReplayBars - 1);
        setIsReplaying(false);
        playArenaSound('replayEnd', soundEnabledRef.current);
      } else {
        setReplayBarIdx(next);
        if (next === 9 || next === 19) {
          playArenaSound('tick', soundEnabledRef.current);
        }
      }
    }, stepMs);
    return () => clearInterval(timer);
  }, [isReplaying, maxReplayBars, prefersReducedMotion, setReplayBarIdx]);

  const handleToggleReplayPlay = useCallback(() => {
    if (maxReplayBars < 2) return;
    if (isReplaying) {
      setIsReplaying(false);
      return;
    }
    const startIdx =
      effectiveReplayIdx === null || effectiveReplayIdx >= maxReplayBars - 1
        ? 0
        : effectiveReplayIdx;
    setReplayBarIdx(startIdx);
    setHoverIdx(null);
    setIsReplaying(true);
    playArenaSound('replayStart', soundEnabled);
  }, [effectiveReplayIdx, isReplaying, maxReplayBars, setReplayBarIdx, soundEnabled]);

  const handleResetLive = useCallback(() => {
    setIsReplaying(false);
    setReplayBarIdx(null);
    setHoverIdx(null);
  }, [setReplayBarIdx]);

  const duelContenders = useMemo(() => {
    if (effectiveReplayIdx !== null) {
      const publicWithCurve = strategies.filter(
        (s) => s.genome.origin !== 'user' && s.simulation.equityCurve.length > 0,
      );
      if (publicWithCurve.length < 2) return null;

      const rankedAtBar = publicWithCurve
        .map((s) => {
          const curve = s.simulation.equityCurve;
          const idx = Math.min(effectiveReplayIdx, curve.length - 1);
          const eq = curve[idx] ?? 1;
          const retPct = (eq - 1) * 100;
          return { strategy: s, retPct, usdPnl: pctToUsdDelta(retPct) };
        })
        .sort((a, b) => b.retPct - a.retPct);

      const firstEntry = rankedAtBar[0]!;
      const secondEntry = rankedAtBar[1]!;
      const spreadUsd = firstEntry.usdPnl - secondEntry.usdPnl;
      const spreadPct = firstEntry.retPct - secondEntry.retPct;
      const isNeckAndNeck = Math.abs(spreadUsd) < 0.5 && Math.abs(spreadPct) < 0.01;
      const leadBias = Math.tanh(spreadPct / 0.8) * 38;
      const leaderSharePct = Math.max(12, Math.min(88, 50 + leadBias));

      return {
        first: firstEntry.strategy,
        second: secondEntry.strategy,
        ret1: firstEntry.retPct,
        ret2: secondEntry.retPct,
        usd1: firstEntry.usdPnl,
        usd2: secondEntry.usdPnl,
        spreadUsd,
        spreadPct,
        isNeckAndNeck,
        leaderSharePct,
      };
    }

    const topTwo = selectDistinctPublicLeaders({
      strategies,
      liveRankedIds,
      metricsById,
      limit: 2,
    });
    if (topTwo.length < 2) return null;
    const first = topTwo[0]!;
    const second = topTwo[1]!;
    const m1 = metricsById[first.genome.id];
    const m2 = metricsById[second.genome.id];
    const ret1 = m1 ? m1.liveReturnPct : first.simulation.netReturnPct;
    const ret2 = m2 ? m2.liveReturnPct : second.simulation.netReturnPct;
    const usd1 = m1 ? m1.liveDollarPnl : pctToUsdDelta(ret1);
    const usd2 = m2 ? m2.liveDollarPnl : pctToUsdDelta(ret2);
    const spreadUsd = usd1 - usd2;
    const spreadPct = ret1 - ret2;
    const absSpreadPct = Math.abs(spreadPct);
    const isNeckAndNeck = Math.abs(spreadUsd) < 0.5 && absSpreadPct < 0.01;
    // Tug-of-war share: 50% when tied, smoothly moves up to 88% as lead widens
    const leadBias = Math.tanh(spreadPct / 0.8) * 38;
    const leaderSharePct = Math.max(12, Math.min(88, 50 + leadBias));

    return {
      first,
      second,
      ret1,
      ret2,
      usd1,
      usd2,
      spreadUsd,
      spreadPct,
      isNeckAndNeck,
      leaderSharePct,
    };
  }, [effectiveReplayIdx, liveRankedIds, metricsById, strategies]);

  const activeCalloutYById = useMemo(() => {
    if (!chartModel) return {};
    if (effectiveReplayIdx === null) return chartModel.calloutYById;
    const spanY = Math.max(0.2, chartModel.maxY - chartModel.minY);
    const getYSync = (val: number) => PAD_T + ((chartModel.maxY - val) / spanY) * PLOT_H;
    const targets = chartModel.agentSeries.map((s) => {
      const pt = s.pctPoints[Math.min(effectiveReplayIdx, s.pctPoints.length - 1)] ?? s.livePct;
      return { id: s.id, targetY: getYSync(pt) };
    });
    return resolveCalloutYPositions(
      targets,
      PAD_T + PILL_H / 2,
      PAD_T + PLOT_H - PILL_H / 2,
      PILL_MIN_GAP,
    );
  }, [chartModel, effectiveReplayIdx]);

  const handlePointerMove = useCallback(
    (clientX: number) => {
      if (!svgRef.current || !chartModel) return;
      const rect = svgRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const svgX = ((clientX - rect.left) / rect.width) * CHART_W;
      const ratio = (svgX - PAD_L) / PLOT_W;
      if (ratio < -0.02 || ratio > 1.03) {
        setHoverIdx(null);
        return;
      }
      const clamped = Math.max(0, Math.min(1, ratio));
      const idx = Math.round(clamped * (chartModel.totalLen - 1));
      const maxAllowed =
        effectiveReplayIdx !== null ? effectiveReplayIdx : chartModel.totalLen - 1;
      setHoverIdx(Math.min(idx, maxAllowed));
    },
    [chartModel, effectiveReplayIdx],
  );

  const yTicks = useMemo(() => {
    if (!chartModel) return [];
    const { minY, maxY } = chartModel;
    return [0, 0.25, 0.5, 0.75, 1].map((t) => maxY - t * (maxY - minY));
  }, [chartModel]);

  const getY = (val: number): number => {
    if (!chartModel) return PAD_T;
    const span = Math.max(0.2, chartModel.maxY - chartModel.minY);
    return PAD_T + ((chartModel.maxY - val) / span) * PLOT_H;
  };

  const getX = (idx: number): number => {
    if (!chartModel) return PAD_L;
    return PAD_L + (idx / Math.max(1, chartModel.totalLen - 1)) * PLOT_W;
  };

  const hasHighlight = Boolean(
    highlightedGenomeId &&
      chartModel?.agentSeries.some((s) => s.id === highlightedGenomeId),
  );

  const leaderSeries = chartModel?.agentSeries[0] ?? null;
  const imbalancePct = orderbook?.imbalancePct ?? 0;
  const imbalanceBarWidth = Math.min(50, Math.abs(imbalancePct) / 2);

  return (
    <motion.section
      variants={PANEL_VARIANTS}
      className="radema-card-amber flex h-full flex-col justify-between overflow-hidden rounded-2xl p-5 sm:p-6"
    >
      <div>
        {/* Head-to-Head #1 vs #2 Duel Bar */}
        {!isLoading && duelContenders && (
          <div className="mb-4 grid grid-cols-1 gap-2 rounded-xl border border-white/[0.08] bg-[#050608]/80 px-3.5 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(144px,200px)_minmax(0,1fr)] sm:items-center sm:gap-3">
            {/* #1 Contender */}
            <div className="flex min-w-0 items-center gap-1.5">
              <button
                type="button"
                onMouseEnter={() => onHighlightGenome?.(duelContenders.first.genome.id)}
                onMouseLeave={() => onHighlightGenome?.(null)}
                onClick={() => onInspectStrategy(duelContenders.first.genome.id)}
                className="flex min-w-0 items-center gap-2 text-left transition-opacity hover:opacity-90"
              >
                <span className="shrink-0 whitespace-nowrap rounded bg-[#F5A623]/20 px-1.5 py-0.5 font-mono text-[10px] leading-none font-bold text-[#FFD166]">
                  #1
                </span>
                <AgentSigil strategyId={duelContenders.first.genome.id} index={0} size={22} />
                <span className="truncate font-display text-xs font-semibold text-[#F5F2EB]">
                  {duelContenders.first.genome.name === duelContenders.second.genome.name
                    ? `${getAgentShortName(duelContenders.first.genome.name, 10)} · ${shortGenomeTag(duelContenders.first.genome.id)}`
                    : getAgentShortName(duelContenders.first.genome.name, 14)}
                </span>
                <span
                  className={`shrink-0 whitespace-nowrap font-mono text-xs font-semibold tabular-nums ${
                    duelContenders.ret1 >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                  }`}
                >
                  {unitMode === 'usd'
                    ? formatSignedUsd(duelContenders.usd1, Math.abs(duelContenders.usd1) >= 100 ? 0 : 2)
                    : formatSignedPct(duelContenders.ret1, 2)}
                </span>
              </button>
              {onShareAgent &&
                duelContenders.first.genome.origin !== 'user' &&
                duelContenders.first.genome.dsl !== REDACTED_USER_DSL && (
                  <button
                    type="button"
                    onClick={() => onShareAgent(duelContenders.first)}
                    aria-label={`Share #1 leader ${duelContenders.first.genome.name}`}
                    title="Share #1 leader flex card"
                    className="inline-flex shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.03] p-1 text-[#8F98AD] transition-colors hover:border-[#F5A623]/45 hover:bg-[#F5A623]/12 hover:text-[#FFD166]"
                  >
                    <Share2 className="h-3 w-3" />
                  </button>
                )}
            </div>

            {/* Center Tug-of-War Bar + Spread Pill */}
            <div className="flex w-full flex-col items-start gap-1 sm:items-center">
              <span
                title={
                  !isReplayActive && !duelContenders.isNeckAndNeck && duelContenders.spreadUsd < 0
                    ? 'Ranked by steady risk-adjusted return, not lucky swings'
                    : undefined
                }
                className={`whitespace-nowrap rounded-full border border-[#F5A623]/35 bg-[#F5A623]/12 px-2 py-0.5 font-mono text-[9.5px] leading-none font-semibold tracking-wider text-[#FFD166] tabular-nums ${
                  !isReplayActive && !duelContenders.isNeckAndNeck && duelContenders.spreadUsd < 0
                    ? 'cursor-help'
                    : ''
                }`}
              >
                {isReplayActive
                  ? duelContenders.isNeckAndNeck
                    ? `M${String(displayReplayMinute).padStart(2, '0')} · NECK & NECK`
                    : unitMode === 'usd'
                      ? `M${String(displayReplayMinute).padStart(2, '0')} · ${formatSignedUsd(duelContenders.spreadUsd, 2)} LEAD`
                      : `M${String(displayReplayMinute).padStart(2, '0')} · ${formatSignedPct(duelContenders.spreadPct, 2)} LEAD`
                  : duelContenders.isNeckAndNeck
                    ? 'NECK & NECK'
                    : duelContenders.spreadUsd < 0
                      ? '#1 ON QUALITY'
                      : unitMode === 'usd'
                        ? `${formatSignedUsd(duelContenders.spreadUsd, 2)} LEAD`
                        : `${formatSignedPct(duelContenders.spreadPct, 2)} LEAD`}
              </span>
              <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  className={`h-full rounded-full bg-gradient-to-r from-[#F5A623] via-[#FFD166] to-[#2EE59D] ${
                    prefersReducedMotion ? '' : 'transition-all duration-300'
                  }`}
                  style={{ width: `${duelContenders.leaderSharePct}%` }}
                />
                <div className="absolute top-0 bottom-0 left-1/2 w-px bg-white/30" />
              </div>
            </div>

            {/* #2 Contender */}
            <button
              type="button"
              onMouseEnter={() => onHighlightGenome?.(duelContenders.second.genome.id)}
              onMouseLeave={() => onHighlightGenome?.(null)}
              onClick={() => onInspectStrategy(duelContenders.second.genome.id)}
              className="flex min-w-0 items-center justify-start gap-2 text-left transition-opacity hover:opacity-90 sm:flex-row-reverse sm:text-right"
            >
              <span className="shrink-0 whitespace-nowrap rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10px] leading-none font-bold text-[#9FA8BE]">
                #2
              </span>
              <AgentSigil strategyId={duelContenders.second.genome.id} index={1} size={22} />
              <span className="truncate font-display text-xs font-semibold text-[#C5CCD9]">
                {duelContenders.first.genome.name === duelContenders.second.genome.name
                  ? `${getAgentShortName(duelContenders.second.genome.name, 10)} · ${shortGenomeTag(duelContenders.second.genome.id)}`
                  : getAgentShortName(duelContenders.second.genome.name, 14)}
              </span>
              <span
                className={`shrink-0 whitespace-nowrap font-mono text-xs font-semibold tabular-nums ${
                  duelContenders.ret2 >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                }`}
              >
                {unitMode === 'usd'
                  ? formatSignedUsd(duelContenders.usd2, Math.abs(duelContenders.usd2) >= 100 ? 0 : 2)
                  : formatSignedPct(duelContenders.ret2, 2)}
              </span>
            </button>
          </div>
        )}

        {/* Header */}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <Layers className="h-4 w-4 shrink-0 text-[#F5A623]" />
              <h2 className="truncate font-display text-base font-semibold tracking-tight text-[#F5F2EB]">
                {stageMode === 'track'
                  ? 'Live Kinetic Race Track'
                  : stageMode === 'equity'
                    ? 'Live Arena Performance'
                    : 'Live Execution Candles'}
              </h2>
              <span
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px] leading-none font-medium ${
                  isReplayActive
                    ? 'border-[#F5A623]/40 bg-[#F5A623]/14 text-[#FFD166]'
                    : 'border-[#10B981]/30 bg-[#10B981]/10 text-[#2EE59D]'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isReplayActive ? 'bg-[#F5A623]' : 'bg-[#2EE59D]'
                  }`}
                />
                {isReplayActive
                  ? `REPLAY M${String(displayReplayMinute).padStart(2, '0')}/${maxReplayBars}`
                  : stageMode === 'track'
                    ? 'LIVE TRACK'
                    : stageMode === 'equity'
                      ? 'LIVE'
                      : '1M HYPERCORE'}
              </span>
              {focusAsset && stageMode !== 'candles' && (
                <button
                  type="button"
                  onClick={onClearFocusAsset}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#F5A623]/35 bg-[#F5A623]/12 px-2.5 py-0.5 font-mono text-[10px] leading-none font-medium text-[#FFD166] transition-colors hover:bg-[#F5A623]/22"
                >
                  {focusAsset} Focus
                  <X className="h-2.5 w-2.5" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* 3-Mode Stage Switcher (Race Track | Equity Race | Live Candles) */}
              <div
                role="tablist"
                aria-label="Broadcast stage mode"
                className="inline-flex shrink-0 items-center rounded-lg border border-white/[0.08] bg-[#050608]/85 p-0.5 font-display text-[11px]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={stageMode === 'track'}
                  onClick={() => setStageMode('track')}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-semibold transition-colors ${
                    stageMode === 'track'
                      ? 'bg-[#F5A623]/20 text-[#FFD166] shadow-[inset_0_1px_0_rgba(255,209,102,0.25)]'
                      : 'text-[#8F98AD] hover:text-[#F5F2EB]'
                  }`}
                >
                  <Flag className="h-3.5 w-3.5 shrink-0" />
                  Race Track
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={stageMode === 'equity'}
                  onClick={() => setStageMode('equity')}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-semibold transition-colors ${
                    stageMode === 'equity'
                      ? 'bg-[#F5A623]/20 text-[#FFD166] shadow-[inset_0_1px_0_rgba(255,209,102,0.25)]'
                      : 'text-[#8F98AD] hover:text-[#F5F2EB]'
                  }`}
                >
                  <LineChart className="h-3.5 w-3.5 shrink-0" />
                  Equity Race
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={stageMode === 'candles'}
                  onClick={() => setStageMode('candles')}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-semibold transition-colors ${
                    stageMode === 'candles'
                      ? 'bg-[#F5A623]/20 text-[#FFD166] shadow-[inset_0_1px_0_rgba(255,209,102,0.25)]'
                      : 'text-[#8F98AD] hover:text-[#F5F2EB]'
                  }`}
                >
                  <CandlestickChart className="h-3.5 w-3.5 shrink-0" />
                  Live Candles
                </button>
              </div>

              {/* $10K | % Segmented Unit Toggle */}
              {stageMode !== 'candles' && (
                <div
                  role="group"
                  aria-label="Chart unit mode"
                  className="inline-flex shrink-0 items-center rounded-lg border border-white/[0.08] bg-[#050608]/85 p-0.5 font-mono text-[11px]"
                >
                  <button
                    type="button"
                    onClick={() => onChangeUnitMode('usd')}
                    className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 font-semibold transition-colors ${
                      unitMode === 'usd'
                        ? 'bg-[#F5A623]/20 text-[#FFD166] shadow-[inset_0_1px_0_rgba(255,209,102,0.25)]'
                        : 'text-[#8F98AD] hover:text-[#F5F2EB]'
                    }`}
                  >
                    $10K
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeUnitMode('pct')}
                    className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 font-semibold transition-colors ${
                      unitMode === 'pct'
                        ? 'bg-[#F5A623]/20 text-[#FFD166] shadow-[inset_0_1px_0_rgba(255,209,102,0.25)]'
                        : 'text-[#8F98AD] hover:text-[#F5F2EB]'
                    }`}
                  >
                    %
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={() => setShowOrderbook((prev) => !prev)}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 font-mono text-[11px] text-[#9FA8BE] transition-colors hover:border-[#F5A623]/35 hover:text-[#F5F2EB]"
              >
                <span>Live Orderbook</span>
                {showOrderbook ? (
                  <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8F98AD]" />
                )}
              </button>
            </div>
          </div>

          <p className="text-xs leading-relaxed text-[#8F98AD]">
            {stageMode === 'track'
              ? 'Watch the Top 5 live AI bots race in real time on Hyperliquid mid prices — further right means higher profit toward the 30m Finish Line.'
              : stageMode === 'equity'
                ? 'Top 3 live agents + HYPE HOLD benchmark ticking on real Hyperliquid mid prices ($10K paper simulation · $0 risk).'
                : 'Streaming live Hyperliquid 1m candles + live forming wick overlaid with verified protocol bot fills.'}
          </p>
        </div>

        {/* Interactive 30m Race Replay Scrubber + Optional Broadcast Sound FX */}
        {!isLoading && maxReplayBars >= 2 && (
          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-[#050608]/80 px-3 py-2 sm:flex-nowrap sm:gap-3">
            <button
              type="button"
              onClick={handleToggleReplayPlay}
              className={`order-1 inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 font-display text-[11px] font-semibold transition-colors ${
                isReplaying
                  ? 'border-[#F5A623]/60 bg-[#F5A623]/20 text-[#FFD166]'
                  : 'border-white/[0.1] bg-white/[0.04] text-[#F5F2EB] hover:border-[#F5A623]/45 hover:bg-[#F5A623]/12 hover:text-[#FFD166]'
              }`}
            >
              {isReplaying ? (
                <>
                  <Pause className="h-3 w-3 shrink-0" />
                  Pause
                </>
              ) : (
                <>
                  <Play className="h-3 w-3 shrink-0 fill-current" />
                  Watch Replay
                </>
              )}
            </button>

            <div className="order-3 flex w-full min-w-[140px] items-center gap-2 sm:order-2 sm:w-auto sm:flex-1">
              <input
                type="range"
                aria-label="Replay 30-minute race timeline"
                min={1}
                max={maxReplayBars}
                value={displayReplayMinute}
                onChange={(e) => {
                  const minute = Number(e.target.value);
                  setIsReplaying(false);
                  setHoverIdx(null);
                  setReplayBarIdx(Math.max(0, Math.min(maxReplayBars - 1, minute - 1)));
                }}
                className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/[0.1] accent-[#F5A623]"
              />
              <span className="shrink-0 whitespace-nowrap font-mono text-[10.5px] font-semibold tabular-nums text-[#C5CCD9]">
                M{String(displayReplayMinute).padStart(2, '0')} / {maxReplayBars}
              </span>
            </div>

            <div className="order-2 flex shrink-0 items-center gap-1.5 sm:order-3">
              <button
                type="button"
                onClick={handleResetLive}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 font-mono text-[10px] leading-none font-semibold transition-colors ${
                  isReplayActive
                    ? 'border-[#F5A623]/55 bg-[#F5A623]/18 text-[#FFD166] hover:bg-[#F5A623]/28'
                    : 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]'
                }`}
              >
                Live
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isReplayActive ? 'bg-[#F5A623]' : 'bg-[#2EE59D]'
                  }`}
                />
              </button>

              <button
                type="button"
                onClick={toggleSound}
                aria-label={soundEnabled ? 'Mute broadcast chimes' : 'Enable broadcast chimes'}
                aria-pressed={soundEnabled}
                title="Broadcast chimes (muted by default)"
                className={`inline-flex shrink-0 items-center justify-center rounded-lg border p-1.5 transition-colors ${
                  soundEnabled
                    ? 'border-[#F5A623]/50 bg-[#F5A623]/16 text-[#FFD166]'
                    : 'border-white/[0.08] bg-white/[0.03] text-[#8F98AD] hover:border-white/[0.18] hover:text-[#F5F2EB]'
                }`}
              >
                {soundEnabled ? (
                  <Volume2 className="h-3.5 w-3.5" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>
        )}

        {/* Stage Content: Kinetic Race Track OR Live Candles OR Interactive SVG Equity Plot */}
        {stageMode === 'track' ? (
          <ArenaRaceTrack
            strategies={strategies}
            metricsById={metricsById}
            liveRankedIds={liveRankedIds}
            liveAnchors={liveAnchors}
            benchmarkLive={benchmarkLive}
            unitMode={unitMode}
            focusAsset={focusAsset}
            highlightedGenomeId={highlightedGenomeId}
            selectedGenomeId={selectedGenomeId}
            myUserAgentId={myUserAgentId}
            canVerifyOwner={canVerifyOwner}
            isVerifyingOwner={isVerifyingOwner}
            onVerifyOwner={onVerifyOwner}
            onHighlightGenome={onHighlightGenome}
            onInspectStrategy={onInspectStrategy}
            replayBarIdx={effectiveReplayIdx}
            maxReplayBars={Math.max(1, maxReplayBars)}
            epochEndMs={epochEndMs}
            nowMs={nowMs}
            isLoading={isLoading}
          />
        ) : stageMode === 'candles' && mids ? (
          <LiveCandleExecutionChart
            activeAsset={activeAsset}
            onSelectAsset={onSelectAsset}
            recentCandles={recentCandles ?? {}}
            agentBrains={agentBrains ?? {}}
            liveAnchors={liveAnchors ?? {}}
            strategies={strategies}
            metricsById={metricsById}
            liveRankedIds={liveRankedIds}
            mids={mids}
            pinnedOverlayBotId={pinnedOverlayBotId}
            onSelectOverlayBotId={(botId) => onSelectOverlayBotId?.(botId)}
            highlightedGenomeId={highlightedGenomeId}
            onInspectStrategy={onInspectStrategy}
            replayBarIdx={effectiveReplayIdx}
            isLoading={isLoading}
          />
        ) : (
        <div className="relative mt-5">
          {isLoading ? (
            <div className="radema-shimmer h-[304px] w-full rounded-xl border border-white/[0.05]" />
          ) : !chartModel ? (
            <div className="flex h-[304px] flex-col items-center justify-center rounded-xl border border-white/[0.06] bg-[#050608]/60 text-center">
              <Activity className="h-5 w-5 text-[#F5A623]/70" />
              <p className="mt-2 font-display text-sm text-[#F5F2EB]">Awaiting Live Hyperliquid Bars</p>
              <p className="mt-1 max-w-sm text-xs text-[#8F98AD]">
                Live performance curves populate automatically as soon as the current 30-minute window syncs.
              </p>
            </div>
          ) : (
            <div className="relative select-none">
              <svg
                ref={svgRef}
                viewBox={`0 0 ${CHART_W} ${CHART_H}`}
                className="aspect-[860/312] min-h-[210px] w-full overflow-visible sm:aspect-auto sm:h-[312px]"
                onMouseMove={(e) => handlePointerMove(e.clientX)}
                onMouseLeave={() => setHoverIdx(null)}
                onTouchMove={(e) => {
                  const touch = e.touches[0];
                  if (touch) handlePointerMove(touch.clientX);
                }}
                onTouchEnd={() => setHoverIdx(null)}
              >
                <defs>
                  <linearGradient id="radema-leader-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="0%"
                      stopColor={leaderSeries?.color ?? '#F5A623'}
                      stopOpacity={hasHighlight ? '0.05' : '0.16'}
                    />
                    <stop offset="72%" stopColor={leaderSeries?.color ?? '#F5A623'} stopOpacity="0.02" />
                    <stop offset="100%" stopColor={leaderSeries?.color ?? '#F5A623'} stopOpacity="0" />
                  </linearGradient>
                  <filter id="radema-line-glow" x="-15%" y="-30%" width="130%" height="160%">
                    <feGaussianBlur stdDeviation="2.8" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                  {chartModel.agentSeries.map((series, idx) => {
                    const displayPct =
                      effectiveReplayIdx !== null
                        ? (series.pctPoints[Math.min(effectiveReplayIdx, series.pctPoints.length - 1)] ?? series.livePct)
                        : series.livePct;
                    const tipY = getY(displayPct);
                    const pillCenterY = activeCalloutYById[series.id] ?? tipY;
                    const pillX = PAD_L + PLOT_W + 20;
                    const pillY = pillCenterY - PILL_H / 2;
                    const valueStr = formatPillValue(displayPct, unitMode);
                    const reservedValueWidth = Math.ceil(valueStr.length * 6.8) + 14;
                    const labelClipW = Math.max(40, PILL_W - 26 - reservedValueWidth);
                    return (
                      <clipPath key={`clip-${series.id}`} id={`radema-pill-label-clip-${idx}`}>
                        <rect x={pillX + 25} y={pillY} width={labelClipW} height={PILL_H} />
                      </clipPath>
                    );
                  })}
                </defs>

                {/* Horizontal Grid Lines + Y Labels */}
                {yTicks.map((val, idx) => {
                  const y = getY(val);
                  return (
                    <g key={idx}>
                      <line
                        x1={PAD_L}
                        x2={PAD_L + PLOT_W}
                        y1={y}
                        y2={y}
                        stroke="rgba(245, 242, 235, 0.055)"
                        strokeWidth="1"
                      />
                      <text
                        x={PAD_L - 8}
                        y={y}
                        dominantBaseline="central"
                        textAnchor="end"
                        className="fill-[#8F98AD] font-mono text-[10px] tabular-nums"
                      >
                        {formatAxisLabel(val, unitMode)}
                      </text>
                    </g>
                  );
                })}

                {/* Baseline ($10,000 / 0.00%) */}
                {chartModel.minY <= 0 && chartModel.maxY >= 0 && (
                  <line
                    x1={PAD_L}
                    x2={PAD_L + PLOT_W}
                    y1={getY(0)}
                    y2={getY(0)}
                    stroke="rgba(245, 242, 235, 0.18)"
                    strokeWidth="1"
                    strokeDasharray="2 4"
                  />
                )}

                {/* HYPE HOLD Muted Dashed Benchmark */}
                <path
                  d={buildPolylinePath(
                    effectiveReplayIdx !== null
                      ? chartModel.benchmarkPoints.slice(0, effectiveReplayIdx + 1)
                      : chartModel.benchmarkPoints,
                    chartModel.minY,
                    chartModel.maxY,
                    chartModel.totalLen,
                  )}
                  fill="none"
                  stroke="#8F98AD"
                  strokeOpacity={hasHighlight ? 0.18 : 0.44}
                  strokeWidth="1.2"
                  strokeDasharray="4 4"
                />

                {/* Subtle Area Underlay under #1 Leader */}
                {leaderSeries && (
                  <path
                    d={buildAreaPath(
                      effectiveReplayIdx !== null
                        ? leaderSeries.pctPoints.slice(0, effectiveReplayIdx + 1)
                        : leaderSeries.pctPoints,
                      chartModel.minY,
                      chartModel.maxY,
                      chartModel.totalLen,
                    )}
                    fill="url(#radema-leader-fill)"
                  />
                )}

                {/* Replay Vertical Playhead */}
                {effectiveReplayIdx !== null && (
                  <line
                    x1={getX(effectiveReplayIdx)}
                    x2={getX(effectiveReplayIdx)}
                    y1={PAD_T}
                    y2={PAD_T + PLOT_H}
                    stroke="rgba(245, 166, 35, 0.5)"
                    strokeWidth="1.25"
                    strokeDasharray="3 3"
                    pointerEvents="none"
                  />
                )}

                {/* Plotted Agent Curves (Hard Cap 4) */}
                {chartModel.agentSeries.map((series, idx) => {
                  const isHighlighted = hasHighlight && highlightedGenomeId === series.id;
                  const matchesFocus = !focusAsset || series.asset === focusAsset;

                  let strokeOpacity = idx === 0 ? 0.96 : 0.8;
                  let strokeWidth = series.strokeWidth;

                  if (hasHighlight) {
                    if (isHighlighted) {
                      strokeOpacity = 1;
                      strokeWidth = 2.85;
                    } else {
                      strokeOpacity = 0.2;
                      strokeWidth = 1.15;
                    }
                  } else if (focusAsset) {
                    strokeOpacity = matchesFocus ? 0.94 : 0.2;
                    strokeWidth = matchesFocus ? 2.2 : 1.1;
                  }

                  const visiblePoints =
                    effectiveReplayIdx !== null
                      ? series.pctPoints.slice(0, effectiveReplayIdx + 1)
                      : series.pctPoints;
                  const tipIdx =
                    effectiveReplayIdx !== null
                      ? Math.min(effectiveReplayIdx, series.pctPoints.length - 1)
                      : chartModel.totalLen - 1;
                  const displayPct = series.pctPoints[tipIdx] ?? series.livePct;
                  const tipX = getX(tipIdx);
                  const tipY = getY(displayPct);
                  const shouldPulse =
                    !prefersReducedMotion &&
                    !isReplayActive &&
                    (isHighlighted || (!hasHighlight && idx === 0));

                  const pathD = buildPolylinePath(
                    visiblePoints,
                    chartModel.minY,
                    chartModel.maxY,
                    chartModel.totalLen,
                  );

                  return (
                    <g key={series.id}>
                      {isReplayActive ? (
                        <path
                          d={pathD}
                          fill="none"
                          stroke={series.color}
                          strokeOpacity={strokeOpacity}
                          strokeWidth={strokeWidth}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          filter={isHighlighted || (!hasHighlight && idx === 0) ? 'url(#radema-line-glow)' : undefined}
                        />
                      ) : (
                        <motion.path
                          d={pathD}
                          fill="none"
                          stroke={series.color}
                          strokeOpacity={strokeOpacity}
                          strokeWidth={strokeWidth}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          filter={isHighlighted || (!hasHighlight && idx === 0) ? 'url(#radema-line-glow)' : undefined}
                          initial={prefersReducedMotion ? false : { pathLength: 0.2, opacity: 0.4 }}
                          animate={{ pathLength: 1, opacity: 1 }}
                          transition={{ duration: 0.55, ease: RADEMA_EASE }}
                        />
                      )}

                      {/* Live Breathing Tip Node */}
                      {shouldPulse && (
                        <circle cx={tipX} cy={tipY} r="7" fill={series.color} opacity="0.22">
                          <animate attributeName="r" values="4;10;4" dur="2.1s" repeatCount="indefinite" />
                          <animate attributeName="opacity" values="0.34;0.04;0.34" dur="2.1s" repeatCount="indefinite" />
                        </circle>
                      )}
                      <circle
                        cx={tipX}
                        cy={tipY}
                        r={isHighlighted || idx === 0 ? '3.5' : '2.8'}
                        fill={series.color}
                        fillOpacity={hasHighlight && !isHighlighted ? 0.3 : 1}
                        stroke="#050608"
                        strokeWidth="1.4"
                      />
                    </g>
                  );
                })}

                {/* Pinned Line-Tip Avatar Callout Pills with Anti-Collision */}
                {chartModel.agentSeries.map((series, idx) => {
                  const tipIdx =
                    effectiveReplayIdx !== null
                      ? Math.min(effectiveReplayIdx, series.pctPoints.length - 1)
                      : chartModel.totalLen - 1;
                  const displayPct = series.pctPoints[tipIdx] ?? series.livePct;
                  const tipX = getX(tipIdx);
                  const tipY = getY(displayPct);
                  const pillCenterY = activeCalloutYById[series.id] ?? tipY;
                  const pillX = PAD_L + PLOT_W + 20;
                  const pillY = pillCenterY - PILL_H / 2;
                  const midElbowX = isReplayActive ? PAD_L + PLOT_W + 10 : tipX + 10;
                  const isHighlighted = hasHighlight && highlightedGenomeId === series.id;
                  const dimmed = hasHighlight && !isHighlighted;
                  const valueStr = formatPillValue(displayPct, unitMode);
                  const valueColor = displayPct >= 0 ? '#2EE59D' : '#FF4D6D';
                  const reservedValueWidth = Math.ceil(valueStr.length * 6.8) + 14;
                  const labelClipW = Math.max(40, PILL_W - 26 - reservedValueWidth);
                  const maxNameChars = Math.max(6, Math.min(9, Math.floor(labelClipW / 6.8)));
                  const fittedName = series.duplicateTag
                    ? `${getAgentShortName(series.baseName, Math.max(4, maxNameChars - 5))}·${series.duplicateTag}`
                    : getAgentShortName(series.label, maxNameChars);

                  return (
                    <g
                      key={`pill-${series.id}`}
                      className="cursor-pointer"
                      opacity={dimmed ? 0.34 : 1}
                      onMouseEnter={() => onHighlightGenome?.(series.id)}
                      onMouseLeave={() => onHighlightGenome?.(null)}
                      onClick={() => onInspectStrategy(series.id)}
                    >
                      {/* Crisp Hairline Connector */}
                      <path
                        d={`M${(tipX + 4).toFixed(1)},${tipY.toFixed(1)} L${midElbowX.toFixed(1)},${tipY.toFixed(1)} L${(pillX - 2).toFixed(1)},${pillCenterY.toFixed(1)}`}
                        fill="none"
                        stroke={series.color}
                        strokeOpacity={isHighlighted || idx === 0 ? (isReplayActive ? 0.42 : 0.65) : 0.28}
                        strokeDasharray={isReplayActive ? '2 3' : undefined}
                        strokeWidth="1"
                      />

                      {/* Smoked-Glass Callout Pill */}
                      <rect
                        x={pillX}
                        y={pillY}
                        width={PILL_W}
                        height={PILL_H}
                        rx="7"
                        fill="#0B0D12"
                        fillOpacity="0.94"
                        stroke={series.color}
                        strokeOpacity={isHighlighted ? 0.95 : 0.45}
                        strokeWidth={isHighlighted ? '1.35' : '1'}
                      />

                      {/* Embedded Geometric Agent Sigil */}
                      <g transform={`translate(${pillX + 4}, ${pillY + 3}) scale(0.75)`}>
                        <rect
                          x="1"
                          y="1"
                          width="22"
                          height="22"
                          rx="6"
                          fill="#0D1016"
                          stroke={series.color}
                          strokeWidth="1.5"
                        />
                        <AgentSigilCrest crestIndex={series.crestIndex} color={series.color} />
                      </g>

                      {/* Short Agent Name (clean ellipsis before right-aligned value readout) */}
                      <text
                        x={pillX + 26}
                        y={pillCenterY}
                        dominantBaseline="central"
                        clipPath={`url(#radema-pill-label-clip-${idx})`}
                        className="fill-[#F5F2EB] font-display text-[10px] font-medium"
                      >
                        {fittedName}
                      </text>

                      {/* Live Value Readout */}
                      <text
                        x={pillX + PILL_W - 7}
                        y={pillCenterY}
                        dominantBaseline="central"
                        textAnchor="end"
                        fill={valueColor}
                        className="font-mono text-[10px] font-semibold tabular-nums"
                      >
                        {valueStr}
                      </text>
                    </g>
                  );
                })}

                {/* X-Axis Labels */}
                {Array.from(
                  new Set([0, Math.floor((chartModel.baseLen - 1) / 2), chartModel.totalLen - 1]),
                ).map((idx) => {
                  const isLiveEdge = idx === chartModel.totalLen - 1;
                  const ts = isLiveEdge ? undefined : chartModel.timestamps[idx];
                  return (
                    <text
                      key={idx}
                      x={getX(idx)}
                      y={CHART_H - 12}
                      dominantBaseline="central"
                      textAnchor={idx === 0 ? 'start' : isLiveEdge ? 'end' : 'middle'}
                      className={`font-mono text-[10px] tabular-nums ${
                        isLiveEdge ? 'fill-[#FFD166] font-semibold' : 'fill-[#8F98AD]'
                      }`}
                    >
                      {isLiveEdge ? 'LIVE' : ts ? formatUtcTime(ts) : ''}
                    </text>
                  );
                })}

                {/* Magnetic Hover Crosshair */}
                {hoverIdx !== null && (
                  <g pointerEvents="none">
                    <line
                      x1={getX(hoverIdx)}
                      x2={getX(hoverIdx)}
                      y1={PAD_T}
                      y2={PAD_T + PLOT_H}
                      stroke="rgba(255, 209, 102, 0.35)"
                      strokeWidth="1"
                      strokeDasharray="3 3"
                    />
                    {chartModel.agentSeries.map((s) => (
                      <circle
                        key={s.id}
                        cx={getX(hoverIdx)}
                        cy={getY(s.pctPoints[hoverIdx] ?? 0)}
                        r={highlightedGenomeId === s.id ? '4.5' : '3.2'}
                        fill={s.color}
                        opacity={hasHighlight && highlightedGenomeId !== s.id ? 0.3 : 1}
                        stroke="#050608"
                        strokeWidth="1.2"
                      />
                    ))}
                  </g>
                )}
              </svg>

              {/* Floating Smoked-Glass Hover Tooltip */}
              {hoverIdx !== null && (
                <div
                  className={`radema-glass pointer-events-none absolute top-2 z-20 w-[min(15rem,calc(100%-24px))] rounded-xl border border-[#F5A623]/25 p-3 shadow-2xl ${
                    hoverIdx > chartModel.totalLen * 0.55
                      ? 'left-3'
                      : 'right-3 sm:right-[188px]'
                  }`}
                >
                  <div className="flex items-center justify-between border-b border-white/[0.07] pb-1.5 font-mono text-[10px] text-[#8F98AD]">
                    <span>
                      {hoverIdx === chartModel.totalLen - 1
                        ? 'Live Hyperliquid Tick'
                        : `1m Bar #${hoverIdx + 1}`}
                    </span>
                    <span className="tabular-nums text-[#F5F2EB]">
                      {hoverIdx === chartModel.totalLen - 1
                        ? 'NOW'
                        : chartModel.timestamps[hoverIdx]
                          ? formatUtcTime(chartModel.timestamps[hoverIdx]!)
                          : '—'}
                    </span>
                  </div>
                  <div className="mt-2 space-y-1.5 font-mono text-[11px]">
                    {chartModel.agentSeries.map((s) => {
                      const ptPct = s.pctPoints[hoverIdx] ?? 0;
                      const ptUsd = pctToUsdDelta(ptPct);
                      return (
                        <div key={s.id} className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5 truncate text-[#C5CCD9]">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: s.color }}
                            />
                            <span className="truncate">{s.label}</span>
                          </span>
                          <span
                            className={`tabular-nums shrink-0 font-semibold ${
                              ptPct >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                            }`}
                          >
                            {unitMode === 'usd'
                              ? formatSignedUsd(ptUsd, 2)
                              : formatSignedPct(ptPct, 2)}
                          </span>
                        </div>
                      );
                    })}
                    <div className="flex items-center justify-between border-t border-white/[0.06] pt-1.5 text-[#8F98AD]">
                      <span>HYPE HOLD</span>
                      <span className="tabular-nums">
                        {unitMode === 'usd'
                          ? formatSignedUsd(pctToUsdDelta(chartModel.benchmarkPoints[hoverIdx] ?? 0), 2)
                          : formatSignedPct(chartModel.benchmarkPoints[hoverIdx] ?? 0, 2)}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Compact Interactive Legend */}
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3">
                {chartModel.agentSeries.map((s) => {
                  const active = highlightedGenomeId === s.id;
                  const shownPct =
                    effectiveReplayIdx !== null
                      ? (s.pctPoints[Math.min(effectiveReplayIdx, s.pctPoints.length - 1)] ?? s.livePct)
                      : s.livePct;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onMouseEnter={() => onHighlightGenome?.(s.id)}
                      onMouseLeave={() => onHighlightGenome?.(null)}
                      onClick={() => onInspectStrategy(s.id)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[10px] transition-colors ${
                        active
                          ? 'border-[#F5A623]/55 bg-[#F5A623]/12 text-[#F5F2EB]'
                          : 'border-white/[0.07] bg-white/[0.02] text-[#9FA8BE] hover:border-white/[0.18] hover:text-[#F5F2EB]'
                      }`}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: s.color }}
                      />
                      <span className="max-w-[160px] truncate">{s.label}</span>
                      <span
                        className={`tabular-nums font-semibold ${
                          shownPct >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                        }`}
                      >
                        {formatPillValue(shownPct, unitMode)}
                      </span>
                    </button>
                  );
                })}
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.05] bg-transparent px-2 py-1 font-mono text-[10px] tabular-nums text-[#8F98AD]">
                  <span className="w-3 shrink-0 border-t border-dashed border-[#8F98AD]" />
                  HYPE HOLD (
                  {formatPillValue(
                    effectiveReplayIdx !== null
                      ? (chartModel.benchmarkPoints[effectiveReplayIdx] ?? chartModel.hypeLiveEnd)
                      : chartModel.hypeLiveEnd,
                    unitMode,
                  )}
                  )
                </span>
              </div>
            </div>
          )}
        </div>
        )}
      </div>

      {/* Collapsible Live Hyperliquid Orderbook Strip (Collapsed by Default) */}
      <AnimatePresence initial={false}>
        {showOrderbook && (
          <motion.div
            key="live-orderbook-strip"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.22, ease: RADEMA_EASE }}
            className="overflow-hidden"
          >
            <div className="mt-4 rounded-xl border border-white/[0.06] bg-[#050608]/75 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 max-w-full items-center gap-2">
                  <span className="shrink-0 text-[11px] font-medium text-[#8F98AD]">Orderbook</span>
                  <div className="flex max-w-full items-center gap-1 overflow-x-auto">
                    {ASSETS.map((asset) => (
                      <button
                        key={asset}
                        type="button"
                        onClick={() => onSelectAsset(asset)}
                        className={`shrink-0 whitespace-nowrap rounded px-2 py-0.5 font-mono text-[10px] transition-colors ${
                          activeAsset === asset
                            ? 'bg-[#F5A623]/20 text-[#FFD166]'
                            : 'text-[#8F98AD] hover:bg-white/[0.05] hover:text-[#F5F2EB]'
                        }`}
                      >
                        {asset}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums">
                  <span className="text-[#8F98AD]">
                    Bid{' '}
                    <span className="text-[#2EE59D]">
                      {orderbook ? `$${formatAssetPrice(activeAsset, orderbook.bestBid)}` : '—'}
                    </span>
                  </span>
                  <span className="text-[#8F98AD]">
                    Ask{' '}
                    <span className="text-[#FF4D6D]">
                      {orderbook ? `$${formatAssetPrice(activeAsset, orderbook.bestAsk)}` : '—'}
                    </span>
                  </span>
                  <span className="text-[#8F98AD]">
                    Spread{' '}
                    <span className="text-[#F5F2EB]">
                      {orderbook ? `${orderbook.spreadBps.toFixed(2)} bps` : '—'}
                    </span>
                  </span>
                  <span className="text-[#8F98AD]">
                    Mid{' '}
                    <span className="text-[#FFD166]">
                      {liveMid?.price ? `$${formatAssetPrice(activeAsset, liveMid.price)}` : '—'}
                    </span>
                  </span>
                </div>
              </div>

              <div className="mt-2.5 flex items-center gap-3">
                <span className="min-w-[88px] shrink-0 whitespace-nowrap font-mono text-[10px] text-[#8F98AD]">
                  Book Flow
                </span>
                <div className="relative h-2 flex-1 overflow-hidden rounded-full bg-white/[0.05]">
                  <div className="absolute top-0 bottom-0 left-1/2 w-px bg-white/25" />
                  {imbalancePct >= 0 ? (
                    <div
                      className="absolute top-0 bottom-0 left-1/2 rounded-r-full bg-gradient-to-r from-[#2EE59D]/55 to-[#2EE59D] transition-all duration-300"
                      style={{ width: `${imbalanceBarWidth}%` }}
                    />
                  ) : (
                    <div
                      className="absolute top-0 bottom-0 rounded-l-full bg-gradient-to-l from-[#FF4D6D]/55 to-[#FF4D6D] transition-all duration-300"
                      style={{
                        left: `${50 - imbalanceBarWidth}%`,
                        width: `${imbalanceBarWidth}%`,
                      }}
                    />
                  )}
                </div>
                <span
                  className={`min-w-[88px] shrink-0 whitespace-nowrap text-right font-mono text-[11px] font-medium tabular-nums ${
                    !orderbook
                      ? 'text-[#8F98AD]'
                      : imbalancePct >= 0
                        ? 'text-[#2EE59D]'
                        : 'text-[#FF4D6D]'
                  }`}
                >
                  {orderbook
                    ? `${imbalancePct >= 0 ? '+' : ''}${imbalancePct.toFixed(1)}% ${imbalancePct >= 0 ? 'Buy' : 'Sell'}`
                    : 'Syncing'}
                </span>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.section>
  );
}
