import { describe, expect, it } from 'vitest';
import {
  ASSETS,
  BAR_MS,
  EPOCH_BARS,
  evaluateStrategy,
  GENESIS_GENOMES,
  HOUR_MS,
  parseRademaDSL,
  scoreEpochStrategies,
  type AlignedMarketBundle,
  type AssetSymbol,
  type Candle5m,
  type StrategyGenome,
} from '@radema/engine';
import {
  BASE_NOTIONAL_USD,
  computeBenchmarkLiveEquity,
  computeLiveAgentMetrics,
} from '@/lib/hooks/useLiveArenaMetrics';
import { resolveCalloutYPositions } from '@/components/arena/EquityCurveChart';
import { buildLiveFormingCandle } from '@/components/arena/LiveCandleExecutionChart';
import {
  extractAgentBrain,
  extractAstFeatureLeaves,
  formatFeatureReading,
  synthesizePlainThought,
} from '@/lib/runtime/agent-brain';
import { formatSignedPct, formatSignedUsd } from '@/lib/format';
import type { LiveAnchor, RecentCandle } from '@/lib/repo/types';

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

function buildSyntheticBundle(): AlignedMarketBundle {
  const warmup = 90;
  const total = warmup + EPOCH_BARS;
  const evalEndMs = Date.UTC(2026, 6, 1, 12, 0, 0);
  const evalStartMs = evalEndMs - EPOCH_BARS * BAR_MS;
  const firstBarMs = evalStartMs - warmup * BAR_MS;

  const series = {} as AlignedMarketBundle['series'];
  for (const asset of ASSETS) {
    const basePx = asset === 'BTC' ? 90_000 : asset === 'ETH' ? 3_200 : asset === 'SOL' ? 180 : 28;
    const candles: Candle5m[] = [];
    let px = basePx;
    for (let i = 0; i < total; i += 1) {
      const t = firstBarMs + i * BAR_MS;
      const drift = Math.sin(i * 0.21 + asset.charCodeAt(0)) * 0.004 + 0.0004;
      const o = px;
      const c = Math.max(0.1, o * (1 + drift));
      candles.push({
        t,
        T: t + BAR_MS - 1,
        o,
        h: Math.max(o, c) * 1.0025,
        l: Math.min(o, c) * 0.9975,
        c,
        v: 1200 + (i % 11) * 90,
      });
      px = c;
    }

    const fundingGridStartMs = Math.floor(firstBarMs / HOUR_MS) * HOUR_MS - 30 * HOUR_MS;
    const fundingCount = 48;
    const fundingRates = new Float64Array(fundingCount);
    const fundingPremiums = new Float64Array(fundingCount);
    const hourlyFunding = [];
    for (let h = 0; h < fundingCount; h += 1) {
      const rate = 0.00015 * Math.cos(h * 0.3 + asset.charCodeAt(0));
      const premium = rate * 0.8;
      fundingRates[h] = rate;
      fundingPremiums[h] = premium;
      hourlyFunding.push({ time: fundingGridStartMs + h * HOUR_MS, fundingRate: rate, premium });
    }

    series[asset as AssetSymbol] = {
      asset,
      candles,
      fundingByBar: candles.map(() => 0.0001),
      hourlyFunding,
      fundingRates,
      fundingPremiums,
      fundingGridStartMs,
      evalStartIndex: warmup,
      evalBars: EPOCH_BARS,
    };
  }

  return {
    fetchedAtMs: evalEndMs,
    cutoffMs: evalEndMs,
    evalStartMs,
    evalEndMs,
    series,
  };
}

describe('buildLiveFormingCandle (Live 31st Candle Wick Tracking)', () => {
  const closed: RecentCandle[] = [
    { t: 1_700_000_000_000, o: 25.0, h: 25.4, l: 24.8, c: 25.2, v: 500 },
    { t: 1_700_000_060_000, o: 25.2, h: 25.6, l: 25.1, c: 25.5, v: 620 },
  ];

  it('expands high and low wicks across live ticks on the same minute bar', () => {
    const tick1 = buildLiveFormingCandle(closed, 25.8, null);
    expect(tick1.candle).toEqual({
      t: 1_700_000_120_000,
      o: 25.5,
      h: 25.8,
      l: 25.5,
      c: 25.8,
      v: 0,
    });
    expect(tick1.nextExtremes).toEqual({
      baseBarTimestampMs: 1_700_000_060_000,
      high: 25.8,
      low: 25.5,
    });

    // Price pulls back below open -> keeps high at 25.8 and stretches low down to 25.3
    const tick2 = buildLiveFormingCandle(closed, 25.3, tick1.nextExtremes);
    expect(tick2.candle?.o).toBe(25.5);
    expect(tick2.candle?.h).toBe(25.8);
    expect(tick2.candle?.l).toBe(25.3);
    expect(tick2.candle?.c).toBe(25.3);
  });

  it('resets tracked extremes cleanly when a new closed bar timestamp arrives', () => {
    const prevExtremes = {
      baseBarTimestampMs: 1_700_000_060_000,
      high: 29.0,
      low: 21.0,
    };
    const rolledClosed: RecentCandle[] = [
      ...closed,
      { t: 1_700_000_120_000, o: 25.5, h: 25.7, l: 25.4, c: 25.6, v: 700 },
    ];

    const fresh = buildLiveFormingCandle(rolledClosed, 25.65, prevExtremes);
    expect(fresh.candle).toEqual({
      t: 1_700_000_180_000,
      o: 25.6,
      h: 25.65,
      l: 25.6,
      c: 25.65,
      v: 0,
    });
    expect(fresh.nextExtremes?.baseBarTimestampMs).toBe(1_700_000_120_000);
  });

  it('safely handles empty candles and invalid/non-finite mid prices', () => {
    expect(buildLiveFormingCandle([], 25.5, null)).toEqual({
      candle: null,
      nextExtremes: null,
    });
    expect(buildLiveFormingCandle(closed, Number.NaN, null).candle).toBeNull();
    expect(buildLiveFormingCandle(closed, -5, null).candle).toBeNull();
    expect(
      buildLiveFormingCandle(
        [{ t: Number.NaN, o: 1, h: 1, l: 1, c: 0, v: 0 }],
        25.5,
        null,
      ),
    ).toEqual({ candle: null, nextExtremes: null });
  });
});

