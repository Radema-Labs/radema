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
import { computeRaceTrackRunners } from '@/components/arena/ArenaRaceTrack';
import { buildLiveFormingCandle } from '@/components/arena/LiveCandleExecutionChart';
import {
  extractAgentBrain,
  extractAstFeatureLeaves,
  formatFeatureReading,
  synthesizePlainThought,
} from '@/lib/runtime/agent-brain';
import { formatSignedPct, formatSignedUsd } from '@/lib/format';
import {
  buildLiveRaceNarration,
  classifyMarketMood,
  computeMarketPulseSummary,
} from '@/lib/arena-clarity';
import { playArenaSound } from '@/lib/audio-fx';
import type { LiveAnchor, MarketSnapshotSummary, RecentCandle } from '@/lib/repo/types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';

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

function makePublicTestStrategy(params: {
  id: string;
  name: string;
  asset: AssetSymbol;
  origin: 'genesis' | 'symbolic' | 'llm' | 'user';
  netReturnPct: number;
  positions?: number[];
  equityCurve?: number[];
}): PublicScoredStrategy {
  const curve = params.equityCurve ?? [1.0, 1 + params.netReturnPct / 100];
  return {
    genome: {
      id: params.id,
      name: params.name,
      description: 'Test strategy',
      asset: params.asset,
      origin: params.origin,
      generation: params.origin === 'symbolic' || params.origin === 'llm' ? 3 : 0,
      dsl: params.origin === 'user' ? '/* SEALED */' : 'ema(6)',
      stopLossBps: 200,
      cooldownBars: 2,
      parentIds: [],
      createdAtMs: 1_700_000_000_000,
    },
    simulation: {
      equityCurve: curve,
      returns: curve.map(() => 0),
      positions: params.positions,
      timestamps: curve.map((_, idx) => 1_700_000_000_000 + idx * 60_000),
      netReturnPct: params.netReturnPct,
      grossReturnPct: params.netReturnPct,
      feeDragPct: 0,
      fundingPnlPct: 0,
      maxDrawdown: 0.01,
      activeBars: 15,
      totalTurnover: 2,
      realizedVol: 0.01,
      stopLossTriggers: 0,
    },
    epochSharpe: 1.8,
    annualizedSharpe: 4.5,
    tStat: 2.1,
    epochMmc: 0.5,
    annualizedMmc: 1.2,
    subWinPos: 3,
    subWindowPosRatio: 0.75,
    maxDrawdown: 0.01,
    returnStd: 0.005,
    passedMaxDrawdown: true,
    passedSubWindows: true,
    passedTStat: true,
    passedGate: true,
    uniqueness: 0.8,
    qualityScore: 2.0,
    pureSkillWeight: 0.1,
    stakeBackedWeight: 0.1,
    projectedPayoutWei: '0',
  };
}

