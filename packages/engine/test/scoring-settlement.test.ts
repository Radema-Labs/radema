import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, keccak256 } from 'viem';
import type { SimulationResult, StrategyGenome } from '../src/types.js';
import { GENESIS_GENOMES } from '../src/dsl/genesis.js';
import {
  ANNUALIZED_BARS,
  MAX_ALLOWED_DRAWDOWN,
  MIN_ACTIVE_BARS,
  MIN_MEAN_ABS_POSITION,
  MIN_REBALANCE_BARS,
  MIN_SUB_WINDOWS_POSITIVE,
  MIN_T_STAT,
  scoreEpochStrategies,
  type EpochScoringInput,
} from '../src/scoring/metrics.js';
import {
  BAR_MS,
  WARMUP_BARS,
  alignCandlesAndFunding,
} from '../src/market/hypercore.js';
import { evaluateStrategy } from '../src/eval/simulator.js';
import { parseRademaDSL } from '../src/dsl/parser.js';
import { ASSETS, type AlignedAssetSeries, type AlignedMarketBundle, type AssetSymbol } from '../src/types.js';
import {
  ARENA_SPLIT_DENOM,
  EPOCH_RELEASE_BPS,
  buildEpochMerkleTree,
  settleEpoch,
  verifyEpochMerkleProof,
  type StakerWeightInput,
} from '../src/scoring/settlement.js';

const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as const;
const SAMPLE_BLOCK_HASH =
  '0x8a35acfbc15ff81a39ae7d344fd709f28e8600b4aa8c65c6b64bfe7fe36bd19b' as const;
const ALT_BLOCK_HASH =
  '0x4f91b20e98c1c3e2a17f55a0e9234f24b7c09e1123456789abcdef0123456789' as const;

function makeAddr(n: number): `0x${string}` {
  return `0x${n.toString(16).padStart(40, '0')}`;
}

function makeGenome(overrides: Partial<StrategyGenome> & { id: string }): StrategyGenome {
  return {
    id: overrides.id,
    name: overrides.name ?? overrides.id,
    description: overrides.description ?? 'Synthetic test strategy',
    asset: overrides.asset ?? 'HYPE',
    dsl: overrides.dsl ?? 'tanh(ret(12))',
    stopLossBps: overrides.stopLossBps ?? 300,
    cooldownBars: overrides.cooldownBars ?? 4,
    origin: overrides.origin ?? 'user',
    generation: overrides.generation ?? 1,
    parentIds: overrides.parentIds ?? [],
    wallet: overrides.wallet,
    commitmentHash: overrides.commitmentHash,
  };
}

function makeSimulation(
  returns: number[],
  overrides?: Partial<
    Pick<
      SimulationResult,
      | 'activeBars'
      | 'totalTurnover'
      | 'lastSignal'
      | 'positions'
      | 'meanAbsPosition'
      | 'rebalanceBars'
      | 'normalizedMaxDrawdown'
    >
  >,
): SimulationResult {
  const equityCurve: number[] = [];
  let eq = 1;
  let peak = 1;
  let mdd = 0;
  for (const r of returns) {
    eq = Math.max(0, eq * (1 + r));
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? 1 - eq / peak : 0;
    if (dd > mdd) mdd = dd;
    equityCurve.push(eq);
  }
  const mean = returns.reduce((a, b) => a + b, 0) / Math.max(1, returns.length);
  const variance =
    returns.reduce((acc, r) => acc + (r - mean) * (r - mean), 0) / Math.max(1, returns.length);
  const activeBars = overrides?.activeBars ?? returns.length;
  const positions =
    overrides?.positions ??
    (activeBars > 0
      ? returns.map((_, i) => (i % 2 === 0 ? 0.5 : 0.6))
      : returns.map(() => 0));

  return {
    returns,
    positions,
    equityCurve,
    timestamps: returns.map((_, i) => 1_700_000_000_000 + i * 60_000),
    activeBars,
    totalTurnover: overrides?.totalTurnover ?? 2.4,
    netReturnPct: (eq - 1) * 100,
    grossReturnPct: (eq - 1) * 100,
    feeDragPct: 0,
    fundingPnlPct: 0,
    maxDrawdown: mdd,
    meanAbsPosition: overrides?.meanAbsPosition,
    rebalanceBars: overrides?.rebalanceBars,
    normalizedMaxDrawdown: overrides?.normalizedMaxDrawdown,
    realizedVol: Math.sqrt(variance),
    stopLossTriggers: 0,
    lastSignal: overrides?.lastSignal ?? 0.5,
  };
}

/**
 * Constructs a 30-bar (30m x 1m) return vector with exact target sample t-stat and sample std,
 * guaranteed positive compounded return in all 4 quarters and low MDD.
 */
function buildSeriesWithTStat(targetTStat: number, targetStd: number, phase = 0): number[] {
  const T = 30;
  // Create a zero-mean oscillating unit vector with balanced quarters
  const osc: number[] = [];
  for (let k = 0; k < T; k += 1) {
    osc.push(Math.sin(((k + phase) * 2 * Math.PI) / 3));
  }
  const oscMean = osc.reduce((a, b) => a + b, 0) / T;
  const centered = osc.map((x) => x - oscMean);
  const sampleVar = centered.reduce((acc, x) => acc + x * x, 0) / (T - 1);
  const scale = targetStd / Math.sqrt(sampleVar);
  const desiredMean = (targetTStat * targetStd) / Math.sqrt(T);
  return centered.map((x) => desiredMean + x * scale);
}

