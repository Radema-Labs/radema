import { describe, expect, it } from 'vitest';
import {
  BASE_NOTIONAL_USD,
  computeBenchmarkLiveEquity,
  computeLiveAgentMetrics,
} from '@/lib/hooks/useLiveArenaMetrics';
import { resolveCalloutYPositions } from '@/components/arena/EquityCurveChart';
import { formatSignedPct, formatSignedUsd } from '@/lib/format';
import type { LiveAnchor } from '@/lib/repo/types';

describe('computeLiveAgentMetrics (Real-Time Tick-by-Tick MtM)', () => {
  it('computes positive live MtM delta, unrealized PnL, and stop buffer for an active LONG position', () => {
    const result = computeLiveAgentMetrics({
      strategyId: 'GEN-001',
      baseEquity: 1.02,
      liveAnchor: {
        strategyId: 'GEN-001',
        asset: 'HYPE',
        lastClosePx: 25.0,
        livePosition: 1,
        positionWeight: 1,
        entryPx: 24.5,
        stopLossBps: 200, // 2% stop => 24.5 * 0.98 = 24.01
        barsHeld: 5,
      },
      midPx: 25.5, // +2% above lastClosePx
    });

    expect(result.hasLiveAnchor).toBe(true);
    expect(result.livePosition).toBe(1);
    expect(result.positionWeight).toBe(1);
    expect(result.liveEquity).toBeCloseTo(1.02 * 1.02, 6);
    expect(result.liveReturnPct).toBeCloseTo((1.02 * 1.02 - 1) * 100, 6);
    expect(result.liveDollarValue).toBeCloseTo(BASE_NOTIONAL_USD * 1.02 * 1.02, 4);
    expect(result.liveDollarPnl).toBeCloseTo(BASE_NOTIONAL_USD * (1.02 * 1.02 - 1), 4);
    expect(result.unrealizedPct).toBeCloseTo(((25.5 - 24.5) / 24.5) * 100, 6);
    expect(result.unrealizedDollar).toBeCloseTo(((25.5 - 24.5) / 24.5) * BASE_NOTIONAL_USD, 4);
    expect(result.stopPrice).toBeCloseTo(24.01, 6);
    expect(result.stopBufferPct).toBe(100); // In profit above entry => clamped at 100%
  });

  it('computes inverse MtM gain and partial stop-loss buffer for an active SHORT position', () => {
    // Entry 100, stop 200 bps => stopPrice = 102
    // Current mid = 101 => halfway to stop => 50% buffer remaining
    const result = computeLiveAgentMetrics({
      strategyId: 'GEN-003',
      baseEquity: 1.0,
      liveAnchor: {
        strategyId: 'GEN-003',
        asset: 'BTC',
        lastClosePx: 100,
        livePosition: -1,
        positionWeight: -1,
        entryPx: 100,
        stopLossBps: 200,
        barsHeld: 3,
      },
      midPx: 101,
    });

    expect(result.liveEquity).toBeCloseTo(0.99, 6);
    expect(result.liveReturnPct).toBeCloseTo(-1, 6);
    expect(result.liveDollarPnl).toBeCloseTo(-100, 4);
    expect(result.unrealizedPct).toBeCloseTo(-1, 6);
    expect(result.unrealizedDollar).toBeCloseTo(-100, 4);
    expect(result.stopPrice).toBeCloseTo(102, 6);
    expect(result.stopBufferPct).toBeCloseTo(50, 6);

    // Profitable SHORT move: mid = 98 (+2% gain)
    const profitShort = computeLiveAgentMetrics({
      strategyId: 'GEN-003',
      baseEquity: 1.01,
      liveAnchor: {
        strategyId: 'GEN-003',
        asset: 'BTC',
        lastClosePx: 100,
        livePosition: -1,
        positionWeight: -1,
        entryPx: 100,
        stopLossBps: 200,
        barsHeld: 4,
      },
      midPx: 98,
    });
    expect(profitShort.liveEquity).toBeCloseTo(1.01 * 1.02, 6);
    expect(profitShort.unrealizedPct).toBeCloseTo(2, 6);
    expect(profitShort.stopBufferPct).toBe(100);
  });

  it('scales tick delta and unrealized PnL by continuous fractional positionWeight (0.25 and -0.40)', () => {
    const partialLong = computeLiveAgentMetrics({
      strategyId: 'GEN-005',
      baseEquity: 1.0,
      liveAnchor: {
        strategyId: 'GEN-005',
        asset: 'ETH',
        lastClosePx: 100,
        livePosition: 1,
        positionWeight: 0.25,
        entryPx: 100,
        stopLossBps: 200,
        barsHeld: 2,
      },
      midPx: 104, // +4% underlying => +1% at 0.25 weight
    });

    expect(partialLong.positionWeight).toBe(0.25);
    expect(partialLong.liveEquity).toBeCloseTo(1.01, 6);
    expect(partialLong.unrealizedPct).toBeCloseTo(1.0, 6);
    expect(partialLong.unrealizedDollar).toBeCloseTo(100, 4);

    // Fresh bar-close flip (entryPx === lastClosePx, barsHeld === 0) with -0.40 short weight
    const freshFlipShort = computeLiveAgentMetrics({
      strategyId: 'GEN-006',
      baseEquity: 1.05,
      liveAnchor: {
        strategyId: 'GEN-006',
        asset: 'SOL',
        lastClosePx: 200,
        livePosition: -1,
        positionWeight: -0.4,
        entryPx: 200,
        stopLossBps: 300,
        barsHeld: 0,
      },
      midPx: 190, // -5% underlying => +2% at -0.40 weight
    });

    expect(freshFlipShort.positionWeight).toBe(-0.4);
    expect(freshFlipShort.entryPx).toBe(200);
    expect(freshFlipShort.barsHeld).toBe(0);
    expect(freshFlipShort.liveEquity).toBeCloseTo(1.05 * 1.02, 6);
    expect(freshFlipShort.unrealizedPct).toBeCloseTo(2.0, 6);
    expect(freshFlipShort.unrealizedDollar).toBeCloseTo(200, 4);

    // Legacy snapshot fallback when positionWeight is undefined
    const legacyAnchor = {
      strategyId: 'LEGACY-1',
      asset: 'HYPE',
      lastClosePx: 50,
      livePosition: 1,
      entryPx: 50,
      stopLossBps: 200,
      barsHeld: 1,
    } as unknown as LiveAnchor;
    const legacyRes = computeLiveAgentMetrics({
      strategyId: 'LEGACY-1',
      baseEquity: 1,
      liveAnchor: legacyAnchor,
      midPx: 51,
    });
    expect(legacyRes.positionWeight).toBe(1);
    expect(legacyRes.unrealizedPct).toBeCloseTo(2.0, 6);
  });

  it('clamps stopBufferPct to 0 when stop-loss is breached and floors liveEquity at 0.01', () => {
    const breached = computeLiveAgentMetrics({
      strategyId: 'GEN-002',
      baseEquity: 0.5,
      liveAnchor: {
        strategyId: 'GEN-002',
        asset: 'SOL',
        lastClosePx: 100,
        livePosition: 1,
        positionWeight: 1,
        entryPx: 100,
        stopLossBps: 300, // stop = 97
        barsHeld: 2,
      },
      midPx: 1, // -99% crash
    });

    expect(breached.liveEquity).toBe(0.01);
    expect(breached.stopBufferPct).toBe(0);
  });

  it('returns null stopPrice when stopLossBps === 10_000 and guards against NaN/Infinity inputs', () => {
    const fullStop = computeLiveAgentMetrics({
      strategyId: 'GEN-STOP100',
      baseEquity: 1.0,
      liveAnchor: {
        strategyId: 'GEN-STOP100',
        asset: 'HYPE',
        lastClosePx: 25,
        livePosition: 1,
        positionWeight: 0.5,
        entryPx: 25,
        stopLossBps: 10_000,
        barsHeld: 1,
      },
      midPx: 26,
    });
    expect(fullStop.stopPrice).toBeNull();
    expect(fullStop.stopBufferPct).toBeNull();

    const nonFinite = computeLiveAgentMetrics({
      strategyId: 'GEN-NAN',
      baseEquity: Number.NaN,
      liveAnchor: {
        strategyId: 'GEN-NAN',
        asset: 'HYPE',
        lastClosePx: Number.POSITIVE_INFINITY,
        livePosition: 1,
        positionWeight: Number.NaN,
        entryPx: Number.NaN,
        stopLossBps: Number.POSITIVE_INFINITY,
        barsHeld: Number.NaN,
      },
      midPx: Number.POSITIVE_INFINITY,
    });
    expect(Number.isFinite(nonFinite.liveEquity)).toBe(true);
    expect(Number.isFinite(nonFinite.liveReturnPct)).toBe(true);
    expect(Number.isFinite(nonFinite.unrealizedPct)).toBe(true);
    expect(Number.isFinite(nonFinite.unrealizedDollar)).toBe(true);
    expect(nonFinite.stopPrice).toBeNull();
    expect(nonFinite.stopBufferPct).toBeNull();

    expect(
      computeBenchmarkLiveEquity(
        { asset: 'HYPE', initialClosePx: Number.NaN, lastClosePx: 25 },
        26,
      ),
    ).toBeNull();
    expect(
      computeBenchmarkLiveEquity(
        { asset: 'HYPE', initialClosePx: 25, lastClosePx: Number.POSITIVE_INFINITY },
        Number.NaN,
      ),
    ).toBeNull();
  });

  it('keeps baseEquity unchanged with zero unrealized PnL when flat or anchor missing', () => {
    const flat = computeLiveAgentMetrics({
      strategyId: 'GEN-004',
      baseEquity: 1.015,
      liveAnchor: {
        strategyId: 'GEN-004',
        asset: 'HYPE',
        lastClosePx: 30,
        livePosition: 0,
        positionWeight: 0,
        entryPx: 0,
        stopLossBps: 300,
        barsHeld: 0,
      },
      midPx: 33,
    });
    expect(flat.liveEquity).toBe(1.015);
    expect(flat.unrealizedPct).toBe(0);
    expect(flat.unrealizedDollar).toBe(0);
    expect(flat.stopPrice).toBeNull();
    expect(flat.stopBufferPct).toBeNull();

    const lockedUser = computeLiveAgentMetrics({
      strategyId: 'USR-E1-TEST',
      baseEquity: 1.03,
      liveAnchor: null,
      midPx: 35,
    });
    expect(lockedUser.hasLiveAnchor).toBe(false);
    expect(lockedUser.liveEquity).toBe(1.03);
    expect(lockedUser.liveDollarValue).toBeCloseTo(10_300, 4);
    expect(lockedUser.unrealizedPct).toBe(0);
    expect(lockedUser.unrealizedDollar).toBe(0);
  });

  it('computes live HYPE benchmark equity from benchmarkAnchor and live HYPE mid', () => {
    const live = computeBenchmarkLiveEquity(
      { asset: 'HYPE', initialClosePx: 25, lastClosePx: 25.5 },
      26.0,
    );
    expect(live).not.toBeNull();
    expect(live?.equity).toBeCloseTo(1.04, 6);
    expect(live?.returnPct).toBeCloseTo(4.0, 6);
    expect(live?.dollarValue).toBeCloseTo(10_400, 4);
    expect(live?.dollarPnl).toBeCloseTo(400, 4);

    // Falls back to lastClosePx before WS ticks arrive
    const fallback = computeBenchmarkLiveEquity(
      { asset: 'HYPE', initialClosePx: 25, lastClosePx: 25.5 },
      null,
    );
    expect(fallback?.equity).toBeCloseTo(1.02, 6);
    expect(computeBenchmarkLiveEquity(null, 26)).toBeNull();
  });

  it('resolves clustered right-edge chart callout pills with zero overlap and guards non-finite targets', () => {
    const resolved = resolveCalloutYPositions(
      [
        { id: 'A', targetY: 120 },
        { id: 'B', targetY: 122 },
        { id: 'C', targetY: Number.NaN },
        { id: 'D', targetY: Number.POSITIVE_INFINITY },
      ],
      34,
      272,
      30,
    );

    const ys = Object.values(resolved).sort((a, b) => a - b);
    expect(ys).toHaveLength(4);
    for (const y of ys) {
      expect(Number.isFinite(y)).toBe(true);
      expect(y).toBeGreaterThanOrEqual(34);
      expect(y).toBeLessThanOrEqual(272);
    }
    for (let i = 1; i < ys.length; i += 1) {
      expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(29.99);
    }
  });

  it('formats zero and sub-cent negative values cleanly as $0.00 consistent with formatSignedPct', () => {
    expect(formatSignedUsd(0)).toBe('$0.00');
    expect(formatSignedUsd(-0)).toBe('$0.00');
    expect(formatSignedUsd(-0.001)).toBe('$0.00');
    expect(formatSignedUsd(0.001, 2)).toBe('$0.00');
    expect(formatSignedUsd(0, 0)).toBe('$0');
    expect(formatSignedUsd(-0.2, 0)).toBe('$0');
    expect(formatSignedUsd(12.34, 2)).toBe('+$12.34');
    expect(formatSignedUsd(-12.34, 2)).toBe('-$12.34');
    expect(formatSignedPct(0)).toBe('0.00%');
    expect(formatSignedPct(-0.001)).toBe('0.00%');
  });
});
