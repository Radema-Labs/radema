import type { ScoredStrategy, SimulationResult, StrategyGenome } from '../types.js';

export const ANNUALIZED_BARS = 525_600;
export const BARS_PER_YEAR = ANNUALIZED_BARS;
export const MIN_ACTIVE_BARS = 6;
export const MIN_TOTAL_TURNOVER = 0.1;
export const MIN_MEAN_ABS_POSITION = 0.15;
export const MIN_REBALANCE_BARS = 2;
export const MAX_ALLOWED_DRAWDOWN = 0.05;
export const MIN_SUB_WINDOWS_POSITIVE = 2;
export const MIN_T_STAT = 0.25;

const STD_EPS = 1e-9;
const PEER_STD_FLOOR = 1e-6;
const ACTIVE_POS_THRESHOLD = 0.05;
const REBALANCE_POS_EPS = 1e-12;
const NORM_SQ_EPS = 1e-18;
const CORR_NORM_EPS = 1e-12;
const SQRT_ANNUAL = Math.sqrt(ANNUALIZED_BARS);

export interface EpochScoringInput {
  genome: StrategyGenome;
  simulation: SimulationResult;
}

function sanitize(value: number): number {
  return Number.isFinite(value) && value !== 0 ? value : 0;
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function sampleMeanStd(values: readonly number[]): { mean: number; std: number } {
  const n = values.length;
  if (n === 0) {
    return { mean: 0, std: 0 };
  }
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    sum += values[i]!;
  }
  const mean = sum / n;
  if (n < 2) {
    return { mean: sanitize(mean), std: 0 };
  }
  let sq = 0;
  for (let i = 0; i < n; i += 1) {
    const d = values[i]! - mean;
    sq += d * d;
  }
  const std = Math.sqrt(sq / (n - 1));
  return { mean: sanitize(mean), std: sanitize(std) };
}

function computeSubWindowsPositive(returns: readonly number[]): number {
  const n = returns.length;
  if (n < 4) {
    return 0;
  }
  let positiveCount = 0;
  for (let q = 0; q < 4; q += 1) {
    const start = Math.floor((q * n) / 4);
    const end = Math.floor(((q + 1) * n) / 4);
    let eq = 1;
    for (let k = start; k < end; k += 1) {
      eq *= 1 + returns[k]!;
    }
    if (eq - 1 > 0) {
      positiveCount += 1;
    }
  }
  return positiveCount;
}

function computeMaxDrawdown(returns: readonly number[], scale = 1): number {
  let eq = 1;
  let peak = 1;
  let mdd = 0;
  for (let k = 0; k < returns.length; k += 1) {
    eq = Math.max(0, eq * (1 + returns[k]! * scale));
    if (eq > peak) {
      peak = eq;
    }
    if (peak > 0) {
      const dd = 1 - eq / peak;
      if (dd > mdd) {
        mdd = dd;
      }
    }
  }
  return sanitize(mdd);
}

function derivePositionMetrics(
  simulation: SimulationResult,
  returns: readonly number[],
): {
  meanAbsPosition: number;
  rebalanceBars: number;
  normalizedMaxDrawdown: number;
} {
  let meanAbsPosition = simulation.meanAbsPosition;
  let rebalanceBars = simulation.rebalanceBars;

  if (
    meanAbsPosition === undefined ||
    !Number.isFinite(meanAbsPosition) ||
    rebalanceBars === undefined ||
    !Number.isFinite(rebalanceBars)
  ) {
    const positions = simulation.positions;
    let nonFlatSum = 0;
    let nonFlatCount = 0;
    let rebal = 0;
    let prevPos = 0;
    for (let k = 0; k < positions.length; k += 1) {
      const pos = sanitize(positions[k]!);
      if (k > 0 && Math.abs(pos - prevPos) >= ACTIVE_POS_THRESHOLD - REBALANCE_POS_EPS) {
        rebal += 1;
      }
      if (Math.abs(pos) >= 1e-6) {
        nonFlatSum += Math.abs(pos);
        nonFlatCount += 1;
      }
      prevPos = pos;
    }
    if (meanAbsPosition === undefined || !Number.isFinite(meanAbsPosition)) {
      meanAbsPosition = nonFlatCount > 0 ? sanitize(nonFlatSum / nonFlatCount) : 0;
    }
    if (rebalanceBars === undefined || !Number.isFinite(rebalanceBars)) {
      rebalanceBars = rebal;
    }
  }

  const cleanMeanAbsPos = sanitize(meanAbsPosition);
  const normScale =
    cleanMeanAbsPos > 0 && cleanMeanAbsPos < 1
      ? 1 / Math.max(cleanMeanAbsPos, ACTIVE_POS_THRESHOLD)
      : 1;
  const normalizedMaxDrawdown =
    simulation.normalizedMaxDrawdown !== undefined &&
    Number.isFinite(simulation.normalizedMaxDrawdown)
      ? sanitize(simulation.normalizedMaxDrawdown)
      : computeMaxDrawdown(returns, normScale);

  return {
    meanAbsPosition: cleanMeanAbsPos,
    rebalanceBars: Math.max(0, Math.trunc(rebalanceBars)),
    normalizedMaxDrawdown,
  };
}