describe('OOS Quant Scorer (metrics.ts)', () => {
  it('differentiates epoch-horizon Sharpe (t=1.6 vs t=4.5) without saturating annualized Sharpe to 6.0', () => {
    expect(ANNUALIZED_BARS).toBe(525_600);
    expect(MIN_ACTIVE_BARS).toBe(6);
    expect(MAX_ALLOWED_DRAWDOWN).toBe(0.05);
    expect(MIN_SUB_WINDOWS_POSITIVE).toBe(2);
    expect(MIN_T_STAT).toBe(0.25);
    expect(EPOCH_RELEASE_BPS).toBe(1_000n);

    const rLow = buildSeriesWithTStat(1.6, 0.001, 0);
    const rHigh = buildSeriesWithTStat(4.5, 0.001, 1.5);

    const scored = scoreEpochStrategies([
      { genome: makeGenome({ id: 'U-LOW', wallet: makeAddr(1) }), simulation: makeSimulation(rLow) },
      { genome: makeGenome({ id: 'U-HIGH', wallet: makeAddr(2) }), simulation: makeSimulation(rHigh) },
    ]);

    const low = scored[0]!;
    const high = scored[1]!;

    expect(low.passedGate).toBe(true);
    expect(high.passedGate).toBe(true);
    // Annualized Sharpe for both exceeds 200, proving annualized Sharpe would have saturated clip(S, 0, 6)
    expect(low.annualizedSharpe).toBeGreaterThan(200);
    expect(high.annualizedSharpe).toBeGreaterThan(500);
    // Epoch Sharpe matches t-stat ~1.6 vs ~4.5
    expect(low.epochSharpe).toBeCloseTo(1.6, 4);
    expect(high.epochSharpe).toBeCloseTo(4.5, 4);
    // Quality scores must be strictly distinct (NOT both saturated to 6.0)
    expect(high.qualityScore).toBeGreaterThan(low.qualityScore + 0.5);
    expect(low.qualityScore).toBeLessThan(5.0);
  });

  it('rejects zero-variance and idle strategies cleanly without NaN', () => {
    const flatReturns = new Array<number>(30).fill(0);
    const constantPositive = new Array<number>(30).fill(0.001);
    const passing = buildSeriesWithTStat(3.0, 0.001, 0);

    const scored = scoreEpochStrategies([
      {
        genome: makeGenome({ id: 'FLAT', wallet: makeAddr(1) }),
        simulation: makeSimulation(flatReturns, { activeBars: 0, totalTurnover: 0 }),
      },
      {
        genome: makeGenome({ id: 'CONST', wallet: makeAddr(2) }),
        simulation: makeSimulation(constantPositive, { activeBars: 30, totalTurnover: 1.0 }),
      },
      {
        genome: makeGenome({ id: 'LOW-ACTIVE', wallet: makeAddr(3) }),
        simulation: makeSimulation(passing, { activeBars: 5, totalTurnover: 1.0 }),
      },
      {
        genome: makeGenome({ id: 'LOW-TURNOVER', wallet: makeAddr(4) }),
        simulation: makeSimulation(passing, { activeBars: 20, totalTurnover: 0.09 }),
      },
      {
        genome: makeGenome({ id: 'LOW-TSTAT', wallet: makeAddr(5) }),
        simulation: makeSimulation(buildSeriesWithTStat(0.2, 0.001, 0)),
      },
    ]);

    for (const s of scored) {
      expect(s.passedGate).toBe(false);
      expect(s.qualityScore).toBe(0);
      expect(Number.isFinite(s.epochSharpe)).toBe(true);
      expect(Number.isFinite(s.annualizedSharpe)).toBe(true);
      expect(Number.isFinite(s.epochMmc)).toBe(true);
      expect(Number.isFinite(s.annualizedMmc)).toBe(true);
      expect(Number.isFinite(s.uniqueness)).toBe(true);
    }

    expect(scored[0]!.epochSharpe).toBe(0);
    expect(scored[1]!.epochSharpe).toBe(0);
    expect(scored[1]!.tStat).toBe(0);
  });

  it('enforces 4-sub-window positivity (>= 2/4) and max drawdown (<= 5%) gates', () => {
    // 1 positive quarter, 3 negative quarters -> fails sub-window gate
    const oneQuarterReturns: number[] = [];
    for (let k = 0; k < 30; k += 1) {
      if (k < 7) {
        oneQuarterReturns.push(k % 2 === 0 ? 0.004 : 0.002);
      } else {
        oneQuarterReturns.push(k % 2 === 0 ? -0.0005 : -0.0002);
      }
    }

    // High drawdown (> 5%) despite positive overall t-stat
    const highMddReturns = buildSeriesWithTStat(3.5, 0.002, 0);
    highMddReturns[5] = -0.06;
    highMddReturns[6] = 0.08;

    const scored = scoreEpochStrategies([
      {
        genome: makeGenome({ id: 'ONE-Q', wallet: makeAddr(1) }),
        simulation: makeSimulation(oneQuarterReturns),
      },
      {
        genome: makeGenome({ id: 'HIGH-MDD', wallet: makeAddr(2) }),
        simulation: makeSimulation(highMddReturns),
      },
    ]);

    expect(scored[0]!.subWinPos).toBe(1);
    expect(scored[0]!.subWindowPosRatio).toBe(0.25);
    expect(scored[0]!.passedSubWindows).toBe(false);
    expect(scored[0]!.passedGate).toBe(false);

    expect(scored[1]!.maxDrawdown).toBeGreaterThan(0.05);
    expect(scored[1]!.passedMaxDrawdown).toBe(false);
    expect(scored[1]!.passedGate).toBe(false);
  });

  it('passes a realistic profitable 30m strategy (+0.15%, 2/4 positive sub-windows, tStat >= 0.25) while rejecting losing and constant hold strategies', () => {
    // Realistic 30m winner: Q0 (+), Q1 (-), Q2 (+), Q3 (-), net ~+0.15%, tStat ~0.57, low MDD
    const realisticReturns: number[] = [];
    for (let k = 0; k < 30; k += 1) {
      if (k < 7) {
        realisticReturns.push(k % 2 === 0 ? 0.0007 : -0.0002);
      } else if (k < 15) {
        realisticReturns.push(k % 2 === 0 ? -0.0006 : 0.0004);
      } else if (k < 22) {
        realisticReturns.push(k % 2 === 1 ? 0.0005 : -0.0003);
      } else {
        realisticReturns.push(k % 2 === 0 ? -0.0005 : 0.00025);
      }
    }

    const losingReturns = realisticReturns.map((r) => -r);
    const negNetEdgeCaseSim = {
      ...makeSimulation(realisticReturns),
      netReturnPct: -0.01,
    };
    const constantHoldPositions = new Array<number>(30).fill(0.5);

    const [winner, loser, negEdge, constHold] = scoreEpochStrategies([
      {
        genome: makeGenome({ id: 'REALISTIC-WIN', wallet: makeAddr(1) }),
        simulation: makeSimulation(realisticReturns),
      },
      {
        genome: makeGenome({ id: 'LOSER', wallet: makeAddr(2) }),
        simulation: makeSimulation(losingReturns),
      },
      {
        genome: makeGenome({ id: 'NEG-NET-EDGE', wallet: makeAddr(3) }),
        simulation: negNetEdgeCaseSim,
      },
      {
        genome: makeGenome({ id: 'CONST-HOLD', wallet: makeAddr(4) }),
        simulation: makeSimulation(realisticReturns, {
          positions: constantHoldPositions,
          rebalanceBars: 0,
        }),
      },
    ]);

    expect(winner!.simulation.netReturnPct).toBeGreaterThan(0.1);
    expect(winner!.subWinPos).toBe(2);
    expect(winner!.tStat).toBeGreaterThanOrEqual(MIN_T_STAT);
    expect(winner!.tStat).toBeLessThan(1.5);
    expect(winner!.passedSubWindows).toBe(true);
    expect(winner!.passedTStat).toBe(true);
    expect(winner!.passedMaxDrawdown).toBe(true);
    expect(winner!.passedGate).toBe(true);
    expect(winner!.qualityScore).toBeGreaterThan(0);

    expect(loser!.passedTStat).toBe(false);
    expect(loser!.passedGate).toBe(false);

    // Even if sample tStat >= MIN_T_STAT, non-positive netReturnPct can NEVER pass
    expect(negEdge!.tStat).toBeGreaterThanOrEqual(MIN_T_STAT);
    expect(negEdge!.passedTStat).toBe(false);
    expect(negEdge!.passedGate).toBe(false);

    // Constant buy-and-hold (0 post-entry rebalances) still fails the dynamic activity guard
    expect(constHold!.passedGate).toBe(false);
  });

  it('penalizes Sybil clones via cosine cluster deduplication so 5 identical clones gain zero total weight', () => {
    const winReturns = buildSeriesWithTStat(3.2, 0.001, 0);

    const solo = scoreEpochStrategies([
      { genome: makeGenome({ id: 'SOLO', wallet: makeAddr(1) }), simulation: makeSimulation(winReturns) },
    ])[0]!;

    const cloneInputs: EpochScoringInput[] = Array.from({ length: 5 }, (_, idx) => ({
      genome: makeGenome({ id: `CLONE-${idx}`, wallet: makeAddr(10 + idx) }),
      simulation: makeSimulation([...winReturns]),
    }));
    const clones = scoreEpochStrategies(cloneInputs);

    expect(solo.passedGate).toBe(true);
    expect(solo.uniqueness).toBeCloseTo(1.0, 9);

    let sumWeightedQuality = 0;
    for (const c of clones) {
      expect(c.passedGate).toBe(true);
      expect(c.uniqueness).toBeCloseTo(0.2, 9);
      sumWeightedQuality += c.uniqueness * c.qualityScore;
    }

    // Clones have lower or equal qualityScore (MMC=0 when identical peers exist) and u_i = 1/5
    expect(sumWeightedQuality).toBeCloseTo(clones[0]!.qualityScore, 9);
    expect(sumWeightedQuality).toBeLessThanOrEqual(solo.qualityScore + 1e-9);
  });

  it('penalizes cloning a Genesis benchmark in both uniqueness and leave-one-out MMC', () => {
    const T = 30;
    // Construct two orthogonal zero-mean basis waves over 30 bars
    const waveA = Array.from({ length: T }, (_, k) => Math.cos((2 * Math.PI * k) / 6));
    const waveB = Array.from({ length: T }, (_, k) => Math.sin((2 * Math.PI * k) / 6));

    const mkFromWave = (wave: number[], mean: number, amp: number) => wave.map((v) => mean + amp * v);
    const benchReturns = mkFromWave(waveA, 0.0007, 0.0012);
    const cloneReturns = mkFromWave(waveA, 0.0007, 0.0012);
    const orthoReturns = mkFromWave(waveB, 0.0007, 0.0012);

    const scored = scoreEpochStrategies([
      {
        genome: GENESIS_GENOMES[0]!,
        simulation: makeSimulation(benchReturns),
      },
      {
        genome: makeGenome({ id: 'GEN-CLONE', origin: 'user', wallet: makeAddr(1) }),
        simulation: makeSimulation(cloneReturns),
      },
      {
        genome: makeGenome({ id: 'ORTHO-ALPHA', origin: 'user', wallet: makeAddr(2) }),
        simulation: makeSimulation(orthoReturns),
      },
    ]);

    const genClone = scored[1]!;
    const ortho = scored[2]!;

    expect(genClone.passedGate).toBe(true);
    expect(ortho.passedGate).toBe(true);
    expect(genClone.epochSharpe).toBeCloseTo(ortho.epochSharpe, 4);
    // Orthogonal strategy has strictly higher uniqueness (~1 vs 0.5), epochMmc, and qualityScore
    expect(genClone.uniqueness).toBeCloseTo(0.5, 6);
    expect(ortho.uniqueness).toBeCloseTo(1.0, 6);
    expect(ortho.epochMmc).toBeGreaterThan(genClone.epochMmc + 0.5);
    expect(ortho.qualityScore).toBeGreaterThan(genClone.qualityScore + 0.5);
  });

  it('assigns exact epochMmc === 0 to a 10x-scaled clone of peer returns (no beta clamp bypass)', () => {
    const baseReturns = buildSeriesWithTStat(3.0, 0.0002, 0);
    const scaledCloneReturns = baseReturns.map((r) => r * 10);

    const scored = scoreEpochStrategies([
      {
        genome: makeGenome({ id: 'PEER', wallet: makeAddr(1) }),
        simulation: makeSimulation(baseReturns),
      },
      {
        genome: makeGenome({ id: 'CLONE-10X', wallet: makeAddr(2) }),
        simulation: makeSimulation(scaledCloneReturns),
      },
    ]);

    const peer = scored[0]!;
    const clone10x = scored[1]!;

    expect(peer.passedGate).toBe(true);
    expect(clone10x.passedGate).toBe(true);
    expect(clone10x.epochMmc).toBe(0);
    expect(clone10x.annualizedMmc).toBe(0);
    expect(peer.epochMmc).toBe(0);
  });

  it('defeats tiny-position scale-invariant MDD bypass and constant-hold 0.1 mirror farming', () => {
    expect(MIN_MEAN_ABS_POSITION).toBe(0.15);
    expect(MIN_REBALANCE_BARS).toBe(2);

    const evalBars = 30;
    const evalStartMs = Date.UTC(2026, 5, 1, 12, 0, 0, 0);
    const evalEndMs = evalStartMs + evalBars * BAR_MS;
    const gridStartMs = evalStartMs - WARMUP_BARS * BAR_MS;
    const totalBars = WARMUP_BARS + evalBars;

    // Construct a trending market with one sharp -8% dip on eval bar k=10 (so full-size long has ~8% MDD > 5%)
    const buildCandles = (withShock: boolean) => {
      const out = [];
      let price = 100;
      for (let i = 0; i < totalBars; i += 1) {
        const t = gridStartMs + i * BAR_MS;
        if (i >= WARMUP_BARS) {
          const k = i - WARMUP_BARS;
          if (withShock && k === 10) {
            price *= 0.92; // -8% shock
          } else if (withShock && k === 11) {
            price *= 1.11; // rebound
          } else {
            price *= k % 2 === 0 ? 1.004 : 1.001;
          }
        } else {
          price *= i % 2 === 0 ? 1.001 : 0.9995;
        }
        out.push({ t, T: t + BAR_MS - 1, o: price, h: price * 1.001, l: price * 0.999, c: price, v: 500 });
      }
      return out;
    };

    const makeBundle = (withShock: boolean): AlignedMarketBundle => {
      const rawCandles = buildCandles(withShock);
      const series = {} as Record<AssetSymbol, AlignedAssetSeries>;
      for (const asset of ASSETS) {
        series[asset] = alignCandlesAndFunding({
          asset,
          rawCandles,
          rawFunding: [],
          evalStartMs,
          evalEndMs,
          cutoffMs: evalEndMs,
        });
      }
      return { fetchedAtMs: evalEndMs, cutoffMs: evalEndMs, evalStartMs, evalEndMs, series };
    };

    const shockBundle = makeBundle(true);
    // Dynamic expression scaled down to 0.05x (raw MDD ~0.4% < 5%, normalized MDD ~8% > 5%)
    const tinySim = evaluateStrategy({
      ast: parseRademaDSL('0.05 * (0.8 + 0.2 * sign(ret(2)))').ast,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle: shockBundle,
      evalBars,
    });
    expect(tinySim.maxDrawdown).toBeLessThan(0.05);
    expect(tinySim.normalizedMaxDrawdown).toBeGreaterThan(0.05);

    // Partial-scale 0.25x strategy (meanAbsPosition >= 0.15, rebalanceBars >= 2, raw MDD ~2% < 5%, normalized MDD ~8% > 5%)
    const partialSim = evaluateStrategy({
      ast: parseRademaDSL('0.25 * (0.8 + 0.2 * sign(ret(2)))').ast,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle: shockBundle,
      evalBars,
    });
    expect(partialSim.meanAbsPosition).toBeGreaterThanOrEqual(MIN_MEAN_ABS_POSITION);
    expect(partialSim.maxDrawdown).toBeLessThan(0.05);
    expect(partialSim.normalizedMaxDrawdown).toBeGreaterThan(0.05);

    // Smooth uptrend with constant 0.1 hold (and constant 1.0 hold): high t-stat, 4/4 positive quarters, but rebalanceBars === 1
    const smoothBundle = makeBundle(false);
    const constTinySim = evaluateStrategy({
      ast: parseRademaDSL('0.1').ast,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle: smoothBundle,
      evalBars,
    });
    const constFullSim = evaluateStrategy({
      ast: parseRademaDSL('1').ast,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle: smoothBundle,
      evalBars,
    });
    expect(constTinySim.rebalanceBars).toBe(0);
    expect(constTinySim.meanAbsPosition).toBeCloseTo(0.1, 9);
    expect(constFullSim.rebalanceBars).toBe(0);

    const [tinyScored, partialScored, constTinyScored, constFullScored] = scoreEpochStrategies([
      { genome: makeGenome({ id: 'TINY-SCALE', wallet: makeAddr(1) }), simulation: tinySim },
      { genome: makeGenome({ id: 'PARTIAL-SCALE', wallet: makeAddr(2) }), simulation: partialSim },
      { genome: makeGenome({ id: 'CONST-01', wallet: makeAddr(3) }), simulation: constTinySim },
      { genome: makeGenome({ id: 'CONST-10', wallet: makeAddr(4) }), simulation: constFullSim },
    ]);

    expect(tinyScored!.passedMaxDrawdown).toBe(false);
    expect(tinyScored!.passedGate).toBe(false);
    expect(partialScored!.passedMaxDrawdown).toBe(false);
    expect(partialScored!.passedGate).toBe(false);
    expect(constTinyScored!.passedGate).toBe(false);
    expect(constFullScored!.passedGate).toBe(false);

    // Sub-threshold 0.049 dust bars + 6 quiet 1.0 bars MUST still be drawdown-normalized across all non-flat bars
    const dustMixPositions = Array.from({ length: 30 }, (_, k) => (k < 6 ? 1.0 : 0.049));
    const dustMixReturns = Array.from({ length: 30 }, (_, k) => {
      if (k < 6) return 0.0004;
      if (k === 10 || k === 11) return -0.008; // raw DD ~1.6%, normalized by 1/0.2392 = 4.18x => ~6.7% > 5%
      return 0.0025;
    });
    // Single post-entry wiggle (0.15 on bar 0, 0.20 on bars 1..29) only yields 1 post-entry rebalance (< 2)
    const singleWigglePositions = Array.from({ length: 30 }, (_, k) => (k === 0 ? 0.15 : 0.2));
    const singleWiggleReturns = Array.from({ length: 30 }, (_, k) => (k % 5 === 0 ? -0.0002 : 0.001));

    const [dustScored, wiggleScored] = scoreEpochStrategies([
      {
        genome: makeGenome({ id: 'DUST-MIX', origin: 'user', wallet: makeAddr(41) }),
        simulation: makeSimulation(dustMixReturns, { positions: dustMixPositions, totalTurnover: 2.0 }),
      },
      {
        genome: makeGenome({ id: 'SINGLE-WIGGLE', origin: 'user', wallet: makeAddr(42) }),
        simulation: makeSimulation(singleWiggleReturns, { positions: singleWigglePositions, totalTurnover: 0.2 }),
      },
    ]);
    expect(dustScored!.passedMaxDrawdown).toBe(false);
    expect(dustScored!.passedGate).toBe(false);
    expect(wiggleScored!.passedGate).toBe(false);
  });

  it('prevents 10 failing user Sybils from perturbing epochMmc and normalizes peer volatility', () => {
    const T = 30;
    const waveA = Array.from({ length: T }, (_, k) => Math.cos((2 * Math.PI * k) / 6));
    const waveB = Array.from({ length: T }, (_, k) => Math.sin((2 * Math.PI * k) / 6));
    const botReturns = waveA.map((v) => 0.0005 + 0.001 * v);
    const userReturns = waveB.map((v) => 0.0008 + 0.001 * v);

    const baseline = scoreEpochStrategies([
      { genome: GENESIS_GENOMES[0]!, simulation: makeSimulation(botReturns) },
      { genome: makeGenome({ id: 'HONEST-USER', origin: 'user', wallet: makeAddr(1) }), simulation: makeSimulation(userReturns) },
    ]);

    // Inject 10 failing full-size dummy user Sybils with huge volatility and adversarial returns
    const sybils: EpochScoringInput[] = Array.from({ length: 10 }, (_, idx) => {
      const badReturns = waveB.map((v, k) => -0.005 - 0.04 * v * (k % 2 === 0 ? 1 : -1));
      return {
        genome: makeGenome({ id: `SYBIL-FAIL-${idx}`, origin: 'user', wallet: makeAddr(50 + idx) }),
        simulation: makeSimulation(badReturns, {
          positions: badReturns.map((_, k) => (k % 2 === 0 ? 1 : -1)),
          totalTurnover: 50,
        }),
      };
    });

    const underAttack = scoreEpochStrategies([
      { genome: GENESIS_GENOMES[0]!, simulation: makeSimulation(botReturns) },
      { genome: makeGenome({ id: 'HONEST-USER', origin: 'user', wallet: makeAddr(1) }), simulation: makeSimulation(userReturns) },
      ...sybils,
    ]);

    for (let s = 2; s < underAttack.length; s += 1) {
      expect(underAttack[s]!.passedGate).toBe(false);
    }
    expect(underAttack[1]!.passedGate).toBe(true);
    expect(underAttack[1]!.epochMmc).toBeCloseTo(baseline[1]!.epochMmc, 12);
    expect(underAttack[1]!.annualizedMmc).toBeCloseTo(baseline[1]!.annualizedMmc, 12);
    expect(underAttack[1]!.qualityScore).toBeCloseTo(baseline[1]!.qualityScore, 12);

    // Peer vol-normalization check: scaling Peer C's returns by 5x leaves Target A's epochMmc invariant
    const peerBReturns = waveA.map((v) => 0.0007 + 0.0008 * v);
    const peerCLowVol = waveB.map((v) => 0.0007 + 0.0008 * v);
    const peerCHighVol = peerCLowVol.map((r) => r * 5); // 5x higher vol, still passes MDD
    const targetReturns = waveA.map((v, k) => 0.0008 + 0.0006 * v + 0.0006 * waveB[k]!);

    const balanced = scoreEpochStrategies([
      { genome: makeGenome({ id: 'TARGET', wallet: makeAddr(1) }), simulation: makeSimulation(targetReturns) },
      { genome: makeGenome({ id: 'PEER-B', wallet: makeAddr(2) }), simulation: makeSimulation(peerBReturns) },
      { genome: makeGenome({ id: 'PEER-C', wallet: makeAddr(3) }), simulation: makeSimulation(peerCLowVol) },
    ]);
    const skewedVol = scoreEpochStrategies([
      { genome: makeGenome({ id: 'TARGET', wallet: makeAddr(1) }), simulation: makeSimulation(targetReturns) },
      { genome: makeGenome({ id: 'PEER-B', wallet: makeAddr(2) }), simulation: makeSimulation(peerBReturns) },
      { genome: makeGenome({ id: 'PEER-C-5X', wallet: makeAddr(3) }), simulation: makeSimulation(peerCHighVol) },
    ]);
    expect(skewedVol[2]!.passedGate).toBe(true);
    expect(skewedVol[0]!.epochMmc).toBeCloseTo(balanced[0]!.epochMmc, 10);
  });

  it('uses exact rho^2 uniqueness kernel for positive pairwise correlations (limiting rho=0.7 Sybil gain)', () => {
    const T = 30;
    const rawU = Array.from({ length: T }, (_, k) => Math.cos((2 * Math.PI * k) / 6));
    const rawV = Array.from({ length: T }, (_, k) => Math.sin((2 * Math.PI * k) / 6));
    const normalize = (arr: number[]) => {
      const m = arr.reduce((a, b) => a + b, 0) / arr.length;
      const c = arr.map((x) => x - m);
      const norm = Math.sqrt(c.reduce((acc, x) => acc + x * x, 0));
      return c.map((x) => x / norm);
    };
    const u = normalize(rawU);
    const v = normalize(rawV);

    const rho = 0.7;
    const orthoFactor = Math.sqrt(1 - rho * rho);
    const mean = 0.0012;
    const amp = 0.004;
    const retA = u.map((x) => mean + amp * x);
    const retB = u.map((x, k) => mean + amp * (rho * x + orthoFactor * v[k]!));

    const [scoredA, scoredB] = scoreEpochStrategies([
      { genome: makeGenome({ id: 'CORR-A', wallet: makeAddr(1) }), simulation: makeSimulation(retA) },
      { genome: makeGenome({ id: 'CORR-B', wallet: makeAddr(2) }), simulation: makeSimulation(retB) },
    ]);

    expect(scoredA!.passedGate).toBe(true);
    expect(scoredB!.passedGate).toBe(true);
    const expectedUniqueness = 1 / (1 + rho * rho); // 1 / 1.49 = 0.6711409396...
    expect(scoredA!.uniqueness).toBeCloseTo(expectedUniqueness, 9);
    expect(scoredB!.uniqueness).toBeCloseTo(expectedUniqueness, 9);
  });
});