describe('Arena Clarity Helpers (4-Market AI Pulse Radar, Narrator & Audio FX)', () => {
  it('classifies all 4 MarketMood volatility bands cleanly', () => {
    expect(classifyMarketMood(0.42)).toBe('Calm');
    expect(classifyMarketMood(0.84)).toBe('Calm');
    expect(classifyMarketMood(0.85)).toBe('Active');
    expect(classifyMarketMood(1.24)).toBe('Active');
    expect(classifyMarketMood(1.25)).toBe('Volatile');
    expect(classifyMarketMood(1.74)).toBe('Volatile');
    expect(classifyMarketMood(1.75)).toBe('Turbulent');
    expect(classifyMarketMood(3.1)).toBe('Turbulent');
    expect(classifyMarketMood(Number.NaN)).toBe('Calm');
  });

  it('computes 4-market consensus percentages summing to 100 and strictly excludes origin === user strategies', () => {
    const strategies: PublicScoredStrategy[] = [
      // HYPE: 2 UP, 1 DOWN, 0 FLAT (public) => 67% UP, 33% DOWN, 0% FLAT
      makePublicTestStrategy({ id: 'PUB-H1', name: 'HYPE Alpha', asset: 'HYPE', origin: 'genesis', netReturnPct: 1.2 }),
      makePublicTestStrategy({ id: 'PUB-H2', name: 'HYPE Beta', asset: 'HYPE', origin: 'symbolic', netReturnPct: 0.7, positions: [0.4] }),
      makePublicTestStrategy({ id: 'PUB-H3', name: 'HYPE Gamma', asset: 'HYPE', origin: 'llm', netReturnPct: -0.3 }),
      // BTC: 1 DOWN, 2 FLAT (public) => flat dominates => Waiting for setup
      makePublicTestStrategy({ id: 'PUB-B1', name: 'BTC Short', asset: 'BTC', origin: 'genesis', netReturnPct: 0.4 }),
      makePublicTestStrategy({ id: 'PUB-B2', name: 'BTC Flat 1', asset: 'BTC', origin: 'symbolic', netReturnPct: 0.0, positions: [0.01] }),
      makePublicTestStrategy({ id: 'PUB-B3', name: 'BTC Flat 2', asset: 'BTC', origin: 'symbolic', netReturnPct: 0.0, positions: [0] }),
      // ETH: 2 DOWN, 1 UP (public) => 67% DOWN
      makePublicTestStrategy({ id: 'PUB-E1', name: 'ETH Short 1', asset: 'ETH', origin: 'genesis', netReturnPct: 0.8 }),
      makePublicTestStrategy({ id: 'PUB-E2', name: 'ETH Short 2', asset: 'ETH', origin: 'symbolic', netReturnPct: 0.5, positions: [-0.8] }),
      makePublicTestStrategy({ id: 'PUB-E3', name: 'ETH Long 1', asset: 'ETH', origin: 'llm', netReturnPct: -0.2 }),
      // SOL: 0 public bots => all 0%, Waiting for setup
      // Sealed USER strategies that MUST be 100% excluded even if anchors/positions were somehow passed
      makePublicTestStrategy({ id: 'USR-SECRET-1', name: 'Secret HYPE Whale', asset: 'HYPE', origin: 'user', netReturnPct: 5.5, positions: [-1] }),
      makePublicTestStrategy({ id: 'USR-SECRET-2', name: 'Secret SOL Whale', asset: 'SOL', origin: 'user', netReturnPct: 4.2, positions: [1] }),
    ];

    const liveAnchors: Record<string, LiveAnchor> = {
      'PUB-H1': { strategyId: 'PUB-H1', asset: 'HYPE', lastClosePx: 25, livePosition: 1, positionWeight: 0.9, entryPx: 24.8, stopLossBps: 200, barsHeld: 3 },
      'PUB-H3': { strategyId: 'PUB-H3', asset: 'HYPE', lastClosePx: 25, livePosition: -1, positionWeight: -0.8, entryPx: 25.1, stopLossBps: 200, barsHeld: 2 },
      'PUB-B1': { strategyId: 'PUB-B1', asset: 'BTC', lastClosePx: 90_000, livePosition: -1, positionWeight: -0.7, entryPx: 90_200, stopLossBps: 200, barsHeld: 4 },
      'PUB-E1': { strategyId: 'PUB-E1', asset: 'ETH', lastClosePx: 3_200, livePosition: -1, positionWeight: -1, entryPx: 3_220, stopLossBps: 200, barsHeld: 5 },
      'PUB-E3': { strategyId: 'PUB-E3', asset: 'ETH', lastClosePx: 3_200, livePosition: 1, positionWeight: 0.6, entryPx: 3_190, stopLossBps: 200, barsHeld: 1 },
      'USR-SECRET-1': { strategyId: 'USR-SECRET-1', asset: 'HYPE', lastClosePx: 25, livePosition: -1, positionWeight: -1, entryPx: 25, stopLossBps: 200, barsHeld: 1 },
      'USR-SECRET-2': { strategyId: 'USR-SECRET-2', asset: 'SOL', lastClosePx: 180, livePosition: 1, positionWeight: 1, entryPx: 180, stopLossBps: 200, barsHeld: 1 },
    };

    const marketSnapshots: MarketSnapshotSummary[] = [
      { asset: 'HYPE', lastPrice: 25.2, windowStartPrice: 25.0, change30mPct: 0.8, hourlyFundingRate: 0.0001, volRatio: 1.45, barTimestampMs: 1_700_000_000_000 },
      { asset: 'BTC', lastPrice: 90_000, windowStartPrice: 90_050, change30mPct: -0.06, hourlyFundingRate: 0.0001, volRatio: 0.72, barTimestampMs: 1_700_000_000_000 },
      { asset: 'ETH', lastPrice: 3_180, windowStartPrice: 3_200, change30mPct: -0.63, hourlyFundingRate: 0.0001, volRatio: 1.05, barTimestampMs: 1_700_000_000_000 },
      { asset: 'SOL', lastPrice: 182, windowStartPrice: 180, change30mPct: 1.11, hourlyFundingRate: 0.0001, volRatio: 2.1, barTimestampMs: 1_700_000_000_000 },
    ];

    const pulse = computeMarketPulseSummary({
      strategies,
      marketSnapshots,
      mids: {
        HYPE: {
          asset: 'HYPE',
          price: 25.25,
          openPrice: 25.0,
          deltaPct: 1.0,
          flash: 'up',
          updatedAtMs: 1_700_000_010_000,
        },
      },
      liveAnchors,
    });

    expect(pulse).toHaveLength(ASSETS.length);
    const byAsset = Object.fromEntries(pulse.map((p) => [p.asset, p])) as Record<AssetSymbol, (typeof pulse)[number]>;

    // HYPE: live mid 25.25 vs windowStartPrice 25.0 => +1.00%; 3 public bots (user excluded!)
    expect(byAsset.HYPE.price).toBe(25.25);
    expect(byAsset.HYPE.change30mPct).toBeCloseTo(1.0, 5);
    expect(byAsset.HYPE.mood).toBe('Volatile');
    expect(byAsset.HYPE.totalBots).toBe(3);
    expect(byAsset.HYPE.upCount).toBe(2);
    expect(byAsset.HYPE.downCount).toBe(1);
    expect(byAsset.HYPE.flatCount).toBe(0);
    expect(byAsset.HYPE.upPct + byAsset.HYPE.downPct + byAsset.HYPE.flatPct).toBe(100);
    expect(byAsset.HYPE.dominantDirection).toBe('UP');
    expect(byAsset.HYPE.consensusLabel).toBe('67% UP ↑');

    // BTC: Calm mood, flat dominates => Waiting
    expect(byAsset.BTC.mood).toBe('Calm');
    expect(byAsset.BTC.totalBots).toBe(3);
    expect(byAsset.BTC.upPct + byAsset.BTC.downPct + byAsset.BTC.flatPct).toBe(100);
    expect(byAsset.BTC.dominantDirection).toBe('FLAT');
    expect(byAsset.BTC.consensusLabel).toBe('Waiting');

    // ETH: Active mood, 2 DOWN vs 1 UP => 67% DOWN ↓
    expect(byAsset.ETH.mood).toBe('Active');
    expect(byAsset.ETH.dominantDirection).toBe('DOWN');
    expect(byAsset.ETH.consensusLabel).toBe('67% DOWN ↓');

    // SOL: Turbulent mood, 0 public bots (user bot strictly ignored!)
    expect(byAsset.SOL.mood).toBe('Turbulent');
    expect(byAsset.SOL.totalBots).toBe(0);
    expect(byAsset.SOL.upPct).toBe(0);
    expect(byAsset.SOL.downPct).toBe(0);
    expect(byAsset.SOL.flatPct).toBe(0);
    expect(byAsset.SOL.consensusLabel).toBe('Waiting');
  });

  it('builds deterministic plain-English narration for live lead, flat market, replay mode, and excludes user strategies', () => {
    const curveLeader = Array.from({ length: 30 }, (_, i) => 1 + (i / 29) * 0.0142);
    const curveSecond = Array.from({ length: 30 }, (_, i) => 1 + (i / 29) * 0.0104);

    const strategies: PublicScoredStrategy[] = [
      makePublicTestStrategy({
        id: 'USR-TOP-SECRET',
        name: 'Private User Rocket',
        asset: 'HYPE',
        origin: 'user',
        netReturnPct: 9.5,
        equityCurve: Array.from({ length: 30 }, () => 1.095),
      }),
      makePublicTestStrategy({
        id: 'PUB-1',
        name: 'HYPE Crossover G3',
        asset: 'HYPE',
        origin: 'symbolic',
        netReturnPct: 1.42,
        equityCurve: curveLeader,
      }),
      makePublicTestStrategy({
        id: 'PUB-2',
        name: 'BTC Momentum G1',
        asset: 'BTC',
        origin: 'genesis',
        netReturnPct: 1.04,
        equityCurve: curveSecond,
      }),
    ];

    const liveAnchors: Record<string, LiveAnchor> = {
      'PUB-1': { strategyId: 'PUB-1', asset: 'HYPE', lastClosePx: 25, livePosition: 1, positionWeight: 1, entryPx: 24.7, stopLossBps: 200, barsHeld: 8 },
      'PUB-2': { strategyId: 'PUB-2', asset: 'BTC', lastClosePx: 90_000, livePosition: 0, positionWeight: 0, entryPx: 0, stopLossBps: 200, barsHeld: 0 },
      'USR-TOP-SECRET': { strategyId: 'USR-TOP-SECRET', asset: 'HYPE', lastClosePx: 25, livePosition: 1, positionWeight: 1, entryPx: 24, stopLossBps: 200, barsHeld: 5 },
    };

    const metricsById = {
      'USR-TOP-SECRET': computeLiveAgentMetrics({ strategyId: 'USR-TOP-SECRET', baseEquity: 1.095, liveAnchor: null, midPx: 25.2 }),
      'PUB-1': computeLiveAgentMetrics({ strategyId: 'PUB-1', baseEquity: 1.0142, liveAnchor: liveAnchors['PUB-1'], midPx: 25 }),
      'PUB-2': computeLiveAgentMetrics({ strategyId: 'PUB-2', baseEquity: 1.0104, liveAnchor: liveAnchors['PUB-2'], midPx: 90_000 }),
    };

    const pulse = computeMarketPulseSummary({
      strategies,
      marketSnapshots: [
        { asset: 'HYPE', lastPrice: 25.21, windowStartPrice: 25.0, change30mPct: 0.84, hourlyFundingRate: 0.0001, volRatio: 1.1, barTimestampMs: 1_700_000_000_000 },
        { asset: 'BTC', lastPrice: 90_000, windowStartPrice: 90_020, change30mPct: -0.02, hourlyFundingRate: 0.0001, volRatio: 0.7, barTimestampMs: 1_700_000_000_000 },
      ],
      liveAnchors,
    });

    // Live active lead narration: MUST skip USR-TOP-SECRET even though it is first in liveRankedIds
    const liveCall = buildLiveRaceNarration({
      activeAsset: 'HYPE',
      marketPulse: pulse,
      strategies,
      metricsById,
      liveRankedIds: ['USR-TOP-SECRET', 'PUB-1', 'PUB-2'],
      liveAnchors,
      remainingMs: 11 * 60_000,
    });
    expect(liveCall).not.toContain('Private User Rocket');
    expect(liveCall).toContain('HYPE is climbing +0.84% (30m)');
    expect(liveCall).toContain('#1 HYPE Crossover G3 is betting UP');
    expect(liveCall).toContain('+$142 on $10K');
    expect(liveCall).toContain('leading #2 by +$38.00');
    expect(liveCall).toContain('with 11m left');

    // Flat market narration when BTC is flat and bots on BTC are waiting
    const flatCall = buildLiveRaceNarration({
      activeAsset: 'BTC',
      marketPulse: pulse,
      strategies,
      metricsById,
      liveRankedIds: ['PUB-1', 'PUB-2'],
      liveAnchors,
      remainingMs: 6 * 60_000,
    });
    expect(flatCall).toContain('BTC is trading flat');
    expect(flatCall).toContain('Most AI bots are waiting in cash');
    expect(flatCall).toContain('with 6m left');

    // Deduplicate "waiting in cash" when both crowd and #1 leader are flat
    const flatLeaderCall = buildLiveRaceNarration({
      activeAsset: 'BTC',
      marketPulse: pulse,
      strategies,
      metricsById,
      liveRankedIds: ['PUB-2', 'PUB-1'],
      liveAnchors,
      remainingMs: 6 * 60_000,
    });
    expect(flatLeaderCall.match(/waiting in cash/g)?.length).toBe(1);
    expect(flatLeaderCall).toContain('holding flat');

    // Replay minute narration: strictly public bots only
    const replayCall = buildLiveRaceNarration({
      activeAsset: 'HYPE',
      marketPulse: pulse,
      strategies,
      metricsById,
      liveRankedIds: ['USR-TOP-SECRET', 'PUB-1', 'PUB-2'],
      replayMinute: 14,
      replayTotalMinutes: 30,
    });
    expect(replayCall).not.toContain('Private User Rocket');
    expect(replayCall).toContain('Replaying Minute 14 of 30');
    expect(replayCall).toContain('#1 HYPE Crossover G3');
  });

  it('safely no-ops playArenaSound in SSR/Node environments', () => {
    expect(() => playArenaSound('overtake', false)).not.toThrow();
    expect(() => playArenaSound('overtake', true)).not.toThrow();
    expect(() => playArenaSound('replayStart', true)).not.toThrow();
    expect(() => playArenaSound('replayEnd', true)).not.toThrow();
    expect(() => playArenaSound('tick', true)).not.toThrow();
  });
});

