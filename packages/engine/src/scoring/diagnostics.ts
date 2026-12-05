import type {
  AlignedMarketBundle,
  AstNode,
  SimulationResult,
  StrategyGenome,
} from '../types.js';
import {
  DSL_MAX_LITERAL,
  DSL_MAX_LOOKBACK,
  DSL_MIN_LOOKBACK,
  DSL_NTZ_MAX_DELTA,
  DSL_NTZ_MIN_DELTA,
  parseRademaDSL,
} from '../dsl/parser.js';
import { EPOCH_BARS } from '../market/hypercore.js';
import { createFeatureContext, sanitizeNumber, type FeatureContext } from '../eval/features.js';
import { evaluateStrategy } from '../eval/simulator.js';

const MAX_ROLLING_ROUNDS = 12;
const CORR_NORM_EPS = 1e-12;

export interface RollingRoundChunk {
  index: number;
  startTs: number;
  endTs: number;
  netReturnPct: number;
  passedPositive: boolean;
}

export interface RollingRoundsDiagnostic {
  rounds: RollingRoundChunk[];
  totalRounds: number;
  positiveRounds: number;
  winRatePct: number;
  bestRoundPct: number;
  worstRoundPct: number;
}

export type CrowdingLevel = 'ORIGINAL' | 'MODERATE' | 'CROWDED';

export interface OriginalityDiagnostic {
  originalityPct: number;
  maxAbsCorr: number;
  mostSimilarId: string | null;
  mostSimilarName: string | null;
  crowdingLevel: CrowdingLevel;
  peersCompared: number;
}

export type RobustnessGrade = 'ROBUST' | 'MODERATE' | 'FRAGILE';
export type RobustnessCheckId =
  | 'lookback_down'
  | 'lookback_up'
  | 'fee_stress_1_5x'
  | 'delay_plus_1';

export interface RobustnessCheckItem {
  id: RobustnessCheckId;
  label: string;
  netReturnPct: number;
  passed: boolean;
}

export interface RobustnessDiagnostic {
  grade: RobustnessGrade;
  passedCount: number;
  totalChecks: 4;
  checks: RobustnessCheckItem[];
}

export interface StrategyDiagnosticsResult {
  rollingRounds: RollingRoundsDiagnostic;
  originality: OriginalityDiagnostic;
  robustness: RobustnessDiagnostic;
}

export interface PublicPeerSimulation {
  genome: StrategyGenome;
  simulation: SimulationResult;
}

export interface RunStrategyDiagnosticsParams {
  genome: StrategyGenome;
  simulation: SimulationResult;
  bundle: AlignedMarketBundle;
  publicPeers: readonly PublicPeerSimulation[];
  featureContext?: FeatureContext;
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function computeRollingRounds(simulation: SimulationResult): RollingRoundsDiagnostic {
  const returns = simulation.returns;
  const timestamps = simulation.timestamps;
  const totalLen = returns.length;

  if (totalLen === 0) {
    return {
      rounds: [],
      totalRounds: 0,
      positiveRounds: 0,
      winRatePct: 0,
      bestRoundPct: 0,
      worstRoundPct: 0,
    };
  }

  const fullChunks = Math.floor(totalLen / EPOCH_BARS);
  const chunkCount = fullChunks > 0 ? Math.min(MAX_ROLLING_ROUNDS, fullChunks) : 1;
  const chunkSize = fullChunks > 0 ? EPOCH_BARS : totalLen;
  const startOffset = Math.max(0, totalLen - chunkCount * chunkSize);

  const rounds: RollingRoundChunk[] = [];
  let positiveRounds = 0;
  let bestRoundPct = Number.NEGATIVE_INFINITY;
  let worstRoundPct = Number.POSITIVE_INFINITY;

  for (let c = 0; c < chunkCount; c += 1) {
    const start = startOffset + c * chunkSize;
    const end = Math.min(totalLen, start + chunkSize);
    let eq = 1;
    for (let k = start; k < end; k += 1) {
      eq *= 1 + sanitizeNumber(returns[k]!);
    }
    const netReturnPct = sanitizeNumber((eq - 1) * 100);
    const passedPositive = netReturnPct > 0;
    if (passedPositive) {
      positiveRounds += 1;
    }
    if (netReturnPct > bestRoundPct) {
      bestRoundPct = netReturnPct;
    }
    if (netReturnPct < worstRoundPct) {
      worstRoundPct = netReturnPct;
    }

    const startTs = timestamps[start] ?? 0;
    const endTs = timestamps[end - 1] ?? startTs;
    rounds.push({
      index: c,
      startTs,
      endTs,
      netReturnPct,
      passedPositive,
    });
  }

  return {
    rounds,
    totalRounds: rounds.length,
    positiveRounds,
    winRatePct: sanitizeNumber((positiveRounds / rounds.length) * 100),
    bestRoundPct: Number.isFinite(bestRoundPct) ? bestRoundPct : 0,
    worstRoundPct: Number.isFinite(worstRoundPct) ? worstRoundPct : 0,
  };
}

function computePearsonCorrelation(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 10) {
    return 0;
  }
  const offsetA = a.length - n;
  const offsetB = b.length - n;

  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i += 1) {
    sumA += sanitizeNumber(a[offsetA + i]!);
    sumB += sanitizeNumber(b[offsetB + i]!);
  }
  const meanA = sumA / n;
  const meanB = sumB / n;

  let dot = 0;
  let normSqA = 0;
  let normSqB = 0;
  for (let i = 0; i < n; i += 1) {
    const da = sanitizeNumber(a[offsetA + i]!) - meanA;
    const db = sanitizeNumber(b[offsetB + i]!) - meanB;
    dot += da * db;
    normSqA += da * da;
    normSqB += db * db;
  }

  const denom = Math.sqrt(normSqA) * Math.sqrt(normSqB);
  if (denom < CORR_NORM_EPS) {
    return 0;
  }
  return clamp(sanitizeNumber(dot / denom), -1, 1);
}