describe('BigInt Wei Settlement, 50/50 Fallback, Super-Draw & OpenZeppelin Merkle Tree (settlement.ts)', () => {
  it('excludes Genesis/symbolic bots and applies exact 50/50 empty-bucket fallback when 0 user strategies pass', () => {
    const winReturns = buildSeriesWithTStat(3.5, 0.001, 0);
    const flatReturns = new Array<number>(30).fill(0);

    const scored = scoreEpochStrategies([
      // Genesis passes gate, but MUST NOT receive any HYPE payout
      { genome: GENESIS_GENOMES[0]!, simulation: makeSimulation(winReturns) },
      // Symbolic MAP-Elites bot passes gate, MUST NOT receive any HYPE payout
      {
        genome: makeGenome({ id: 'SYM-001', origin: 'symbolic', wallet: makeAddr(99) }),
        simulation: makeSimulation(winReturns),
      },
      // User strategy fails gate
      {
        genome: makeGenome({ id: 'USER-FAIL', origin: 'user', wallet: makeAddr(1) }),
        simulation: makeSimulation(flatReturns, { activeBars: 0, totalTurnover: 0 }),
      },
    ]);

    const stakers: StakerWeightInput[] = [
      { account: makeAddr(10), weightWei: 60_000n * 10n ** 18n },
      { account: makeAddr(11), weightWei: 40_000n * 10n ** 18n },
    ];

    const vaultBalanceWei = 100n * 10n ** 18n; // 100 HYPE
    const settlement = settleEpoch({
      epochId: 1,
      epochEndBlockHash: SAMPLE_BLOCK_HASH,
      vaultBalanceWei,
      totalUnclaimedAllocatedWei: 0n,
      scoredStrategies: scored,
      stakers,
    });

    // epochBudgetWei = 10% of 100 HYPE = 10 HYPE (representing the 70% Arena+Jackpot reserve)
    const expectedBudget = 10n * 10n ** 18n;
    const nominalSkill = (expectedBudget * 2_750n) / ARENA_SPLIT_DENOM; // 27.5 / 70
    const nominalStake = (expectedBudget * 2_750n) / ARENA_SPLIT_DENOM; // 27.5 / 70
    const nominalDraw = expectedBudget - nominalSkill - nominalStake; // 15 / 70 (+ rounding dust)

    const rollSkill = nominalSkill / 2n;
    const rollStake = nominalStake / 2n;
    const expectedDraw = nominalDraw + rollSkill + rollStake;
    const expectedUnallocated = (nominalSkill - rollSkill) + (nominalStake - rollStake);

    expect(settlement.epochBudgetWei).toBe(expectedBudget);
    expect(settlement.emptyActiveFallbackApplied).toBe(true);
    expect(settlement.activeSkillPoolWei).toBe(0n);
    expect(settlement.activeStakePoolWei).toBe(0n);
    expect(settlement.holderYieldPoolWei).toBe(0n);
    expect(settlement.superDrawPoolWei).toBe(expectedDraw);

    // 50% of unallocated active budget rolls to Super-Draw; 50% stays in arena reserve
    expect(settlement.totalEpochPayoutWei).toBe(expectedDraw);
    expect(settlement.totalEpochPayoutWei).toBeLessThan(expectedBudget);
    expect(settlement.unallocatedReserveWei).toBe(expectedUnallocated);
    expect(settlement.totalEpochPayoutWei + settlement.unallocatedReserveWei).toBe(expectedBudget);

    // Neither Genesis, symbolic bot (addr 99), nor failing user (addr 1) receives payouts
    const accounts = settlement.entries.map((e) => e.account.toLowerCase());
    expect(accounts).not.toContain(makeAddr(99));
    expect(accounts).not.toContain(makeAddr(1));
    // With < 10 stakers and passive yield streamed on-chain, only the 1 Super-Draw winner gets a Merkle leaf
    expect(settlement.superDrawWinners).toHaveLength(1);
    expect(accounts).toEqual([settlement.superDrawWinners[0]!.account]);
    expect([makeAddr(10), makeAddr(11)]).toContain(settlement.superDrawWinners[0]!.account);
    expect(settlement.entries[0]!.holderYieldWei).toBe(0n);
    expect(settlement.entries[0]!.superDrawWei).toBe(expectedDraw);
    expect(settlement.entries[0]!.amountWei).toBe(expectedDraw);
  });

  it('produces zero payout and bytes32(0) merkleRoot when there are zero winners and zero stakers', () => {
    const settlement = settleEpoch({
      epochId: 2,
      epochEndBlockHash: SAMPLE_BLOCK_HASH,
      vaultBalanceWei: 50n * 10n ** 18n,
      totalUnclaimedAllocatedWei: 10n * 10n ** 18n,
      scoredStrategies: [],
      stakers: [],
    });

    expect(settlement.epochBudgetWei).toBe(4n * 10n ** 18n);
    expect(settlement.totalEpochPayoutWei).toBe(0n);
    expect(settlement.unallocatedReserveWei).toBe(4n * 10n ** 18n);
    expect(settlement.holderYieldPoolWei).toBe(0n);
    expect(settlement.superDrawPoolWei).toBe(0n);
    expect(settlement.entries).toHaveLength(0);
    expect(settlement.superDrawWinners).toHaveLength(0);
    expect(settlement.merkleRoot).toBe(ZERO_BYTES32);
    expect(Object.keys(settlement.proofs)).toHaveLength(0);
  });

  it('draws 3 distinct Super-Draw winners (60/25/15) for >= 10 stakers and 1 winner (100%) for < 10 stakers', () => {
    const twelveStakers: StakerWeightInput[] = Array.from({ length: 12 }, (_, i) => ({
      account: makeAddr(100 + i),
      weightWei: BigInt(i + 1) * 10_000n * 10n ** 18n,
    }));

    const resA = settleEpoch({
      epochId: 7,
      epochEndBlockHash: SAMPLE_BLOCK_HASH,
      vaultBalanceWei: 200n * 10n ** 18n,
      totalUnclaimedAllocatedWei: 0n,
      scoredStrategies: [],
      stakers: twelveStakers,
    });
    const resB = settleEpoch({
      epochId: 7,
      epochEndBlockHash: SAMPLE_BLOCK_HASH,
      vaultBalanceWei: 200n * 10n ** 18n,
      totalUnclaimedAllocatedWei: 0n,
      scoredStrategies: [],
      stakers: twelveStakers,
    });
    const resAlt = settleEpoch({
      epochId: 7,
      epochEndBlockHash: ALT_BLOCK_HASH,
      vaultBalanceWei: 200n * 10n ** 18n,
      totalUnclaimedAllocatedWei: 0n,
      scoredStrategies: [],
      stakers: twelveStakers,
    });

    expect(resA.superDrawWinners).toHaveLength(3);
    const uniqueWinners = new Set(resA.superDrawWinners.map((w) => w.account));
    expect(uniqueWinners.size).toBe(3); // Strict without replacement!
    expect(resA.superDrawWinners[0]!.amountWei).toBe((resA.superDrawPoolWei * 6000n) / 10000n);
    expect(resA.superDrawWinners[1]!.amountWei).toBe((resA.superDrawPoolWei * 2500n) / 10000n);
    expect(resA.superDrawWinners[2]!.amountWei).toBe((resA.superDrawPoolWei * 1500n) / 10000n);
    // Deterministic for same block hash
    expect(resA.superDrawWinners).toEqual(resB.superDrawWinners);
    // Changes when block hash changes
    expect(resAlt.superDrawWinners.map((w) => w.account)).not.toEqual(
      resA.superDrawWinners.map((w) => w.account),
    );

    // < 10 stakers -> single 100% winner
    const fourStakers = twelveStakers.slice(0, 4);
    const resSmall = settleEpoch({
      epochId: 8,
      epochEndBlockHash: SAMPLE_BLOCK_HASH,
      vaultBalanceWei: 200n * 10n ** 18n,
      totalUnclaimedAllocatedWei: 0n,
      scoredStrategies: [],
      stakers: fourStakers,
    });
    expect(resSmall.superDrawWinners).toHaveLength(1);
    expect(resSmall.superDrawWinners[0]!.amountWei).toBe(resSmall.superDrawPoolWei);
  });

  it('distributes both pure-skill and stake-backed buckets accurately and obeys total <= epochBudgetWei', () => {
    const r1 = buildSeriesWithTStat(3.5, 0.001, 0);
    const r2 = buildSeriesWithTStat(2.5, 0.001, 2.0);
    const w1 = makeAddr(201);
    const w2 = makeAddr(202);
    const wStakerOnly = makeAddr(203);

    const scored = scoreEpochStrategies([
      { genome: makeGenome({ id: 'U1', origin: 'user', wallet: w1 }), simulation: makeSimulation(r1) },
      { genome: makeGenome({ id: 'U2', origin: 'user', wallet: w2 }), simulation: makeSimulation(r2) },
    ]);

    const settlement = settleEpoch({
      epochId: 3,
      epochEndBlockHash: SAMPLE_BLOCK_HASH,
      vaultBalanceWei: 100n * 10n ** 18n,
      totalUnclaimedAllocatedWei: 25n * 10n ** 18n, // available = 75 HYPE, budget = 7.5 HYPE
      scoredStrategies: scored,
      stakers: [
        { account: w1, weightWei: 50_000n * 10n ** 18n }, // staked strategist
        { account: wStakerOnly, weightWei: 50_000n * 10n ** 18n }, // passive staker
      ],
    });

    const expectedBudget = 7_500_000_000_000_000_000n;
    const expectedSkillPool = (expectedBudget * 2_750n) / ARENA_SPLIT_DENOM;
    const expectedStakePool = (expectedBudget * 2_750n) / ARENA_SPLIT_DENOM;
    const expectedDrawPool = expectedBudget - expectedSkillPool - expectedStakePool;

    expect(settlement.epochBudgetWei).toBe(expectedBudget);
    expect(settlement.emptyActiveFallbackApplied).toBe(false);
    expect(settlement.activeSkillPoolWei).toBe(expectedSkillPool);
    expect(settlement.activeStakePoolWei).toBe(expectedStakePool);
    expect(settlement.holderYieldPoolWei).toBe(0n);
    expect(settlement.superDrawPoolWei).toBe(expectedDrawPool);
    expect(
      settlement.activeSkillPoolWei + settlement.activeStakePoolWei + settlement.superDrawPoolWei,
    ).toBe(expectedBudget);

    const entry1 = settlement.entries.find((e) => e.account === w1)!;
    const entry2 = settlement.entries.find((e) => e.account === w2)!;
    const entry3 = settlement.entries.find((e) => e.account === wStakerOnly);

    expect(entry1.activeSkillWei).toBeGreaterThan(0n);
    expect(entry1.activeStakeWei).toBe(settlement.activeStakePoolWei); // only staked winner
    expect(entry2.activeSkillWei).toBeGreaterThan(0n);
    expect(entry2.activeStakeWei).toBe(0n); // unstaked winner

    // Passive holder yield is streamed on-chain; wStakerOnly appears in Merkle root only if it wins Super-Draw
    expect(settlement.superDrawWinners).toHaveLength(1);
    const drawWinner = settlement.superDrawWinners[0]!.account;
    expect([w1, wStakerOnly]).toContain(drawWinner);
    if (drawWinner === wStakerOnly) {
      expect(entry3).toBeDefined();
      expect(entry3!.activeSkillWei).toBe(0n);
      expect(entry3!.activeStakeWei).toBe(0n);
      expect(entry3!.holderYieldWei).toBe(0n);
      expect(entry3!.superDrawWei).toBe(expectedDrawPool);
    } else {
      expect(entry3).toBeUndefined();
      expect(entry1.superDrawWei).toBe(expectedDrawPool);
    }

    const sumLeaves = settlement.entries.reduce((acc, e) => acc + e.amountWei, 0n);
    expect(sumLeaves).toBe(settlement.totalEpochPayoutWei);
    expect(settlement.totalEpochPayoutWei).toBeLessThanOrEqual(settlement.epochBudgetWei);
    expect(settlement.totalEpochPayoutWei + settlement.unallocatedReserveWei).toBe(
      settlement.epochBudgetWei,
    );

    for (const entry of settlement.entries) {
      expect(entry.holderYieldWei).toBe(0n);
      expect(
        entry.activeSkillWei + entry.activeStakeWei + entry.holderYieldWei + entry.superDrawWei,
      ).toBe(entry.amountWei);
      const proof = settlement.proofs[entry.account]!;
      expect(
        verifyEpochMerkleProof({
          epochId: 3,
          account: entry.account,
          amountWei: entry.amountWei,
          proof,
          root: settlement.merkleRoot,
        }),
      ).toBe(true);
    }
  });

  it('preserves exact wei conservation across partial empty buckets, 0 stakers, and tiny dust reserves', () => {
    const passingUser = scoreEpochStrategies([
      {
        genome: makeGenome({ id: 'UNSTAKED-WIN', origin: 'user', wallet: makeAddr(301) }),
        simulation: makeSimulation(buildSeriesWithTStat(3.2, 0.001, 0)),
      },
    ]);
    const oneStaker: StakerWeightInput[] = [{ account: makeAddr(302), weightWei: 1_000n }];
    const twelveStakers: StakerWeightInput[] = Array.from({ length: 12 }, (_, i) => ({
      account: makeAddr(310 + i),
      weightWei: BigInt(i + 1) * 100n,
    }));

    // Partial fallback: unstaked user passes skill track, stake track is empty -> 50% of stake rolls to Super-Draw
    const partial = settleEpoch({
      epochId: 9,
      epochEndBlockHash: SAMPLE_BLOCK_HASH,
      vaultBalanceWei: 70n * 10n ** 18n, // budget = 7 HYPE
      totalUnclaimedAllocatedWei: 0n,
      scoredStrategies: passingUser,
      stakers: oneStaker,
    });
    const budget7 = 7n * 10n ** 18n;
    const expectedSkill = (budget7 * 2_750n) / ARENA_SPLIT_DENOM; // 2.75 HYPE exact
    const nominalStake = (budget7 * 2_750n) / ARENA_SPLIT_DENOM; // 2.75 HYPE exact
    const nominalDraw = budget7 - expectedSkill - nominalStake; // 1.5 HYPE exact
    expect(partial.emptyActiveFallbackApplied).toBe(true);
    expect(partial.activeSkillPoolWei).toBe(expectedSkill);
    expect(partial.activeStakePoolWei).toBe(0n);
    expect(partial.holderYieldPoolWei).toBe(0n);
    expect(partial.superDrawPoolWei).toBe(nominalDraw + nominalStake / 2n);
    expect(partial.totalEpochPayoutWei + partial.unallocatedReserveWei).toBe(budget7);

    // Passing user with 0 stakers: skill is paid, stake & superDraw stay unallocated in reserve
    const noStakers = settleEpoch({
      epochId: 10,
      epochEndBlockHash: SAMPLE_BLOCK_HASH,
      vaultBalanceWei: 70n * 10n ** 18n,
      totalUnclaimedAllocatedWei: 0n,
      scoredStrategies: passingUser,
      stakers: [],
    });
    expect(noStakers.activeSkillPoolWei).toBe(expectedSkill);
    expect(noStakers.activeStakePoolWei).toBe(0n);
    expect(noStakers.holderYieldPoolWei).toBe(0n);
    expect(noStakers.superDrawPoolWei).toBe(0n);
    expect(noStakers.totalEpochPayoutWei).toBe(expectedSkill);
    expect(noStakers.unallocatedReserveWei).toBe(budget7 - expectedSkill);

    // Tiny dust reserves (epochBudgetWei of 0, 1, 2, 3, 7, 13 wei) across staker cardinalities
    for (const reserveWei of [0n, 10n, 20n, 30n, 70n, 130n]) {
      for (const stakers of [[], oneStaker, twelveStakers]) {
        for (const strategies of [[], passingUser]) {
          const s = settleEpoch({
            epochId: 11,
            epochEndBlockHash: SAMPLE_BLOCK_HASH,
            vaultBalanceWei: reserveWei,
            totalUnclaimedAllocatedWei: 0n,
            scoredStrategies: strategies,
            stakers,
          });
          const sumEntries = s.entries.reduce((acc, e) => acc + e.amountWei, 0n);
          expect(s.holderYieldPoolWei).toBe(0n);
          expect(sumEntries).toBe(s.totalEpochPayoutWei);
          expect(s.totalEpochPayoutWei).toBeLessThanOrEqual(s.epochBudgetWei);
          expect(s.totalEpochPayoutWei + s.unallocatedReserveWei).toBe(s.epochBudgetWei);
          for (const e of s.entries) {
            expect(e.holderYieldWei).toBe(0n);
            expect(e.activeSkillWei + e.activeStakeWei + e.holderYieldWei + e.superDrawWei).toBe(
              e.amountWei,
            );
          }
        }
      }
    }
  });

  it('matches OpenZeppelin double-hashed StandardMerkleTree leaf encoding and proof verification across odd/even counts', () => {
    for (const count of [1, 2, 3, 5, 7]) {
      const epochId = 42;
      const entries = Array.from({ length: count }, (_, i) => ({
        account: makeAddr(500 + i),
        amountWei: BigInt(i + 1) * 1_234_567_890_123_456n,
      }));

      const { root, proofs } = buildEpochMerkleTree(epochId, entries);

      for (const entry of entries) {
        const proof = proofs[entry.account.toLowerCase()];
        expect(proof).toBeDefined();

        // Independent OpenZeppelin leaf & sorted-pair root reconstruction
        const expectedLeaf = keccak256(
          keccak256(
            encodeAbiParameters(
              [{ type: 'uint256' }, { type: 'address' }, { type: 'uint256' }],
              [BigInt(epochId), entry.account, entry.amountWei],
            ),
          ),
        );
        expect(
          verifyEpochMerkleProof({
            epochId,
            account: entry.account,
            amountWei: entry.amountWei,
            proof: proof!,
            root,
          }),
        ).toBe(true);

        // Single-leaf tree root must equal the exact OpenZeppelin double-hashed leaf
        if (count === 1) {
          expect(root).toBe(expectedLeaf);
          expect(proof).toEqual([]);
        }

        // Tampered amount, epoch, or account must fail verification
        expect(
          verifyEpochMerkleProof({
            epochId,
            account: entry.account,
            amountWei: entry.amountWei + 1n,
            proof: proof!,
            root,
          }),
        ).toBe(false);
        expect(
          verifyEpochMerkleProof({
            epochId: epochId + 1,
            account: entry.account,
            amountWei: entry.amountWei,
            proof: proof!,
            root,
          }),
        ).toBe(false);
        expect(
          verifyEpochMerkleProof({
            epochId,
            account: makeAddr(9999),
            amountWei: entry.amountWei,
            proof: proof!,
            root,
          }),
        ).toBe(false);
      }

      // Exact bit-for-bit parity against @openzeppelin/merkle-tree StandardMerkleTree.of (5-leaf vector)
      if (count === 5) {
        expect(root).toBe(
          '0xfdf6a16b189bd430778f36dad311b19b97c1994bfa2999b54c1541b8e3f8081b',
        );
        expect(proofs['0x00000000000000000000000000000000000001f4']).toEqual([
          '0x0fff19653050dbdcdbbeccc73c83423aa0e4d9270e013af459c818d7f779db7e',
          '0xed77d9f417fe81f549aab131223ec0ed3e200b468ab8f4d8ec8b48473cf561dd',
          '0x9f902566f038e71f5a2869544e14aab94856450d25b563c15c89779b5789c4e4',
        ]);
        expect(proofs['0x00000000000000000000000000000000000001f7']).toEqual([
          '0x853771d217ce448deb72c75efd6de7f4659027ff857b50aa9c9266cbb5d62962',
          '0x9f902566f038e71f5a2869544e14aab94856450d25b563c15c89779b5789c4e4',
        ]);
      }
    }
  });
});