describe('extractAgentBrain (Real AST Feature Extraction & X-Ray Telemetry)', () => {
  it('deduplicates repeated AST feature leaves across complex expressions including DSL v2 nodes', () => {
    const dsl =
      'ntz(if_gt(efficiency(18), 0.35, (-0.8 * basis_z(24) - 0.5 * vwap_z(24)) + (wick_skew(12) + lead_ret(BTC, 5)), (basis() + basis_z(24)) + (ema(18) + beta_spread(BTC, 24) + funding())), 0.12)';
    const { ast } = parseRademaDSL(dsl);
    const leaves = extractAstFeatureLeaves(ast);
    expect(leaves).toHaveLength(9);

    const basisReading = formatFeatureReading({ kind: 'basis' }, 4.25);
    expect(basisReading.displayValue).toBe('+4.25 bps');
    const effReading = formatFeatureReading({ kind: 'feat1n', fn: 'efficiency', n: 18 }, 0.62);
    expect(effReading.displayValue).toBe('62%');
    const leadReading = formatFeatureReading({ kind: 'lead_ret', refAsset: 'BTC', n: 5 }, 0.012);
    expect(leadReading.displayValue).toBe('+1.20%');
  });

  it('normalizes feature readings to [-1, 1] and synthesizes deterministic plainThought', () => {
    const fundingZ = formatFeatureReading({ kind: 'feat1n', fn: 'funding_z', n: 24 }, 2.1);
    expect(fundingZ.normalized).toBeGreaterThan(0);
    expect(fundingZ.normalized).toBeLessThanOrEqual(1);
    expect(fundingZ.displayValue).toBe('+2.10σ');
    expect(fundingZ.polarity).toBe('bullish');

    const pressure = formatFeatureReading({ kind: 'feat1n', fn: 'pressure', n: 6 }, -0.68);
    expect(pressure.normalized).toBeCloseTo(-0.68, 6);
    expect(pressure.polarity).toBe('bearish');

    const thoughtShort = synthesizePlainThought({
      asset: 'HYPE',
      inputs: [fundingZ, pressure],
      conviction: -0.42,
      livePosition: -1,
      stopLossBps: 225,
    });
    expect(thoughtShort).toContain('HYPE');
    expect(thoughtShort).toContain('42% SHORT');
    expect(thoughtShort).toContain('2.3% stop');
    expect(thoughtShort).toContain('+2.10σ');

    const thoughtFlat = synthesizePlainThought({
      asset: 'SOL',
      inputs: [],
      conviction: 0,
      livePosition: 0,
      stopLossBps: 250,
    });
    expect(thoughtFlat).toContain('SOL');
    expect(thoughtFlat).toContain('FLAT');
  });

  it('extracts full real AgentBrainSnapshot for protocol AI and returns null for user strategies', () => {
    const bundle = buildSyntheticBundle();
    const genesis = GENESIS_GENOMES[0]!;
    const { ast } = parseRademaDSL(genesis.dsl);
    const sim = evaluateStrategy({
      ast,
      asset: genesis.asset,
      stopLossBps: genesis.stopLossBps,
      cooldownBars: genesis.cooldownBars,
      bundle,
      evalBars: EPOCH_BARS,
    });
    const [scoredProto] = scoreEpochStrategies([{ genome: genesis, simulation: sim }]);
    expect(scoredProto).toBeDefined();

    const brain = extractAgentBrain({ item: scoredProto!, bundle });
    expect(brain).not.toBeNull();
    expect(brain?.strategyId).toBe(genesis.id);
    expect(brain?.asset).toBe(genesis.asset);
    expect(brain?.inputs.length).toBeGreaterThan(0);
    expect(brain?.inputs.length).toBeLessThanOrEqual(5);
    for (const reading of brain!.inputs) {
      expect(Number.isFinite(reading.rawValue)).toBe(true);
      expect(reading.normalized).toBeGreaterThanOrEqual(-1);
      expect(reading.normalized).toBeLessThanOrEqual(1);
    }
    expect(brain?.plainThought.length).toBeGreaterThan(15);

    // Security invariant: user-origin strategy MUST always return null
    const userGenome: StrategyGenome = {
      ...genesis,
      id: 'USR-PRIVATE-1',
      origin: 'user',
    };
    const [scoredUser] = scoreEpochStrategies([{ genome: userGenome, simulation: sim }]);
    expect(extractAgentBrain({ item: scoredUser!, bundle })).toBeNull();
  });
});