describe('computeRaceTrackRunners (Kinetic Live Race Track Solver)', () => {
  it('excludes sealed user strategies, caps at top 5, and anchors profitable bots right of $10K Start and losing bots left', () => {
    const strategies: PublicScoredStrategy[] = [
      makePublicTestStrategy({ id: 'USR-SEALED', name: 'Private Whale', asset: 'HYPE', origin: 'user', netReturnPct: 8.5 }),
      makePublicTestStrategy({ id: 'PUB-1', name: 'HYPE Alpha', asset: 'HYPE', origin: 'symbolic', netReturnPct: 1.4 }),
      makePublicTestStrategy({ id: 'PUB-2', name: 'BTC Beta', asset: 'BTC', origin: 'genesis', netReturnPct: 0.6 }),
      makePublicTestStrategy({ id: 'PUB-3', name: 'ETH Flat', asset: 'ETH', origin: 'llm', netReturnPct: 0.0 }),
      makePublicTestStrategy({ id: 'PUB-4', name: 'SOL Bear', asset: 'SOL', origin: 'genesis', netReturnPct: -0.45 }),
      makePublicTestStrategy({ id: 'PUB-5', name: 'HYPE Dip', asset: 'HYPE', origin: 'symbolic', netReturnPct: -0.9 }),
      makePublicTestStrategy({ id: 'PUB-6', name: 'BTC Sixth', asset: 'BTC', origin: 'genesis', netReturnPct: -1.2 }),
    ];

    const liveAnchors: Record<string, LiveAnchor> = {
      'PUB-1': { strategyId: 'PUB-1', asset: 'HYPE', lastClosePx: 25, livePosition: 1, positionWeight: 1, entryPx: 24.7, stopLossBps: 200, barsHeld: 5 },
      'PUB-4': { strategyId: 'PUB-4', asset: 'SOL', lastClosePx: 180, livePosition: -1, positionWeight: -0.8, entryPx: 181, stopLossBps: 200, barsHeld: 3 },
      'USR-SEALED': { strategyId: 'USR-SEALED', asset: 'HYPE', lastClosePx: 25, livePosition: 1, positionWeight: 1, entryPx: 23, stopLossBps: 200, barsHeld: 10 },
    };

    const metricsById = {
      'USR-SEALED': computeLiveAgentMetrics({ strategyId: 'USR-SEALED', baseEquity: 1.085, liveAnchor: null, midPx: 25 }),
      'PUB-1': computeLiveAgentMetrics({ strategyId: 'PUB-1', baseEquity: 1.014, liveAnchor: liveAnchors['PUB-1'], midPx: 25 }),
      'PUB-2': computeLiveAgentMetrics({ strategyId: 'PUB-2', baseEquity: 1.006, liveAnchor: null, midPx: 90_000 }),
      'PUB-3': computeLiveAgentMetrics({ strategyId: 'PUB-3', baseEquity: 1.0, liveAnchor: null, midPx: 3_200 }),
      'PUB-4': computeLiveAgentMetrics({ strategyId: 'PUB-4', baseEquity: 0.9955, liveAnchor: liveAnchors['PUB-4'], midPx: 180 }),
      'PUB-5': computeLiveAgentMetrics({ strategyId: 'PUB-5', baseEquity: 0.991, liveAnchor: null, midPx: 25 }),
      'PUB-6': computeLiveAgentMetrics({ strategyId: 'PUB-6', baseEquity: 0.988, liveAnchor: null, midPx: 90_000 }),
    };

    const model = computeRaceTrackRunners({
      strategies,
      metricsById,
      liveRankedIds: ['USR-SEALED', 'PUB-1', 'PUB-2', 'PUB-3', 'PUB-4', 'PUB-5', 'PUB-6'],
      liveAnchors,
    });

    expect(model.runners).toHaveLength(5);
    expect(model.runners.some((r) => r.id === 'USR-SEALED')).toBe(false);
    expect(model.leaderId).toBe('PUB-1');
    expect(model.runners.map((r) => r.id)).toEqual(['PUB-1', 'PUB-2', 'PUB-3', 'PUB-4', 'PUB-5']);

    // Geometry invariants around $10,000 start line
    const [r1, r2, r3, r4, r5] = model.runners;
    expect(r1!.trackPct).toBeGreaterThan(r2!.trackPct);
    expect(r2!.trackPct).toBeGreaterThan(model.startLinePct);
    expect(r3!.trackPct).toBeCloseTo(model.startLinePct, 5);
    expect(r4!.trackPct).toBeLessThan(model.startLinePct);
    expect(r5!.trackPct).toBeLessThan(r4!.trackPct);
    expect(r1!.gapFromLeaderUsd).toBe(0);
    expect(r2!.gapFromLeaderUsd).toBeLessThan(0);
    expect(r1!.livePosition).toBe(1);
    expect(r4!.livePosition).toBe(-1);

    // Asset focus filter isolates only matching public bots
    const hypeOnly = computeRaceTrackRunners({
      strategies,
      metricsById,
      liveRankedIds: ['USR-SEALED', 'PUB-1', 'PUB-2', 'PUB-5'],
      focusAsset: 'HYPE',
    });
    expect(hypeOnly.runners.map((r) => r.id)).toEqual(['PUB-1', 'PUB-5']);
  });

  it('re-ranks bots accurately by replay minute equity and resolves replay bar positions', () => {
    // Bot A starts behind at minute 1 (-0.4%) then overtakes by minute 3 (+1.0%)
    // Bot B starts ahead at minute 1 (+0.8%) then fades by minute 3 (+0.1%)
    const botA = makePublicTestStrategy({
      id: 'BOT-A',
      name: 'Late Surge',
      asset: 'HYPE',
      origin: 'symbolic',
      netReturnPct: 1.0,
      equityCurve: [1.0, 0.996, 1.003, 1.01],
      positions: [0, -0.8, 0.9, 1.0],
    });
    const botB = makePublicTestStrategy({
      id: 'BOT-B',
      name: 'Early Rabbit',
      asset: 'ETH',
      origin: 'genesis',
      netReturnPct: 0.1,
      equityCurve: [1.0, 1.008, 1.004, 1.001],
      positions: [0, 0.7, -0.5, 0],
    });

    const atMin1 = computeRaceTrackRunners({
      strategies: [botA, botB],
      metricsById: {},
      liveRankedIds: ['BOT-A', 'BOT-B'],
      replayBarIdx: 1,
    });
    expect(atMin1.leaderId).toBe('BOT-B');
    expect(atMin1.runners[0]!.pct).toBeCloseTo(0.8, 5);
    expect(atMin1.runners[0]!.livePosition).toBe(1);
    expect(atMin1.runners[1]!.id).toBe('BOT-A');
    expect(atMin1.runners[1]!.pct).toBeCloseTo(-0.4, 5);
    expect(atMin1.runners[1]!.livePosition).toBe(-1);
    expect(atMin1.runners[0]!.trackPct).toBeGreaterThan(atMin1.startLinePct);
    expect(atMin1.runners[1]!.trackPct).toBeLessThan(atMin1.startLinePct);

    const atMin3 = computeRaceTrackRunners({
      strategies: [botA, botB],
      metricsById: {},
      liveRankedIds: ['BOT-A', 'BOT-B'],
      replayBarIdx: 3,
    });
    expect(atMin3.leaderId).toBe('BOT-A');
    expect(atMin3.runners[0]!.livePosition).toBe(1);
    expect(atMin3.runners[1]!.livePosition).toBe(0);
  });

  it('deduplicates functionally identical same-asset tied clones so distinct strategies fill the 5 lanes', () => {
    const strategies: PublicScoredStrategy[] = [
      makePublicTestStrategy({ id: 'HYPE-CLONE-1', name: 'HYPE Alpha', asset: 'HYPE', origin: 'symbolic', netReturnPct: 0.998 }),
      makePublicTestStrategy({ id: 'HYPE-CLONE-2', name: 'HYPE Clone B', asset: 'HYPE', origin: 'symbolic', netReturnPct: 0.998 }),
      makePublicTestStrategy({ id: 'HYPE-CLONE-3', name: 'HYPE Clone C', asset: 'HYPE', origin: 'symbolic', netReturnPct: 0.998 }),
      makePublicTestStrategy({ id: 'HYPE-ALT', name: 'HYPE Lookback', asset: 'HYPE', origin: 'symbolic', netReturnPct: 0.761 }),
      makePublicTestStrategy({ id: 'SOL-1', name: 'SOL Reversal', asset: 'SOL', origin: 'genesis', netReturnPct: -0.028 }),
      makePublicTestStrategy({ id: 'BTC-1', name: 'BTC Vol-Regime', asset: 'BTC', origin: 'genesis', netReturnPct: -0.091 }),
      makePublicTestStrategy({ id: 'ETH-1', name: 'ETH Scalper', asset: 'ETH', origin: 'genesis', netReturnPct: -0.479 }),
    ];

    const model = computeRaceTrackRunners({
      strategies,
      metricsById: {},
      liveRankedIds: strategies.map((s) => s.genome.id),
    });

    expect(model.runners.map((r) => r.id)).toEqual([
      'HYPE-CLONE-1',
      'HYPE-ALT',
      'SOL-1',
      'BTC-1',
      'ETH-1',
    ]);
  });
});
