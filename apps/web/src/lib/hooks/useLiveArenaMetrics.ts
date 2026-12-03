'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import type { AssetSymbol } from '@radema/engine';
import type { ArenaApiResponse } from '@/lib/api-types';
import type { BenchmarkAnchor, LiveAnchor } from '@/lib/repo/types';
import type { AssetMidState } from './useHyperCoreStream';

export const BASE_NOTIONAL_USD = 10_000;
const FLASH_CLEAR_MS = 260;
const FLASH_EPSILON = 1e-7;

export type LiveFlashDirection = 'up' | 'down' | null;

export interface LiveAgentMetricsInput {
  strategyId: string;
  baseEquity: number;
  liveAnchor: LiveAnchor | null | undefined;
  midPx: number | null | undefined;
}

export interface LiveAgentMetrics {
  strategyId: string;
  baseEquity: number;
  liveEquity: number;
  liveReturnPct: number;
  liveDollarValue: number;
  liveDollarPnl: number;
  livePosition: -1 | 0 | 1;
  positionWeight: number;
  entryPx: number;
  markPx: number;
  stopPrice: number | null;
  stopBufferPct: number | null;
  unrealizedPct: number;
  unrealizedDollar: number;
  barsHeld: number;
  stopLossBps: number;
  hasLiveAnchor: boolean;
  flash: LiveFlashDirection;
}

export interface BenchmarkLiveMetrics {
  asset: 'HYPE';
  equity: number;
  returnPct: number;
  dollarValue: number;
  dollarPnl: number;
  markPx: number;
}

export interface LiveArenaMetricsResult {
  metricsById: Record<string, LiveAgentMetrics>;
  liveRankedIds: string[];
  benchmarkLive: BenchmarkLiveMetrics | null;
}

function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

