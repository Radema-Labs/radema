'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Activity, CandlestickChart, ChevronDown, ChevronUp, Layers, LineChart, Share2, X } from 'lucide-react';
import { ASSETS, type AssetSymbol } from '@radema/engine';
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
  isLoading: boolean;
}

interface PlottedSeries {
  id: string;
  label: string;
  shortLabel: string;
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

const CHART_W = 860;
const CHART_H = 312;
const PAD_L = 62;
const PAD_R = 182;
const PAD_T = 22;
const PAD_B = 28;
const PLOT_W = CHART_W - PAD_L - PAD_R;
const PLOT_H = CHART_H - PAD_T - PAD_B;
const PILL_W = 156;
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
    return formatSignedUsd(delta, Math.abs(delta) >= 100 ? 0 : 1);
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
  isLoading,
}: EquityCurveChartProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [showOrderbook, setShowOrderbook] = useState<boolean>(false);
  const [localStageMode, setLocalStageMode] = useState<ArenaStageMode>('equity');
  const prefersReducedMotion = useReducedMotion();

  const stageMode = controlledStageMode ?? localStageMode;
  const setStageMode = onChangeStageMode ?? setLocalStageMode;

  const duelContenders = useMemo(() => {
    const byId = new Map(strategies.map((s) => [s.genome.id, s]));
    const topTwo: PublicScoredStrategy[] = [];
    for (const id of liveRankedIds) {
      const s = byId.get(id);
      if (s) topTwo.push(s);
      if (topTwo.length >= 2) break;
    }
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
  }, [liveRankedIds, metricsById, strategies]);

  const hypeSnapshot = useMemo(
    () => marketSnapshots.find((s) => s.asset === 'HYPE') ?? null,
    [marketSnapshots],
  );

  const chartModel = useMemo(() => {
    const byId = new Map<string, PublicScoredStrategy>();
    for (const s of strategies) {
      if (s.simulation.equityCurve.length >= 2) {
        byId.set(s.genome.id, s);
      }
    }

    const orderedStrategies: PublicScoredStrategy[] = [];
    for (const id of liveRankedIds) {
      const match = byId.get(id);
      if (match) orderedStrategies.push(match);
    }
    for (const s of strategies) {
      if (s.simulation.equityCurve.length >= 2 && !orderedStrategies.some((x) => x.genome.id === s.genome.id)) {
        orderedStrategies.push(s);
      }
    }

    if (orderedStrategies.length === 0) {
      return null;
    }

    // Hard cap: Top 3 live agents + optional 4th (highlighted / selected / connected user's agent)
    const plotted = orderedStrategies.slice(0, 3);
    const extraCandidateIds = [highlightedGenomeId, selectedGenomeId, myUserAgentId];
    for (const extraId of extraCandidateIds) {
      if (plotted.length >= MAX_PLOTTED_AGENTS) break;
      if (!extraId) continue;
      if (plotted.some((p) => p.genome.id === extraId)) continue;
      const match = byId.get(extraId);
      if (match) {
        plotted.push(match);
      }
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

      return {
        id: strat.genome.id,
        label: strat.genome.name,
        shortLabel: getAgentShortName(strat.genome.name, 9),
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
      setHoverIdx(idx);
    },
    [chartModel],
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
          <div className="mb-4 flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-[#050608]/80 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            {/* #1 Contender */}
            <div className="flex min-w-0 items-center gap-1.5">
              <button
                type="button"
                onMouseEnter={() => onHighlightGenome?.(duelContenders.first.genome.id)}
                onMouseLeave={() => onHighlightGenome?.(null)}
                onClick={() => onInspectStrategy(duelContenders.first.genome.id)}
                className="flex min-w-0 items-center gap-2 text-left transition-opacity hover:opacity-90"
              >
                <span className="shrink-0 rounded bg-[#F5A623]/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#FFD166]">
                  #1
                </span>
                <AgentSigil strategyId={duelContenders.first.genome.id} index={0} size={22} />
                <span className="truncate font-display text-xs font-semibold text-[#F5F2EB]">
                  {getAgentShortName(duelContenders.first.genome.name, 14)}
                </span>
                <span
                  className={`shrink-0 font-mono text-xs font-semibold tabular-nums ${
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
            <div className="flex flex-1 flex-col items-center gap-1 sm:max-w-[240px]">
              <span className="rounded-full border border-[#F5A623]/35 bg-[#F5A623]/12 px-2 py-0.5 font-mono text-[9.5px] font-semibold tracking-wider text-[#FFD166] tabular-nums">
                {duelContenders.isNeckAndNeck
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
              className="flex min-w-0 items-center justify-end gap-2 text-right transition-opacity hover:opacity-90"
            >
              <span
                className={`shrink-0 font-mono text-xs font-semibold tabular-nums ${
                  duelContenders.ret2 >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                }`}
              >
                {unitMode === 'usd'
                  ? formatSignedUsd(duelContenders.usd2, Math.abs(duelContenders.usd2) >= 100 ? 0 : 2)
                  : formatSignedPct(duelContenders.ret2, 2)}
              </span>
              <span className="truncate font-display text-xs font-semibold text-[#C5CCD9]">
                {getAgentShortName(duelContenders.second.genome.name, 14)}
              </span>
              <AgentSigil strategyId={duelContenders.second.genome.id} index={1} size={22} />
              <span className="shrink-0 rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#9FA8BE]">
                #2
              </span>
            </button>
          </div>
        )}

        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <Layers className="h-4 w-4 text-[#F5A623]" />
              <h2 className="font-display text-base font-semibold tracking-tight text-[#F5F2EB]">
                {stageMode === 'equity' ? 'Live Arena Performance' : 'Live Execution Candles'}
              </h2>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#10B981]/30 bg-[#10B981]/10 px-2 py-0.5 font-mono text-[10px] font-medium text-[#2EE59D]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#2EE59D]" />
                {stageMode === 'equity' ? 'LIVE MtM' : '1M HYPERCORE'}
              </span>
              {focusAsset && stageMode === 'equity' && (
                <button
                  type="button"
                  onClick={onClearFocusAsset}
                  className="inline-flex items-center gap-1 rounded-full border border-[#F5A623]/35 bg-[#F5A623]/12 px-2.5 py-0.5 font-mono text-[10px] font-medium text-[#FFD166] transition-colors hover:bg-[#F5A623]/22"
                >
                  {focusAsset} Focus
                  <X className="h-2.5 w-2.5" />
                </button>
              )}
            </div>
            <p className="mt-1 text-xs text-[#8F98AD]">
              {stageMode === 'equity'
                ? 'Top 3 live agents + HYPE HOLD benchmark ticking on real Hyperliquid mid prices ($10K notional).'
                : 'Real 1m HyperCore candlesticks + live forming wick overlaid with verified protocol bot fills.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* 2-Mode Stage Switcher (Equity Race | Live Candles) */}
            <div
              role="tablist"
              aria-label="Broadcast stage mode"
              className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#050608]/85 p-0.5 font-display text-[11px]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={stageMode === 'equity'}
                onClick={() => setStageMode('equity')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold transition-colors ${
                  stageMode === 'equity'
                    ? 'bg-[#F5A623]/20 text-[#FFD166] shadow-[inset_0_1px_0_rgba(255,209,102,0.25)]'
                    : 'text-[#8F98AD] hover:text-[#F5F2EB]'
                }`}
              >
                <LineChart className="h-3.5 w-3.5" />
                Equity Race
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={stageMode === 'candles'}
                onClick={() => setStageMode('candles')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold transition-colors ${
                  stageMode === 'candles'
                    ? 'bg-[#F5A623]/20 text-[#FFD166] shadow-[inset_0_1px_0_rgba(255,209,102,0.25)]'
                    : 'text-[#8F98AD] hover:text-[#F5F2EB]'
                }`}
              >
                <CandlestickChart className="h-3.5 w-3.5" />
                Live Candles
              </button>
            </div>

            {/* $10K | % Segmented Unit Toggle */}
            {stageMode === 'equity' && (
              <div
                role="group"
                aria-label="Chart unit mode"
                className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#050608]/85 p-0.5 font-mono text-[11px]"
              >
                <button
                  type="button"
                  onClick={() => onChangeUnitMode('usd')}
                  className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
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
                  className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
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
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 font-mono text-[11px] text-[#9FA8BE] transition-colors hover:border-[#F5A623]/35 hover:text-[#F5F2EB]"
            >
              <span>Live Orderbook</span>
              {showOrderbook ? (
                <ChevronUp className="h-3.5 w-3.5 text-[#F5A623]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-[#8F98AD]" />
              )}
            </button>
          </div>
        </div>

        {/* Stage Content: Live Candles OR Interactive SVG Equity Plot */}
        {stageMode === 'candles' && mids ? (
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
                    const tipY = getY(series.livePct);
                    const pillCenterY = chartModel.calloutYById[series.id] ?? tipY;
                    const pillX = PAD_L + PLOT_W + 22;
                    const pillY = pillCenterY - PILL_H / 2;
                    const valueStr = formatPillValue(series.livePct, unitMode);
                    const reservedValueWidth = Math.ceil(valueStr.length * 7.2) + 14;
                    const labelClipW = Math.max(36, PILL_W - 26 - reservedValueWidth);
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
                        y={y + 3.5}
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
                    chartModel.benchmarkPoints,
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
                      leaderSeries.pctPoints,
                      chartModel.minY,
                      chartModel.maxY,
                      chartModel.totalLen,
                    )}
                    fill="url(#radema-leader-fill)"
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

                  const tipX = getX(chartModel.totalLen - 1);
                  const tipY = getY(series.livePct);
                  const shouldPulse = !prefersReducedMotion && (isHighlighted || (!hasHighlight && idx === 0));

                  return (
                    <g key={series.id}>
                      <motion.path
                        d={buildPolylinePath(
                          series.pctPoints,
                          chartModel.minY,
                          chartModel.maxY,
                          chartModel.totalLen,
                        )}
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
                  const tipX = getX(chartModel.totalLen - 1);
                  const tipY = getY(series.livePct);
                  const pillCenterY = chartModel.calloutYById[series.id] ?? tipY;
                  const pillX = PAD_L + PLOT_W + 22;
                  const pillY = pillCenterY - PILL_H / 2;
                  const midElbowX = tipX + 10;
                  const isHighlighted = hasHighlight && highlightedGenomeId === series.id;
                  const dimmed = hasHighlight && !isHighlighted;
                  const valueStr = formatPillValue(series.livePct, unitMode);
                  const valueColor = series.livePct >= 0 ? '#2EE59D' : '#FF4D6D';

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
                        strokeOpacity={isHighlighted || idx === 0 ? 0.65 : 0.36}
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

                      {/* Short Agent Name (clipped before right-aligned value readout) */}
                      <text
                        x={pillX + 26}
                        y={pillCenterY + 3.5}
                        clipPath={`url(#radema-pill-label-clip-${idx})`}
                        className="fill-[#F5F2EB] font-display text-[10px] font-medium"
                      >
                        {series.shortLabel}
                      </text>

                      {/* Live Value Readout */}
                      <text
                        x={pillX + PILL_W - 7}
                        y={pillCenterY + 3.5}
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
                      y={CHART_H - 6}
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
                              ptPct >= 0 ? 'text-[#2EE59D]' : 'text-[#F43F5E]'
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
                      <span className="max-w-[120px] truncate">{s.label}</span>
                      <span
                        className={`tabular-nums font-semibold ${
                          s.livePct >= 0 ? 'text-[#2EE59D]' : 'text-[#F43F5E]'
                        }`}
                      >
                        {formatPillValue(s.livePct, unitMode)}
                      </span>
                    </button>
                  );
                })}
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.05] bg-transparent px-2 py-1 font-mono text-[10px] text-[#8F98AD]">
                  <span className="w-3 border-t border-dashed border-[#8F98AD]" />
                  HYPE HOLD ({formatPillValue(chartModel.hypeLiveEnd, unitMode)})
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
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-medium text-[#8F98AD]">Orderbook</span>
                  <div className="flex items-center gap-1">
                    {ASSETS.map((asset) => (
                      <button
                        key={asset}
                        type="button"
                        onClick={() => onSelectAsset(asset)}
                        className={`rounded px-2 py-0.5 font-mono text-[10px] transition-colors ${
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
                    <span className="text-[#F43F5E]">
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
                <span className="w-16 shrink-0 font-mono text-[10px] text-[#8F98AD]">Book Flow</span>
                <div className="relative h-2 flex-1 overflow-hidden rounded-full bg-white/[0.05]">
                  <div className="absolute top-0 bottom-0 left-1/2 w-px bg-white/25" />
                  {imbalancePct >= 0 ? (
                    <div
                      className="absolute top-0 bottom-0 left-1/2 rounded-r-full bg-gradient-to-r from-[#2EE59D]/55 to-[#2EE59D] transition-all duration-300"
                      style={{ width: `${imbalanceBarWidth}%` }}
                    />
                  ) : (
                    <div
                      className="absolute top-0 bottom-0 rounded-l-full bg-gradient-to-l from-[#F43F5E]/55 to-[#F43F5E] transition-all duration-300"
                      style={{
                        left: `${50 - imbalanceBarWidth}%`,
                        width: `${imbalanceBarWidth}%`,
                      }}
                    />
                  )}
                </div>
                <span
                  className={`w-20 shrink-0 text-right font-mono text-[11px] font-medium tabular-nums ${
                    !orderbook
                      ? 'text-[#8F98AD]'
                      : imbalancePct >= 0
                        ? 'text-[#2EE59D]'
                        : 'text-[#F43F5E]'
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