function computeOriginality(
  genome: StrategyGenome,
  simulation: SimulationResult,
  publicPeers: readonly PublicPeerSimulation[],
): OriginalityDiagnostic {
  // Defense-in-depth: strictly exclude private user submissions from preview correlation radar.
  const safePeers = publicPeers.filter(
    (peer) => peer.genome.origin !== 'user' && peer.genome.id !== genome.id,
  );

  // Penalize positive crowding correlation only (matches metrics.ts uniqueness deduplication).
  let maxPositiveCorr = 0;
  let mostSimilarId: string | null = null;
  let mostSimilarName: string | null = null;

  for (const peer of safePeers) {
    const posCorr = Math.max(0, computePearsonCorrelation(simulation.returns, peer.simulation.returns));
    if (posCorr > maxPositiveCorr) {
      maxPositiveCorr = posCorr;
      mostSimilarId = peer.genome.id;
      mostSimilarName = peer.genome.name;
    }
  }

  const originalityPct = sanitizeNumber(clamp((1 - maxPositiveCorr) * 100, 0, 100));
  const crowdingLevel: CrowdingLevel =
    maxPositiveCorr >= 0.8 ? 'CROWDED' : maxPositiveCorr >= 0.5 ? 'MODERATE' : 'ORIGINAL';

  return {
    originalityPct,
    maxAbsCorr: sanitizeNumber(maxPositiveCorr),
    mostSimilarId,
    mostSimilarName,
    crowdingLevel,
    peersCompared: safePeers.length,
  };
}

function scaleAstParameters(node: AstNode, factor: number): AstNode {
  switch (node.kind) {
    case 'num':
      return {
        kind: 'num',
        value: clamp(sanitizeNumber(node.value * factor), -DSL_MAX_LITERAL, DSL_MAX_LITERAL),
      };
    case 'funding':
    case 'basis':
      return node;
    case 'feat1n':
      return {
        kind: 'feat1n',
        fn: node.fn,
        n: clamp(Math.round(node.n * factor), DSL_MIN_LOOKBACK, DSL_MAX_LOOKBACK),
      };
    case 'beta_spread':
      return {
        kind: 'beta_spread',
        refAsset: node.refAsset,
        n: clamp(Math.round(node.n * factor), DSL_MIN_LOOKBACK, DSL_MAX_LOOKBACK),
      };
    case 'lead_ret':
      return {
        kind: 'lead_ret',
        refAsset: node.refAsset,
        n: clamp(Math.round(node.n * factor), DSL_MIN_LOOKBACK, DSL_MAX_LOOKBACK),
      };
    case 'neg':
      return { kind: 'neg', arg: scaleAstParameters(node.arg, factor) };
    case 'fn1':
      return { kind: 'fn1', fn: node.fn, arg: scaleAstParameters(node.arg, factor) };
    case 'bin':
      return {
        kind: 'bin',
        op: node.op,
        left: scaleAstParameters(node.left, factor),
        right: scaleAstParameters(node.right, factor),
      };
    case 'fn2':
      return {
        kind: 'fn2',
        fn: node.fn,
        a: scaleAstParameters(node.a, factor),
        b: scaleAstParameters(node.b, factor),
      };
    case 'clip':
      return {
        kind: 'clip',
        x: scaleAstParameters(node.x, factor),
        lo: scaleAstParameters(node.lo, factor),
        hi: scaleAstParameters(node.hi, factor),
      };
    case 'if_gt':
      return {
        kind: 'if_gt',
        a: scaleAstParameters(node.a, factor),
        b: scaleAstParameters(node.b, factor),
        thenBranch: scaleAstParameters(node.thenBranch, factor),
        elseBranch: scaleAstParameters(node.elseBranch, factor),
      };
    case 'ntz':
      return {
        kind: 'ntz',
        x: scaleAstParameters(node.x, factor),
        delta: clamp(sanitizeNumber(node.delta * factor), DSL_NTZ_MIN_DELTA, DSL_NTZ_MAX_DELTA),
      };
  }
}