interface StrategyStats {
  returns: number[];
  mean: number;
  std: number;
  epochSharpe: number;
  annualizedSharpe: number;
  tStat: number;
  subWinPos: number;
  maxDrawdown: number;
  passedMaxDrawdown: boolean;
  passedSubWindows: boolean;
  passedTStat: boolean;
  passedGate: boolean;
}

export function scoreEpochStrategies(inputs: readonly EpochScoringInput[]): ScoredStrategy[] {
  const count = inputs.length;
  if (count === 0) {
    return [];
  }

  // Pass 1: Standalone OOS stats & hard anti-luck/anti-idle gate
  const stats: StrategyStats[] = new Array(count);
  const activePeerIndices: number[] = [];
  const passingIndices: number[] = [];

  for (let i = 0; i < count; i += 1) {
    const { genome, simulation } = inputs[i]!;
    const rawReturns = simulation.returns;
    const T = rawReturns.length;
    const returns = new Array<number>(T);
    for (let k = 0; k < T; k += 1) {
      returns[k] = sanitize(rawReturns[k]!);
    }

    const { mean, std } = sampleMeanStd(returns);
    const sqrtT = Math.sqrt(T);

    let epochSharpe = 0;
    let annualizedSharpe = 0;
    let tStat = 0;
    if (T >= 4 && std >= STD_EPS) {
      tStat = sanitize((mean * sqrtT) / std);
      epochSharpe = tStat;
      annualizedSharpe = sanitize((mean * SQRT_ANNUAL) / std);
    }

    const subWinPos = computeSubWindowsPositive(returns);
    const maxDrawdown = computeMaxDrawdown(returns);
    const { meanAbsPosition, rebalanceBars, normalizedMaxDrawdown } = derivePositionMetrics(
      simulation,
      returns,
    );
    const hasPositiveNetReturn =
      Number.isFinite(simulation.netReturnPct) && simulation.netReturnPct > 0;
    const passedMaxDrawdown = Math.max(maxDrawdown, normalizedMaxDrawdown) <= MAX_ALLOWED_DRAWDOWN;
    const passedSubWindows = subWinPos >= MIN_SUB_WINDOWS_POSITIVE;
    const passedTStat = T >= 4 && std >= STD_EPS && tStat >= MIN_T_STAT && hasPositiveNetReturn;
    const passedGate =
      T >= 4 &&
      simulation.activeBars >= MIN_ACTIVE_BARS &&
      simulation.totalTurnover >= MIN_TOTAL_TURNOVER &&
      meanAbsPosition >= MIN_MEAN_ABS_POSITION &&
      rebalanceBars >= MIN_REBALANCE_BARS &&
      std >= STD_EPS &&
      hasPositiveNetReturn &&
      passedMaxDrawdown &&
      passedSubWindows &&
      passedTStat;

    stats[i] = {
      returns,
      mean,
      std,
      epochSharpe,
      annualizedSharpe,
      tStat,
      subWinPos,
      maxDrawdown,
      passedMaxDrawdown,
      passedSubWindows,
      passedTStat,
      passedGate,
    };

    // Only protocol bots or gate-passing strategies enter the MMC peer reference pool so failing user Sybils cannot perturb rMeanPeer.
    if (
      T >= 4 &&
      std >= STD_EPS &&
      ((genome.origin !== 'user' && simulation.activeBars >= 1) || passedGate)
    ) {
      activePeerIndices.push(i);
    }
    if (passedGate) {
      passingIndices.push(i);
    }
  }

  // Pass 2: Leave-One-Out Orthogonal MMC
  const epochMmcs = new Float64Array(count);
  const annualizedMmcs = new Float64Array(count);

  for (let i = 0; i < count; i += 1) {
    const ri = stats[i]!.returns;
    const T = ri.length;
    if (T < 4) {
      continue;
    }

    const peerSum = new Float64Array(T);
    let peerCount = 0;
    for (let p = 0; p < activePeerIndices.length; p += 1) {
      const j = activePeerIndices[p]!;
      if (j === i) {
        continue;
      }
      const rj = stats[j]!.returns;
      if (rj.length !== T) {
        continue;
      }
      const invPeerStd = 1 / Math.max(stats[j]!.std, PEER_STD_FLOOR);
      peerCount += 1;
      for (let k = 0; k < T; k += 1) {
        peerSum[k] = peerSum[k]! + rj[k]! * invPeerStd;
      }
    }

    let rPerp: number[];
    if (peerCount === 0) {
      rPerp = ri;
    } else {
      const invPeers = 1 / peerCount;
      const rMeanPeer = new Float64Array(T);
      let dot = 0;
      let normSq = 0;
      for (let k = 0; k < T; k += 1) {
        const mp = peerSum[k]! * invPeers;
        rMeanPeer[k] = mp;
        dot += ri[k]! * mp;
        normSq += mp * mp;
      }
      const beta = normSq < NORM_SQ_EPS ? 0 : sanitize(dot / normSq);
      rPerp = new Array<number>(T);
      for (let k = 0; k < T; k += 1) {
        rPerp[k] = sanitize(ri[k]! - beta * rMeanPeer[k]!);
      }
    }

    const { mean: meanPerp, std: stdPerp } = sampleMeanStd(rPerp);
    if (stdPerp >= STD_EPS) {
      epochMmcs[i] = sanitize((meanPerp * Math.sqrt(T)) / stdPerp);
      annualizedMmcs[i] = sanitize((meanPerp * SQRT_ANNUAL) / stdPerp);
    }
  }

  // Pass 3: Cosine / Pearson Correlation Cluster Deduplication over passing strategies P
  const uniquenessArr = new Float64Array(count);
  const passingCount = passingIndices.length;

  if (passingCount > 0) {
    const centeredVectors: Float64Array[] = new Array(passingCount);
    const centeredNorms = new Float64Array(passingCount);

    for (let a = 0; a < passingCount; a += 1) {
      const idx = passingIndices[a]!;
      const st = stats[idx]!;
      const T = st.returns.length;
      const c = new Float64Array(T);
      let sq = 0;
      for (let k = 0; k < T; k += 1) {
        const v = st.returns[k]! - st.mean;
        c[k] = v;
        sq += v * v;
      }
      centeredVectors[a] = c;
      centeredNorms[a] = Math.sqrt(sq);
    }

    for (let a = 0; a < passingCount; a += 1) {
      const idxA = passingIndices[a]!;
      const vecA = centeredVectors[a]!;
      const normA = centeredNorms[a]!;
      let kSum = 1; // K_aa = 1

      for (let b = 0; b < passingCount; b += 1) {
        if (a === b) {
          continue;
        }
        const vecB = centeredVectors[b]!;
        const normB = centeredNorms[b]!;
        if (vecA.length !== vecB.length || normA < CORR_NORM_EPS || normB < CORR_NORM_EPS) {
          continue;
        }
        let dot = 0;
        for (let k = 0; k < vecA.length; k += 1) {
          dot += vecA[k]! * vecB[k]!;
        }
        const rho = clamp(dot / (normA * normB), -1, 1);
        if (rho > 0) {
          kSum += rho * rho;
        }
      }

      uniquenessArr[idxA] = sanitize(1 / kSum);
    }
  }

  // Pass 4: Assemble ScoredStrategy records using epoch-horizon Sharpe & MMC
  const results: ScoredStrategy[] = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const { genome, simulation } = inputs[i]!;
    const st = stats[i]!;
    const epochMmc = epochMmcs[i]!;
    const annualizedMmc = annualizedMmcs[i]!;
    const uniqueness = st.passedGate ? uniquenessArr[i]! : 0;

    // Quality score strictly uses epoch-horizon Sharpe and epoch-horizon MMC (never saturated annualized Sharpe)
    const qualityScore = st.passedGate
      ? sanitize(Math.max(0, 0.45 * clamp(st.epochSharpe, 0, 6) + 0.55 * clamp(epochMmc, 0, 6)))
      : 0;

    const pureSkillWeight =
      st.passedGate && qualityScore > 0 ? sanitize(uniqueness * Math.pow(qualityScore, 1.5)) : 0;
    const stakeBackedWeight =
      st.passedGate && qualityScore > 0 ? sanitize(uniqueness * qualityScore) : 0;

    results[i] = {
      genome,
      simulation,
      epochSharpe: st.epochSharpe,
      annualizedSharpe: st.annualizedSharpe,
      tStat: st.tStat,
      epochMmc,
      annualizedMmc,
      subWinPos: st.subWinPos,
      subWindowPosRatio: st.subWinPos / 4,
      maxDrawdown: st.maxDrawdown,
      returnStd: st.std,
      passedMaxDrawdown: st.passedMaxDrawdown,
      passedSubWindows: st.passedSubWindows,
      passedTStat: st.passedTStat,
      passedGate: st.passedGate,
      uniqueness,
      qualityScore,
      pureSkillWeight,
      stakeBackedWeight,
    };
  }

  return results;
}