export function computeLiveAgentMetrics(input: LiveAgentMetricsInput): LiveAgentMetrics {
  const safeBaseEquity =
    Number.isFinite(input.baseEquity) && input.baseEquity > 0 ? input.baseEquity : 1;
  const anchor = input.liveAnchor ?? null;
  const midPx =
    typeof input.midPx === 'number' && Number.isFinite(input.midPx) && input.midPx > 0
      ? input.midPx
      : null;

  if (!anchor) {
    const liveReturnPct = (safeBaseEquity - 1) * 100;
    const liveDollarValue = BASE_NOTIONAL_USD * safeBaseEquity;
    return {
      strategyId: input.strategyId,
      baseEquity: safeBaseEquity,
      liveEquity: safeBaseEquity,
      liveReturnPct,
      liveDollarValue,
      liveDollarPnl: liveDollarValue - BASE_NOTIONAL_USD,
      livePosition: 0,
      positionWeight: 0,
      entryPx: 0,
      markPx: midPx ?? 0,
      stopPrice: null,
      stopBufferPct: null,
      unrealizedPct: 0,
      unrealizedDollar: 0,
      barsHeld: 0,
      stopLossBps: 0,
      hasLiveAnchor: false,
      flash: null,
    };
  }

  const safeLastClosePx =
    Number.isFinite(anchor.lastClosePx) && anchor.lastClosePx > 0 ? anchor.lastClosePx : 0;
  const safeEntryPx =
    Number.isFinite(anchor.entryPx) && anchor.entryPx > 0 ? anchor.entryPx : 0;
  const safeStopLossBps =
    Number.isFinite(anchor.stopLossBps) && anchor.stopLossBps > 0 ? anchor.stopLossBps : 0;
  const safeBarsHeld =
    Number.isFinite(anchor.barsHeld) && anchor.barsHeld > 0 ? Math.floor(anchor.barsHeld) : 0;

  // Fall back to discrete livePosition only when positionWeight is absent in legacy persisted snapshots.
  const rawAnchorWeight: unknown = anchor.positionWeight;
  const weight =
    rawAnchorWeight === undefined
      ? clamp(Number.isFinite(anchor.livePosition) ? anchor.livePosition : 0, -1, 1)
      : typeof rawAnchorWeight === 'number' && Number.isFinite(rawAnchorWeight)
        ? clamp(rawAnchorWeight, -1, 1)
        : 0;
  const livePosition: -1 | 0 | 1 =
    anchor.livePosition === 1 || anchor.livePosition === -1 || anchor.livePosition === 0
      ? anchor.livePosition
      : weight > 0.05
        ? 1
        : weight < -0.05
          ? -1
          : 0;

  if (livePosition === 0) {
    const liveReturnPct = (safeBaseEquity - 1) * 100;
    const liveDollarValue = BASE_NOTIONAL_USD * safeBaseEquity;
    return {
      strategyId: input.strategyId,
      baseEquity: safeBaseEquity,
      liveEquity: safeBaseEquity,
      liveReturnPct,
      liveDollarValue,
      liveDollarPnl: liveDollarValue - BASE_NOTIONAL_USD,
      livePosition: 0,
      positionWeight: 0,
      entryPx: 0,
      markPx: midPx ?? safeLastClosePx,
      stopPrice: null,
      stopBufferPct: null,
      unrealizedPct: 0,
      unrealizedDollar: 0,
      barsHeld: 0,
      stopLossBps: safeStopLossBps,
      hasLiveAnchor: true,
      flash: null,
    };
  }

  const activeMarkPx = midPx ?? safeLastClosePx;
  const rawTickDelta =
    midPx !== null && safeLastClosePx > 0
      ? weight * ((midPx - safeLastClosePx) / safeLastClosePx)
      : 0;
  const tickDelta = Number.isFinite(rawTickDelta) ? rawTickDelta : 0;

  const liveEquity = Math.max(0.01, safeBaseEquity * (1 + tickDelta));
  const liveReturnPct = (liveEquity - 1) * 100;
  const liveDollarValue = BASE_NOTIONAL_USD * liveEquity;
  const liveDollarPnl = liveDollarValue - BASE_NOTIONAL_USD;

  const rawUnrealizedPct =
    safeEntryPx > 0 && activeMarkPx > 0
      ? weight * ((activeMarkPx - safeEntryPx) / safeEntryPx) * 100
      : 0;
  const unrealizedPct = Number.isFinite(rawUnrealizedPct) ? rawUnrealizedPct : 0;
  const unrealizedDollar = (unrealizedPct / 100) * BASE_NOTIONAL_USD;

  const rawStopPrice =
    safeEntryPx > 0 && safeStopLossBps > 0
      ? safeEntryPx * (1 - livePosition * (safeStopLossBps / 10_000))
      : null;
  const stopPrice =
    rawStopPrice !== null && Number.isFinite(rawStopPrice) && rawStopPrice > 0
      ? rawStopPrice
      : null;

  let stopBufferPct: number | null = null;
  if (stopPrice !== null && safeEntryPx > 0 && activeMarkPx > 0) {
    const totalStopDist = Math.abs(safeEntryPx - stopPrice);
    if (Number.isFinite(totalStopDist) && totalStopDist > 0) {
      const remainingDist = livePosition * (activeMarkPx - stopPrice);
      if (Number.isFinite(remainingDist)) {
        stopBufferPct = clamp((remainingDist / totalStopDist) * 100, 0, 100);
      }
    }
  }

  return {
    strategyId: input.strategyId,
    baseEquity: safeBaseEquity,
    liveEquity,
    liveReturnPct,
    liveDollarValue,
    liveDollarPnl,
    livePosition,
    positionWeight: weight,
    entryPx: safeEntryPx,
    markPx: activeMarkPx,
    stopPrice,
    stopBufferPct,
    unrealizedPct,
    unrealizedDollar,
    barsHeld: safeBarsHeld,
    stopLossBps: safeStopLossBps,
    hasLiveAnchor: true,
    flash: null,
  };
}

export function computeBenchmarkLiveEquity(
  benchmarkAnchor: BenchmarkAnchor | null | undefined,
  hypeMidPx: number | null | undefined,
): BenchmarkLiveMetrics | null {
  if (
    !benchmarkAnchor ||
    !Number.isFinite(benchmarkAnchor.initialClosePx) ||
    benchmarkAnchor.initialClosePx <= 0
  ) {
    return null;
  }
  const fallbackClose =
    Number.isFinite(benchmarkAnchor.lastClosePx) && benchmarkAnchor.lastClosePx > 0
      ? benchmarkAnchor.lastClosePx
      : null;
  const markPx =
    typeof hypeMidPx === 'number' && Number.isFinite(hypeMidPx) && hypeMidPx > 0
      ? hypeMidPx
      : fallbackClose;
  if (markPx === null) {
    return null;
  }
  const equity = Math.max(0.01, markPx / benchmarkAnchor.initialClosePx);
  const returnPct = (equity - 1) * 100;
  const dollarValue = BASE_NOTIONAL_USD * equity;
  return {
    asset: 'HYPE',
    equity,
    returnPct,
    dollarValue,
    dollarPnl: dollarValue - BASE_NOTIONAL_USD,
    markPx,
  };
}

