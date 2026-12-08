'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import { Activity, TrendingDown, TrendingUp, X } from 'lucide-react';
import { ASSETS, type AssetSymbol } from '@radema/engine';
import type {
  AgentBrainSnapshot,
  AgentTradeMarker,
  LiveAnchor,
  RecentCandle,
} from '@/lib/repo/types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';
import type { AssetMidState } from '@/lib/hooks/useHyperCoreStream';
import type { LiveAgentMetrics } from '@/lib/hooks/useLiveArenaMetrics';
import { formatAssetPrice, formatUtcTime } from '@/lib/format';
import { AgentSigil, getAgentAccentColor, getAgentShortName } from './AgentSigil';

export interface FormingCandleExtremes {
  baseBarTimestampMs: number;
  high: number;
  low: number;
}

export interface FormingCandleResult {
  candle: RecentCandle | null;
  nextExtremes: FormingCandleExtremes | null;
}

/**
 * Pure helper computing the live 31st forming 1-minute candle from the latest closed bar
 * and real-time Hyperliquid mid price. Resets high/low extremes automatically on bar rollover.
 */
export function buildLiveFormingCandle(
  closedCandles: readonly RecentCandle[],
  liveMidPx: number | null | undefined,
  trackedExtremes: FormingCandleExtremes | null | undefined,
): FormingCandleResult {
  if (closedCandles.length === 0) {
    return { candle: null, nextExtremes: null };
  }

  const lastClosed = closedCandles[closedCandles.length - 1]!;
  if (
    !Number.isFinite(lastClosed.t) ||
    !Number.isFinite(lastClosed.c) ||
    lastClosed.c <= 0
  ) {
    return { candle: null, nextExtremes: null };
  }

  const sameBar =
    trackedExtremes !== null &&
    trackedExtremes !== undefined &&
    trackedExtremes.baseBarTimestampMs === lastClosed.t &&
    Number.isFinite(trackedExtremes.high) &&
    Number.isFinite(trackedExtremes.low) &&
    trackedExtremes.high > 0 &&
    trackedExtremes.low > 0;

  if (typeof liveMidPx !== 'number' || !Number.isFinite(liveMidPx) || liveMidPx <= 0) {
    return {
      candle: null,
      nextExtremes: sameBar ? trackedExtremes : null,
    };
  }

  const open = lastClosed.c;
  const close = liveMidPx;
  const high = sameBar ? Math.max(trackedExtremes.high, open, close) : Math.max(open, close);
  const low = sameBar ? Math.min(trackedExtremes.low, open, close) : Math.min(open, close);

  return {
    candle: {
      t: lastClosed.t + 60_000,
      o: open,
      h: high,
      l: low,
      c: close,
      v: 0,
    },
    nextExtremes: {
      baseBarTimestampMs: lastClosed.t,
      high,
      low,
    },
  };
}

export interface LiveCandleExecutionChartProps {
  activeAsset: AssetSymbol;
  onSelectAsset: (asset: AssetSymbol) => void;
  recentCandles: Partial<Record<AssetSymbol, RecentCandle[]>>;
  agentBrains: Record<string, AgentBrainSnapshot>;
  liveAnchors: Record<string, LiveAnchor>;
  strategies: readonly PublicScoredStrategy[];
  metricsById: Record<string, LiveAgentMetrics>;
  liveRankedIds: readonly string[];
  mids: Record<AssetSymbol, AssetMidState>;
  pinnedOverlayBotId: string | null;
  onSelectOverlayBotId: (botId: string | null) => void;
  highlightedGenomeId: string | null;
  onInspectStrategy: (strategyId: string) => void;
  replayBarIdx?: number | null;
  isLoading: boolean;
}

const CHART_W = 860;
const CHART_H = 312;
const PAD_L = 16;
const PAD_R = 112;
const PAD_T = 22;
const PAD_B = 34;
const PLOT_W = CHART_W - PAD_L - PAD_R;
const PLOT_H = CHART_H - PAD_T - PAD_B;
const VOL_H = 42;
const PRICE_H = PLOT_H - VOL_H - 8;

function formatCompactVolume(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '0';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return v.toFixed(1);
}

