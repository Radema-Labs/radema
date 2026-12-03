import {
  ASSETS,
  type AssetSymbol,
  type ConvictionBand,
  type EnsembleBias,
  type EnsembleContributor,
  type EnsembleSignal,
  type EnsembleSourceMode,
  type ScoredStrategy,
  type VolRegime,
} from '../types.js';

export interface ComputeEnsembleSignalsParams {
  genomes: readonly ScoredStrategy[];
  currentPositions: Record<string, number>;
  assetVolRatios: Record<AssetSymbol, number>;
  unlocked: boolean;
}

const LONG_BIAS_THRESHOLD = 0.1;
const SHORT_BIAS_THRESHOLD = -0.1;
const MAX_VERIFIED_CONTRIBUTORS = 8;
const MAX_WARMUP_CONTRIBUTORS = 4;

function sanitize(value: number): number {
  return Number.isFinite(value) && value !== 0 ? value : 0;
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function classifyVolRegime(volRatio: number): VolRegime {
  if (volRatio < 0.75) {
    return 'CALM';
  }
  if (volRatio <= 1.35) {
    return 'NORMAL';
  }
  if (volRatio <= 2.0) {
    return 'ELEVATED';
  }
  return 'STRESS';
}

function classifyBias(consensusPos: number): EnsembleBias {
  if (consensusPos > LONG_BIAS_THRESHOLD) {
    return 'LONG';
  }
  if (consensusPos < SHORT_BIAS_THRESHOLD) {
    return 'SHORT';
  }
  return 'NEUTRAL';
}

function classifyConvictionBand(conviction: number): ConvictionBand {
  if (conviction >= 65) {
    return 'HIGH';
  }
  if (conviction >= 30) {
    return 'MEDIUM';
  }
  return 'LOW';
}

export function computeEnsembleSignals(
  params: ComputeEnsembleSignalsParams,
): EnsembleSignal[] {
  const { genomes, currentPositions, assetVolRatios, unlocked } = params;

  return ASSETS.map((asset): EnsembleSignal => {
    const rawVolRatio = assetVolRatios[asset];
    const volRatio = Number.isFinite(rawVolRatio) && rawVolRatio > 0 ? rawVolRatio : 1;
    const volRegime = classifyVolRegime(volRatio);

    const forAsset = genomes.filter((g) => g.genome.asset === asset);
    const verified = forAsset.filter((g) => g.passedGate && g.qualityScore > 0);

    let mode: EnsembleSourceMode;
    let selected: ScoredStrategy[];

    if (verified.length > 0) {
      mode = 'VERIFIED_OOS';
      selected = [...verified]
        .sort((a, b) => {
          if (b.qualityScore !== a.qualityScore) {
            return b.qualityScore - a.qualityScore;
          }
          if (b.epochSharpe !== a.epochSharpe) {
            return b.epochSharpe - a.epochSharpe;
          }
          return a.genome.id.localeCompare(b.genome.id);
        })
        .slice(0, MAX_VERIFIED_CONTRIBUTORS);
    } else {
      mode = 'BENCHMARK_WARMUP';
      selected = [...forAsset]
        .sort((a, b) => {
          if (b.epochSharpe !== a.epochSharpe) {
            return b.epochSharpe - a.epochSharpe;
          }
          if (b.simulation.netReturnPct !== a.simulation.netReturnPct) {
            return b.simulation.netReturnPct - a.simulation.netReturnPct;
          }
          return a.genome.id.localeCompare(b.genome.id);
        })
        .slice(0, MAX_WARMUP_CONTRIBUTORS);
    }

    if (selected.length === 0) {
      return {
        asset,
        mode,
        bias: 'NEUTRAL',
        consensusPos: unlocked ? 0 : null,
        agreement: 0,
        conviction: unlocked ? 0 : null,
        convictionBand: 'LOW',
        volRegime,
        volRatio,
        contributingCount: 0,
        unlocked,
        contributors: [],
      };
    }

    const rawWeights = selected.map((g) =>
      mode === 'VERIFIED_OOS'
        ? Math.max(1e-6, sanitize(g.uniqueness * g.qualityScore))
        : Math.max(0.1, 1 + clamp(sanitize(g.epochSharpe), -0.9, 5)),
    );
    const totalWeight = rawWeights.reduce((acc, w) => acc + w, 0);

    let weightedPos = 0;
    let weightedAbsPos = 0;
    const contributors: EnsembleContributor[] = [];

    for (let i = 0; i < selected.length; i += 1) {
      const g = selected[i]!;
      const normWeight = totalWeight > 0 ? rawWeights[i]! / totalWeight : 1 / selected.length;
      const overridePos = currentPositions[g.genome.id];
      const pos = clamp(
        sanitize(overridePos !== undefined ? overridePos : g.simulation.lastSignal),
        -1,
        1,
      );
      weightedPos += normWeight * pos;
      weightedAbsPos += normWeight * Math.abs(pos);
      contributors.push({
        strategyId: g.genome.id,
        name: g.genome.name,
        weight: normWeight,
        position: pos,
        qualityScore: g.qualityScore,
      });
    }

    const consensusPos = clamp(sanitize(weightedPos), -1, 1);
    const agreement =
      weightedAbsPos > 1e-9 ? clamp(Math.abs(weightedPos) / weightedAbsPos, 0, 1) : 0;
    const bias = classifyBias(consensusPos);
    const modeScale = mode === 'VERIFIED_OOS' ? 100 : 60;
    const rawConviction = Math.round(
      clamp(Math.abs(consensusPos) * (0.5 + 0.5 * agreement) * modeScale, 0, 100),
    );
    const convictionBand = classifyConvictionBand(rawConviction);

    if (!unlocked) {
      return {
        asset,
        mode,
        bias,
        consensusPos: null,
        agreement,
        conviction: null,
        convictionBand,
        volRegime,
        volRatio,
        contributingCount: selected.length,
        unlocked: false,
        contributors: [],
      };
    }

    return {
      asset,
      mode,
      bias,
      consensusPos,
      agreement,
      conviction: rawConviction,
      convictionBand,
      volRegime,
      volRatio,
      contributingCount: selected.length,
      unlocked: true,
      contributors,
    };
  });
}