export function useLiveArenaMetrics(
  arenaData: ArenaApiResponse | undefined,
  mids: Record<AssetSymbol, AssetMidState>,
): LiveArenaMetricsResult {
  const prefersReducedMotion = useReducedMotion();
  const prevEquityRef = useRef<Record<string, number>>({});
  const timersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const [flashes, setFlashes] = useState<Record<string, LiveFlashDirection>>({});

  const baseMetrics = useMemo(() => {
    const scored = arenaData?.scoredStrategies ?? [];
    const anchors = arenaData?.liveAnchors ?? {};
    const record: Record<string, LiveAgentMetrics> = {};

    for (const item of scored) {
      const curve = item.simulation.equityCurve;
      const baseEquity =
        curve.length > 0
          ? (curve[curve.length - 1] ?? 1)
          : 1 + item.simulation.netReturnPct / 100;
      const anchor = anchors[item.genome.id] ?? null;
      const midPx = mids[item.genome.asset]?.price ?? null;

      record[item.genome.id] = computeLiveAgentMetrics({
        strategyId: item.genome.id,
        baseEquity,
        liveAnchor: anchor,
        midPx,
      });
    }

    const sorted = [...scored].sort((a, b) => {
      if (a.passedGate !== b.passedGate) return a.passedGate ? -1 : 1;
      if (b.qualityScore !== a.qualityScore) return b.qualityScore - a.qualityScore;
      const aRet = record[a.genome.id]?.liveReturnPct ?? a.simulation.netReturnPct;
      const bRet = record[b.genome.id]?.liveReturnPct ?? b.simulation.netReturnPct;
      return bRet - aRet;
    });

    const liveRankedIds = sorted.map((s) => s.genome.id);
    const benchmarkLive = computeBenchmarkLiveEquity(
      arenaData?.benchmarkAnchor ?? null,
      mids.HYPE?.price ?? null,
    );

    return { record, liveRankedIds, benchmarkLive };
  }, [arenaData, mids]);

  useEffect(() => {
    if (prefersReducedMotion) {
      const nextPrev: Record<string, number> = {};
      for (const [id, m] of Object.entries(baseMetrics.record)) {
        nextPrev[id] = m.liveEquity;
      }
      prevEquityRef.current = nextPrev;
      return;
    }

    const prevMap = prevEquityRef.current;
    const newlyFlashed: Array<{ id: string; dir: 'up' | 'down' }> = [];

    for (const [id, m] of Object.entries(baseMetrics.record)) {
      const prev = prevMap[id];
      if (prev !== undefined && Math.abs(m.liveEquity - prev) > FLASH_EPSILON) {
        newlyFlashed.push({ id, dir: m.liveEquity > prev ? 'up' : 'down' });
      }
      prevMap[id] = m.liveEquity;
    }

    if (newlyFlashed.length === 0) return;

    setFlashes((current) => {
      const updated = { ...current };
      for (const item of newlyFlashed) {
        updated[item.id] = item.dir;
      }
      return updated;
    });

    for (const item of newlyFlashed) {
      const existingTimer = timersRef.current[item.id];
      if (existingTimer !== undefined) {
        clearTimeout(existingTimer);
      }
      timersRef.current[item.id] = setTimeout(() => {
        delete timersRef.current[item.id];
        setFlashes((current) => {
          if (!current[item.id]) return current;
          const updated = { ...current };
          delete updated[item.id];
          return updated;
        });
      }, FLASH_CLEAR_MS);
    }
  }, [baseMetrics.record, prefersReducedMotion]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of Object.values(timers)) {
        clearTimeout(timer);
      }
    };
  }, []);

  const metricsById = useMemo(() => {
    const merged: Record<string, LiveAgentMetrics> = {};
    for (const [id, m] of Object.entries(baseMetrics.record)) {
      const flash = prefersReducedMotion ? null : (flashes[id] ?? null);
      merged[id] = flash ? { ...m, flash } : m;
    }
    return merged;
  }, [baseMetrics.record, flashes, prefersReducedMotion]);

  return {
    metricsById,
    liveRankedIds: baseMetrics.liveRankedIds,
    benchmarkLive: baseMetrics.benchmarkLive,
  };
}