export function LiveCandleExecutionChart({
  activeAsset,
  onSelectAsset,
  recentCandles,
  agentBrains,
  liveAnchors,
  strategies,
  metricsById,
  liveRankedIds,
  mids,
  pinnedOverlayBotId,
  onSelectOverlayBotId,
  highlightedGenomeId,
  onInspectStrategy,
  replayBarIdx = null,
  isLoading,
}: LiveCandleExecutionChartProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const extremesByAssetRef = useRef<Partial<Record<AssetSymbol, FormingCandleExtremes>>>({});
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const prefersReducedMotion = useReducedMotion();

  // Public Protocol AI bots trading on activeAsset (strictly excluding user strategies)
  const assetPublicBots = useMemo(() => {
    const byId = new Map<string, PublicScoredStrategy>();
    for (const s of strategies) {
      if (s.genome.origin !== 'user' && s.genome.asset === activeAsset) {
        byId.set(s.genome.id, s);
      }
    }
    const ordered: PublicScoredStrategy[] = [];
    for (const id of liveRankedIds) {
      const match = byId.get(id);
      if (match) ordered.push(match);
    }
    for (const s of byId.values()) {
      if (!ordered.some((x) => x.genome.id === s.genome.id)) {
        ordered.push(s);
      }
    }
    return ordered;
  }, [activeAsset, liveRankedIds, strategies]);

  // Resolve overlaid public bot: explicit pin > highlighted (if same asset) > top public bot on asset
  const activeBot = useMemo(() => {
    if (pinnedOverlayBotId) {
      const pinned = assetPublicBots.find((b) => b.genome.id === pinnedOverlayBotId);
      if (pinned) return pinned;
    }
    if (highlightedGenomeId) {
      const hl = assetPublicBots.find((b) => b.genome.id === highlightedGenomeId);
      if (hl) return hl;
    }
    return assetPublicBots[0] ?? null;
  }, [assetPublicBots, highlightedGenomeId, pinnedOverlayBotId]);

  const activeBrain = activeBot ? agentBrains[activeBot.genome.id] ?? null : null;
  const activeAnchor = activeBot ? liveAnchors[activeBot.genome.id] ?? null : null;
  const activeMetrics = activeBot ? metricsById[activeBot.genome.id] ?? null : null;

  const closedCandles = useMemo(
    () => recentCandles[activeAsset] ?? [],
    [activeAsset, recentCandles],
  );
  const liveMidPx = mids[activeAsset]?.price ?? null;

  const formingResult = useMemo(
    () => buildLiveFormingCandle(closedCandles, liveMidPx, extremesByAssetRef.current[activeAsset]),
    [activeAsset, closedCandles, liveMidPx],
  );

  useEffect(() => {
    if (formingResult.nextExtremes) {
      extremesByAssetRef.current[activeAsset] = formingResult.nextExtremes;
    }
  }, [activeAsset, formingResult.nextExtremes]);

  const clampedReplayIdx =
    replayBarIdx !== null && closedCandles.length > 0
      ? Math.max(0, Math.min(closedCandles.length - 1, replayBarIdx))
      : null;
  const isReplayMode = clampedReplayIdx !== null;

  const allCandles = useMemo(() => {
    if (clampedReplayIdx !== null) {
      return closedCandles.slice(0, clampedReplayIdx + 1);
    }
    if (!formingResult.candle) return closedCandles;
    return [...closedCandles, formingResult.candle];
  }, [clampedReplayIdx, closedCandles, formingResult.candle]);

  const visibleTradeMarkers = useMemo(() => {
    if (!activeBrain) return [];
    if (clampedReplayIdx === null) return activeBrain.tradeMarkers;
    return activeBrain.tradeMarkers.filter((m) => m.barIndex <= clampedReplayIdx);
  }, [activeBrain, clampedReplayIdx]);

  const markersByBar = useMemo(() => {
    const map = new Map<number, AgentTradeMarker[]>();
    for (const m of visibleTradeMarkers) {
      const list = map.get(m.barIndex) ?? [];
      list.push(m);
      map.set(m.barIndex, list);
    }
    return map;
  }, [visibleTradeMarkers]);

  const entryPx =
    !isReplayMode && activeAnchor && activeAnchor.livePosition !== 0 && activeAnchor.entryPx > 0
      ? activeAnchor.entryPx
      : null;
  const stopPx =
    !isReplayMode && activeAnchor && activeAnchor.livePosition !== 0 && activeMetrics?.stopPrice
      ? activeMetrics.stopPrice
      : null;

  const chartGeom = useMemo(() => {
    const scaleCandles = isReplayMode ? closedCandles : allCandles;
    if (scaleCandles.length === 0) return null;

    let minP = Number.POSITIVE_INFINITY;
    let maxP = Number.NEGATIVE_INFINITY;
    let maxV = 0;

    for (const c of scaleCandles) {
      if (c.l < minP) minP = c.l;
      if (c.h > maxP) maxP = c.h;
      if (c.v > maxV) maxV = c.v;
    }

    const midRef = (minP + maxP) / 2;
    const maxLineDrift = midRef * 0.08;
    if (entryPx !== null && Math.abs(entryPx - midRef) <= maxLineDrift) {
      minP = Math.min(minP, entryPx);
      maxP = Math.max(maxP, entryPx);
    }
    if (stopPx !== null && Math.abs(stopPx - midRef) <= maxLineDrift) {
      minP = Math.min(minP, stopPx);
      maxP = Math.max(maxP, stopPx);
    }

    const rawSpan = Math.max(midRef * 0.002, maxP - minP);
    const pad = rawSpan * 0.14;
    const minY = minP - pad;
    const maxY = maxP + pad;
    const spanY = Math.max(1e-9, maxY - minY);

    return {
      minY,
      maxY,
      spanY,
      maxV: Math.max(1, maxV),
      count: scaleCandles.length,
    };
  }, [allCandles, closedCandles, entryPx, isReplayMode, stopPx]);

  const getPriceY = useCallback(
    (price: number): number => {
      if (!chartGeom) return PAD_T;
      return PAD_T + ((chartGeom.maxY - price) / chartGeom.spanY) * PRICE_H;
    },
    [chartGeom],
  );

  const getBarCenterX = useCallback(
    (idx: number): number => {
      if (!chartGeom || chartGeom.count <= 0) return PAD_L;
      const step = PLOT_W / chartGeom.count;
      return PAD_L + idx * step + step / 2;
    },
    [chartGeom],
  );

  const handlePointerMove = useCallback(
    (clientX: number) => {
      if (!svgRef.current || !chartGeom) return;
      const rect = svgRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const svgX = ((clientX - rect.left) / rect.width) * CHART_W;
      const rel = (svgX - PAD_L) / PLOT_W;
      if (rel < -0.02 || rel > 1.02) {
        setHoverIdx(null);
        return;
      }
      const idx = Math.max(0, Math.min(chartGeom.count - 1, Math.floor(rel * chartGeom.count)));
      if (idx >= allCandles.length) {
        setHoverIdx(null);
        return;
      }
      setHoverIdx(idx);
    },
    [allCandles.length, chartGeom],
  );

  const yTicks = useMemo(() => {
    if (!chartGeom) return [];
    const { minY, maxY } = chartGeom;
    return [0, 0.25, 0.5, 0.75, 1].map((t) => maxY - t * (maxY - minY));
  }, [chartGeom]);

  const hoveredCandle = hoverIdx !== null ? allCandles[hoverIdx] ?? null : null;
  const hoveredMarkers = hoverIdx !== null ? markersByBar.get(hoverIdx) ?? [] : [];
  const isHoveredForming =
    !isReplayMode &&
    hoverIdx !== null &&
    formingResult.candle !== null &&
    hoverIdx === allCandles.length - 1;

  const barStep = chartGeom ? PLOT_W / Math.max(1, chartGeom.count) : 20;
  const bodyWidth = Math.max(4, Math.min(14, barStep * 0.58));

  return (
    <div className="mt-4 flex flex-col gap-3">
      {/* Asset Selector + Protocol Bot Execution Overlay Selector */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div
          role="group"
          aria-label="Candle chart market selector"
          className="inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-white/[0.08] bg-[#050608]/85 p-0.5 font-mono text-[11px]"
        >
          {ASSETS.map((asset) => {
            const selected = activeAsset === asset;
            return (
              <button
                key={asset}
                type="button"
                onClick={() => {
                  onSelectAsset(asset);
                  setHoverIdx(null);
                }}
                className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 font-semibold transition-colors ${
                  selected
                    ? 'bg-[#F5A623]/20 text-[#FFD166] shadow-[inset_0_1px_0_rgba(255,209,102,0.22)]'
                    : 'text-[#8F98AD] hover:text-[#F5F2EB]'
                }`}
              >
                {asset}
              </button>
            );
          })}
        </div>

        {/* Public Protocol Bot Overlay Pills */}
        {assetPublicBots.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10px] tracking-wider text-[#8F98AD] uppercase">
              Executions:
            </span>
            {(() => {
              const base = assetPublicBots.slice(0, 4);
              const visibleBots =
                activeBot && !base.some((b) => b.genome.id === activeBot.genome.id)
                  ? [...base.slice(0, 3), activeBot]
                  : base;
              return visibleBots.map((bot, idx) => {
                const isSelected = activeBot?.genome.id === bot.genome.id;
                const accent = getAgentAccentColor(bot.genome.id, idx);
                return (
                  <button
                    key={bot.genome.id}
                    type="button"
                    onClick={() => onSelectOverlayBotId(bot.genome.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 font-mono text-[10px] transition-colors ${
                      isSelected
                        ? 'border-[#F5A623]/55 bg-[#F5A623]/15 text-[#F5F2EB]'
                        : 'border-white/[0.08] bg-white/[0.02] text-[#8F98AD] hover:border-white/[0.18] hover:text-[#F5F2EB]'
                    }`}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: accent }}
                    />
                    <span>{getAgentShortName(bot.genome.name, 14)}</span>
                  </button>
                );
              });
            })()}
          </div>
        )}
      </div>

      {/* Main SVG Candlestick Plot */}
      <div className="relative">
        {isLoading ? (
          <div className="radema-shimmer h-[312px] w-full rounded-xl border border-white/[0.05]" />
        ) : !chartGeom ? (
          <div className="flex h-[312px] flex-col items-center justify-center rounded-xl border border-white/[0.06] bg-[#050608]/60 text-center">
            <Activity className="h-5 w-5 text-[#F5A623]/70" />
            <p className="mt-2 font-display text-sm text-[#F5F2EB]">
              Awaiting {activeAsset} 1m HyperCore Candles
            </p>
            <p className="mt-1 max-w-sm text-xs text-[#8F98AD]">
              Closed 1-minute bars and live forming wick populate automatically once the feed syncs.
            </p>
          </div>
        ) : (
          <div className="relative select-none">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${CHART_W} ${CHART_H}`}
              className="aspect-[860/312] min-h-[220px] w-full overflow-visible sm:aspect-auto sm:h-[312px]"
              onMouseMove={(e) => handlePointerMove(e.clientX)}
              onMouseLeave={() => setHoverIdx(null)}
              onTouchMove={(e) => {
                const touch = e.touches[0];
                if (touch) handlePointerMove(touch.clientX);
              }}
              onTouchEnd={() => setHoverIdx(null)}
            >
              {/* Horizontal Grid + Right-Edge Price Axis */}
              {yTicks.map((val, idx) => {
                const y = getPriceY(val);
                return (
                  <g key={idx}>
                    <line
                      x1={PAD_L}
                      x2={PAD_L + PLOT_W}
                      y1={y}
                      y2={y}
                      stroke="rgba(245, 242, 235, 0.05)"
                      strokeWidth="1"
                    />
                    <text
                      x={PAD_L + PLOT_W + 8}
                      y={y}
                      dominantBaseline="central"
                      className="fill-[#8F98AD] font-mono text-[10px] tabular-nums"
                    >
                      ${formatAssetPrice(activeAsset, val)}
                    </text>
                  </g>
                );
              })}

              {/* Volume Panel Divider */}
              <line
                x1={PAD_L}
                x2={PAD_L + PLOT_W}
                y1={PAD_T + PRICE_H + 4}
                y2={PAD_T + PRICE_H + 4}
                stroke="rgba(245, 242, 235, 0.06)"
                strokeWidth="1"
              />

              {/* Entry & Stop-Loss Dashed Reference Lines + Collision-Free Right-Edge Pills */}
              {(() => {
                const showEntry =
                  entryPx !== null && entryPx >= chartGeom.minY && entryPx <= chartGeom.maxY;
                const showStop =
                  stopPx !== null && stopPx >= chartGeom.minY && stopPx <= chartGeom.maxY;
                const minPillY = PAD_T + 9;
                const maxPillY = PAD_T + PRICE_H - 9;
                const clampPillY = (y: number) => Math.max(minPillY, Math.min(maxPillY, y));

                const entryLineY = showEntry ? getPriceY(entryPx) : 0;
                const stopLineY = showStop ? getPriceY(stopPx) : 0;
                let entryPillY = clampPillY(entryLineY);
                let stopPillY = clampPillY(stopLineY);

                if (showEntry && showStop && Math.abs(entryPillY - stopPillY) < 20) {
                  const mid = (entryPillY + stopPillY) / 2;
                  if (entryLineY <= stopLineY) {
                    entryPillY = clampPillY(mid - 10.5);
                    stopPillY = clampPillY(entryPillY + 21);
                    if (stopPillY - entryPillY < 20) {
                      entryPillY = clampPillY(stopPillY - 21);
                    }
                  } else {
                    stopPillY = clampPillY(mid - 10.5);
                    entryPillY = clampPillY(stopPillY + 21);
                    if (entryPillY - stopPillY < 20) {
                      stopPillY = clampPillY(entryPillY - 21);
                    }
                  }
                }

                const pillX = PAD_L + PLOT_W + 4;
                const pillW = 104;
                const pillCx = pillX + pillW / 2;

                return (
                  <>
                    {showEntry && (
                      <g>
                        <line
                          x1={PAD_L}
                          x2={PAD_L + PLOT_W}
                          y1={entryLineY}
                          y2={entryLineY}
                          stroke="#F5A623"
                          strokeOpacity="0.65"
                          strokeWidth="1"
                          strokeDasharray="4 4"
                        />
                        <rect
                          x={pillX}
                          y={entryPillY - 9}
                          width={pillW}
                          height={18}
                          rx={4}
                          fill="#0B0D12"
                          stroke="#F5A623"
                          strokeOpacity="0.7"
                          strokeWidth="1"
                        />
                        <text
                          x={pillCx}
                          y={entryPillY}
                          dominantBaseline="central"
                          textAnchor="middle"
                          className="fill-[#FFD166] font-mono text-[8.5px] font-semibold tabular-nums"
                        >
                          ENT ${formatAssetPrice(activeAsset, entryPx)}
                        </text>
                      </g>
                    )}

                    {showStop && (
                      <g>
                        <line
                          x1={PAD_L}
                          x2={PAD_L + PLOT_W}
                          y1={stopLineY}
                          y2={stopLineY}
                          stroke="#FF4D6D"
                          strokeOpacity="0.7"
                          strokeWidth="1"
                          strokeDasharray="3 3"
                        />
                        <rect
                          x={pillX}
                          y={stopPillY - 9}
                          width={pillW}
                          height={18}
                          rx={4}
                          fill="#0B0D12"
                          stroke="#FF4D6D"
                          strokeOpacity="0.75"
                          strokeWidth="1"
                        />
                        <text
                          x={pillCx}
                          y={stopPillY}
                          dominantBaseline="central"
                          textAnchor="middle"
                          className="fill-[#FF4D6D] font-mono text-[8.5px] font-semibold tabular-nums"
                        >
                          STP ${formatAssetPrice(activeAsset, stopPx)}
                        </text>
                      </g>
                    )}
                  </>
                );
              })()}

              {/* Candlesticks + Bottom Volume Histogram */}
              {allCandles.map((bar, idx) => {
                const isForming =
                  !isReplayMode && formingResult.candle !== null && idx === allCandles.length - 1;
                const cx = getBarCenterX(idx);
                const bullish = bar.c >= bar.o;
                const color = bullish ? '#10B981' : '#F43F5E';
                const brightColor = bullish ? '#2EE59D' : '#FF4D6D';
                const highY = getPriceY(bar.h);
                const lowY = getPriceY(bar.l);
                const openY = getPriceY(bar.o);
                const closeY = getPriceY(bar.c);
                const topY = Math.min(openY, closeY);
                const bodyH = Math.max(1.8, Math.abs(closeY - openY));

                const volRatio = bar.v / chartGeom.maxV;
                const volBarH = Math.max(1.5, volRatio * (VOL_H - 4));
                const volBaseY = PAD_T + PLOT_H;

                return (
                  <g key={`${bar.t}-${idx}`}>
                    {/* Volume Bar */}
                    {bar.v > 0 && (
                      <rect
                        x={cx - bodyWidth / 2}
                        y={volBaseY - volBarH}
                        width={bodyWidth}
                        height={volBarH}
                        rx="1.5"
                        fill={color}
                        fillOpacity={hoverIdx === idx ? 0.55 : 0.24}
                      />
                    )}

                    {/* Wick */}
                    <line
                      x1={cx}
                      x2={cx}
                      y1={highY}
                      y2={lowY}
                      stroke={isForming ? brightColor : color}
                      strokeWidth={isForming ? '1.6' : '1.2'}
                      strokeOpacity={isForming ? 0.95 : 0.85}
                    />

                    {/* Forming-candle live halo */}
                    {isForming && !prefersReducedMotion && (
                      <rect
                        x={cx - bodyWidth / 2 - 2}
                        y={topY - 2}
                        width={bodyWidth + 4}
                        height={bodyH + 4}
                        rx="3"
                        fill="none"
                        stroke="#FFD166"
                        strokeOpacity="0.45"
                        strokeWidth="1"
                      />
                    )}

                    {/* Candle Body */}
                    <rect
                      x={cx - bodyWidth / 2}
                      y={topY}
                      width={bodyWidth}
                      height={bodyH}
                      rx="1.5"
                      fill={bullish ? '#10B981' : '#F43F5E'}
                      fillOpacity={isForming ? 0.95 : 0.82}
                      stroke={isForming ? '#FFD166' : brightColor}
                      strokeWidth={isForming ? '1' : '0.65'}
                    />
                  </g>
                );
              })}

              {/* Real Agent Trade Execution Pins (Zero-Lookahead Prior-Bar Close Alignment) */}
              {visibleTradeMarkers.map((marker, mIdx) => {
                  const candle = allCandles[marker.barIndex];
                  if (!candle) return null;
                  const cx = getBarCenterX(marker.barIndex);
                  const anchorY =
                    marker.side === 'LONG'
                      ? Math.min(PAD_T + PRICE_H - 6, getPriceY(candle.l) + 12)
                      : marker.side === 'SHORT'
                        ? Math.max(PAD_T + 10, getPriceY(candle.h) - 12)
                        : getPriceY(marker.price);

                  if (marker.side === 'LONG') {
                    return (
                      <g key={`pin-${marker.barIndex}-${mIdx}`}>
                        <polygon
                          points={`${cx},${anchorY - 6} ${cx - 5.5},${anchorY + 4} ${cx + 5.5},${anchorY + 4}`}
                          fill="#2EE59D"
                          stroke="#050608"
                          strokeWidth="1.2"
                        />
                      </g>
                    );
                  }
                  if (marker.side === 'SHORT') {
                    return (
                      <g key={`pin-${marker.barIndex}-${mIdx}`}>
                        <polygon
                          points={`${cx},${anchorY + 6} ${cx - 5.5},${anchorY - 4} ${cx + 5.5},${anchorY - 4}`}
                          fill="#FF4D6D"
                          stroke="#050608"
                          strokeWidth="1.2"
                        />
                      </g>
                    );
                  }
                  return (
                    <g key={`pin-${marker.barIndex}-${mIdx}`}>
                      <circle
                        cx={cx}
                        cy={anchorY}
                        r="4.5"
                        fill="#0B0D12"
                        stroke="#F5F2EB"
                        strokeWidth="1.4"
                      />
                      <line
                        x1={cx - 2.2}
                        y1={anchorY - 2.2}
                        x2={cx + 2.2}
                        y2={anchorY + 2.2}
                        stroke="#F5F2EB"
                        strokeWidth="1.2"
                      />
                      <line
                        x1={cx + 2.2}
                        y1={anchorY - 2.2}
                        x2={cx - 2.2}
                        y2={anchorY + 2.2}
                        stroke="#F5F2EB"
                        strokeWidth="1.2"
                      />
                    </g>
                  );
                })}

              {/* X-Axis Timestamps */}
              {(() => {
                const axisCandles = isReplayMode ? closedCandles : allCandles;
                return Array.from(
                  new Set([0, Math.floor((axisCandles.length - 1) / 2), axisCandles.length - 1]),
                ).map((idx) => {
                  const bar = axisCandles[idx];
                  if (!bar) return null;
                  const isLive =
                    !isReplayMode && formingResult.candle !== null && idx === axisCandles.length - 1;
                  return (
                    <text
                      key={`x-${idx}`}
                      x={getBarCenterX(idx)}
                      y={CHART_H - 12}
                      dominantBaseline="central"
                      textAnchor={idx === 0 ? 'start' : idx === axisCandles.length - 1 ? 'end' : 'middle'}
                      className={`font-mono text-[10px] tabular-nums ${
                        isLive ? 'fill-[#FFD166] font-semibold' : 'fill-[#8F98AD]'
                      }`}
                    >
                      {isLive ? 'LIVE 1m' : formatUtcTime(bar.t)}
                    </text>
                  );
                });
              })()}

              {/* Replay Vertical Playhead */}
              {clampedReplayIdx !== null && (
                <line
                  x1={getBarCenterX(clampedReplayIdx)}
                  x2={getBarCenterX(clampedReplayIdx)}
                  y1={PAD_T}
                  y2={PAD_T + PLOT_H}
                  stroke="rgba(245, 166, 35, 0.55)"
                  strokeWidth="1.25"
                  strokeDasharray="3 3"
                  pointerEvents="none"
                />
              )}

              {/* Hover Crosshair */}
              {hoverIdx !== null && hoveredCandle && (
                <g pointerEvents="none">
                  <line
                    x1={getBarCenterX(hoverIdx)}
                    x2={getBarCenterX(hoverIdx)}
                    y1={PAD_T}
                    y2={PAD_T + PLOT_H}
                    stroke="rgba(255, 209, 102, 0.35)"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                  <line
                    x1={PAD_L}
                    x2={PAD_L + PLOT_W}
                    y1={getPriceY(hoveredCandle.c)}
                    y2={getPriceY(hoveredCandle.c)}
                    stroke="rgba(255, 209, 102, 0.2)"
                    strokeWidth="1"
                    strokeDasharray="2 4"
                  />
                </g>
              )}
            </svg>

            {/* Floating Smoked-Glass Candle Hover Tooltip */}
            {hoverIdx !== null && hoveredCandle && (
              <div
                className={`radema-glass pointer-events-none absolute top-2 z-20 w-[min(14.5rem,calc(100%-24px))] rounded-xl border border-[#F5A623]/25 p-3 shadow-2xl ${
                  hoverIdx > allCandles.length * 0.55 ? 'left-3' : 'right-3 sm:right-[104px]'
                }`}
              >
                <div className="flex items-center justify-between border-b border-white/[0.07] pb-1.5 font-mono text-[10px] text-[#8F98AD]">
                  <span>{isHoveredForming ? 'Live Forming 1m' : `${activeAsset} 1m Bar`}</span>
                  <span className="tabular-nums text-[#F5F2EB]">
                    {isHoveredForming ? 'LIVE' : formatUtcTime(hoveredCandle.t)}
                  </span>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums">
                  <span className="text-[#8F98AD]">
                    O <strong className="text-[#F5F2EB]">${formatAssetPrice(activeAsset, hoveredCandle.o)}</strong>
                  </span>
                  <span className="text-[#8F98AD]">
                    H <strong className="text-[#2EE59D]">${formatAssetPrice(activeAsset, hoveredCandle.h)}</strong>
                  </span>
                  <span className="text-[#8F98AD]">
                    L <strong className="text-[#FF4D6D]">${formatAssetPrice(activeAsset, hoveredCandle.l)}</strong>
                  </span>
                  <span className="text-[#8F98AD]">
                    C{' '}
                    <strong className={hoveredCandle.c >= hoveredCandle.o ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'}>
                      ${formatAssetPrice(activeAsset, hoveredCandle.c)}
                    </strong>
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between border-t border-white/[0.06] pt-1.5 font-mono text-[10px] text-[#8F98AD] tabular-nums">
                  <span>Volume</span>
                  <span className="text-[#F5F2EB]">
                    {isHoveredForming ? 'Forming' : formatCompactVolume(hoveredCandle.v)}
                  </span>
                </div>
                {hoveredMarkers.length > 0 && (
                  <div className="mt-1.5 space-y-1 border-t border-white/[0.06] pt-1.5 font-mono text-[10px]">
                    {hoveredMarkers.map((m, i) => (
                      <div key={i} className="flex items-center justify-between gap-2">
                        <span
                          className={`inline-flex items-center gap-1 whitespace-nowrap leading-none font-semibold ${
                            m.side === 'LONG'
                              ? 'text-[#2EE59D]'
                              : m.side === 'SHORT'
                                ? 'text-[#FF4D6D]'
                                : 'text-[#F5F2EB]'
                          }`}
                        >
                          {m.side === 'LONG' ? (
                            <>
                              <TrendingUp className="h-2.5 w-2.5 shrink-0" />
                              BUY (Long)
                            </>
                          ) : m.side === 'SHORT' ? (
                            <>
                              <TrendingDown className="h-2.5 w-2.5 shrink-0" />
                              SHORT
                            </>
                          ) : (
                            <>
                              <X className="h-2.5 w-2.5 shrink-0" />
                              EXIT
                            </>
                          )}
                        </span>
                        <span className="shrink-0 whitespace-nowrap tabular-nums text-[#FFD166]">
                          @${formatAssetPrice(activeAsset, m.price)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Execution Legend + Overlaid Bot Live Thought Shortcut */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3 font-mono text-[10px] text-[#8F98AD]">
          <span
            title="Bot opened a LONG position — betting price goes UP"
            className="inline-flex shrink-0 cursor-help items-center gap-1 whitespace-nowrap leading-none text-[#2EE59D]"
          >
            <TrendingUp className="h-3 w-3 shrink-0" />
            BUY
          </span>
          <span
            title="Bot opened a SHORT position — betting price goes DOWN"
            className="inline-flex shrink-0 cursor-help items-center gap-1 whitespace-nowrap leading-none text-[#FF4D6D]"
          >
            <TrendingDown className="h-3 w-3 shrink-0" />
            SHORT
          </span>
          <span
            title="Bot exited its position back to cash"
            className="inline-flex shrink-0 cursor-help items-center gap-1 whitespace-nowrap leading-none text-[#F5F2EB]"
          >
            <X className="h-3 w-3 shrink-0" />
            EXIT
          </span>
          {activeBot && activeBrain && (
            <span
              className="hidden max-w-[340px] truncate border-l border-white/10 pl-2 text-[#9FA8BE] xl:inline"
              title={activeBrain.plainThought}
            >
              {activeBrain.plainThought}
            </span>
          )}
        </div>

        {activeBot && (
          <button
            type="button"
            onClick={() => onInspectStrategy(activeBot.genome.id)}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/35 bg-[#F5A623]/12 px-2.5 py-1 font-display text-[11px] font-semibold text-[#FFD166] transition-colors hover:border-[#F5A623]/65 hover:bg-[#F5A623]/22"
          >
            <AgentSigil strategyId={activeBot.genome.id} size={16} />
            X-Ray {getAgentShortName(activeBot.genome.name, 14)}
          </button>
        )}
      </div>
    </div>
  );
}