function computeRobustness(
  genome: StrategyGenome,
  simulation: SimulationResult,
  bundle: AlignedMarketBundle,
  ctx: FeatureContext,
): RobustnessDiagnostic {
  const { ast } = parseRademaDSL(genome.dsl);
  const series = bundle.series[genome.asset];
  const evalBars =
    simulation.returns.length > 0 ? simulation.returns.length : (series?.evalBars ?? 0);

  const downSim = evaluateStrategy({
    ast: scaleAstParameters(ast, 0.85),
    asset: genome.asset,
    stopLossBps: genome.stopLossBps,
    cooldownBars: genome.cooldownBars,
    bundle,
    evalBars,
    featureContext: ctx,
  });

  const upSim = evaluateStrategy({
    ast: scaleAstParameters(ast, 1.15),
    asset: genome.asset,
    stopLossBps: genome.stopLossBps,
    cooldownBars: genome.cooldownBars,
    bundle,
    evalBars,
    featureContext: ctx,
  });

  const feeStressSim = evaluateStrategy({
    ast,
    asset: genome.asset,
    stopLossBps: genome.stopLossBps,
    cooldownBars: genome.cooldownBars,
    bundle,
    evalBars,
    featureContext: ctx,
    frictionMultiplier: 1.5,
  });

  const delaySim = evaluateStrategy({
    ast,
    asset: genome.asset,
    stopLossBps: genome.stopLossBps,
    cooldownBars: genome.cooldownBars,
    bundle,
    evalBars,
    featureContext: ctx,
    extraDelayBars: 1,
  });

  const checks: RobustnessCheckItem[] = [
    {
      id: 'lookback_down',
      label: 'Params -15%',
      netReturnPct: downSim.netReturnPct,
      passed: downSim.netReturnPct > 0,
    },
    {
      id: 'lookback_up',
      label: 'Params +15%',
      netReturnPct: upSim.netReturnPct,
      passed: upSim.netReturnPct > 0,
    },
    {
      id: 'fee_stress_1_5x',
      label: '1.5x Friction',
      netReturnPct: feeStressSim.netReturnPct,
      passed: feeStressSim.netReturnPct > 0,
    },
    {
      id: 'delay_plus_1',
      label: '+1 Bar Delay',
      netReturnPct: delaySim.netReturnPct,
      passed: delaySim.netReturnPct > 0,
    },
  ];

  const passedCount = checks.filter((c) => c.passed).length;
  const grade: RobustnessGrade =
    passedCount >= 3 ? 'ROBUST' : passedCount === 2 ? 'MODERATE' : 'FRAGILE';

  return {
    grade,
    passedCount,
    totalChecks: 4,
    checks,
  };
}

export function runStrategyDiagnostics(
  params: RunStrategyDiagnosticsParams,
): StrategyDiagnosticsResult {
  const { genome, simulation, bundle, publicPeers, featureContext } = params;
  const ctx = featureContext ?? createFeatureContext(bundle);

  return {
    rollingRounds: computeRollingRounds(simulation),
    originality: computeOriginality(genome, simulation, publicPeers),
    robustness: computeRobustness(genome, simulation, bundle, ctx),
  };
}
