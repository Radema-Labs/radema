import type { AssetSymbol, StrategyGenome } from '../types.js';
import { parseRademaDSL } from './parser.js';
import { canonicalPrint } from './printer.js';

interface GenesisSeedSpec {
  id: string;
  name: string;
  description: string;
  asset: AssetSymbol;
  formula: string;
  stopLossBps: number;
  cooldownBars: number;
}

const GENESIS_SPECS: readonly GenesisSeedSpec[] = [
  {
    id: 'GEN-001',
    name: 'Funding Carry & Mean-Rev',
    description:
      'Fades stretched HYPE perpetual funding rates and medium-horizon price z-score dislocations to harvest carry and mean reversion.',
    asset: 'HYPE',
    formula: 'ntz(tanh(-0.8 * funding_z(24) - 0.55 * zscore(24) - 0.3 * funding()), 0.32)',
    stopLossBps: 200,
    cooldownBars: 4,
  },
  {
    id: 'GEN-002',
    name: 'Orderflow & Volume Breakout',
    description:
      'Detects HYPE volume expansion regimes and scales directional candle orderflow pressure with medium-horizon EMA confirmation.',
    asset: 'HYPE',
    formula:
      'ntz(tanh(if_gt(volume_z(24), 0.8, 1.8 * pressure(12) + 1.6 * ema(18), 0.65 * pressure(18) + 1.1 * ema(24))), 0.34)',
    stopLossBps: 225,
    cooldownBars: 3,
  },
  {
    id: 'GEN-003',
    name: 'Parkinson Vol-Regime Trend',
    description:
      'Uses normalized high-low Parkinson range expansion to throttle BTC exposure during shock regimes while riding smooth trend regimes.',
    asset: 'BTC',
    formula:
      'ntz(tanh(if_gt(hl_range(16), 1.45 * hl_range(72), 0.3 * sign(ema(18)), 18 * ema(24) + 12 * ret(18))), 0.32)',
    stopLossBps: 175,
    cooldownBars: 6,
  },
  {
    id: 'GEN-004',
    name: 'HYPE/BTC Beta Residual',
    description:
      'Mean-reverts HYPE idiosyncratic returns relative to rolling BTC beta while aligning with smoothed intrabar orderflow pressure and funding shifts.',
    asset: 'HYPE',
    formula:
      'ntz(tanh(-22 * beta_spread(BTC, 24) + 0.45 * pressure(12) - 0.35 * funding_delta(4)), 0.32)',
    stopLossBps: 225,
    cooldownBars: 4,
  },
  {
    id: 'GEN-005',
    name: 'Funding-Shock Reversal',
    description:
      'Fades abrupt SOL hourly funding rate shocks when paired with price extension, defaulting to medium-horizon EMA momentum in calm regimes.',
    asset: 'SOL',
    formula:
      'ntz(clip(if_gt(abs(funding_delta(3)), 0.15, -1.2 * sign(funding_delta(3)) * abs(zscore(18)), 12 * ema(24)), -1, 1), 0.32)',
    stopLossBps: 250,
    cooldownBars: 5,
  },
  {
    id: 'GEN-006',
    name: 'Multi-TF Vol-Scaled Scalper',
    description:
      'Combines medium-horizon ETH trend with smoothed z-score pullbacks, inversely scaled by realized volatility.',
    asset: 'ETH',
    formula: 'ntz(tanh((15 * ema(36) - 0.45 * zscore(18)) / max(vol(24) * 180, 0.5)), 0.34)',
    stopLossBps: 150,
    cooldownBars: 3,
  },
  {
    id: 'GEN-007',
    name: 'NVDA/SP500 AI Beta Residual',
    description:
      'Mean-reverts Nvidia 24/7 perp idiosyncratic returns relative to rolling S&P 500 beta while aligning with smoothed orderflow pressure and VWAP reversion.',
    asset: 'NVDA',
    formula: 'ntz(tanh(-22 * beta_spread(SP500, 24) + 0.5 * pressure(14) - 0.35 * vwap_z(24)), 0.34)',
    stopLossBps: 200,
    cooldownBars: 4,
  },
  {
    id: 'GEN-008',
    name: 'TSLA Mean-Reversion Shield',
    description:
      'Fades stretched Tesla 24/7 perp VWAP and z-score dislocations confirmed by smoothed liquidation wick sweeps under a calibrated Fee-Shield deadband.',
    asset: 'TSLA',
    formula: 'ntz(tanh(-0.75 * vwap_z(24) - 0.55 * zscore(24) + 0.9 * wick_skew(14)), 0.36)',
    stopLossBps: 250,
    cooldownBars: 4,
  },
  {
    id: 'GEN-009',
    name: 'S&P 500 Macro Trend Drift',
    description:
      'Rides clean S&P 500 24/7 perpetual trend regimes gated by Kaufman efficiency while mean-reverting choppy macro ranges under a calibrated Fee-Shield band.',
    asset: 'SP500',
    formula:
      'ntz(tanh(if_gt(efficiency(20), 0.32, 20 * ema(28) + 12 * ret(18), -0.45 * zscore(24))), 0.36)',
    stopLossBps: 150,
    cooldownBars: 5,
  },
  {
    id: 'GEN-010',
    name: 'Brent Oil Shock Momentum',
    description:
      'Captures Brent Oil 24/7 macro shock breakouts via Parkinson range expansion, smoothed volume surges, and directional momentum under a calibrated Fee-Shield band.',
    asset: 'OIL',
    formula:
      'ntz(tanh(if_gt(hl_range(14), 1.35 * hl_range(72), 18 * ema(18) + 1.4 * pressure(12), 0.6 * volume_z(24) * sign(ret(16)) + 12 * ema(24))), 0.36)',
    stopLossBps: 225,
    cooldownBars: 4,
  },
];

function buildGenesisGenome(spec: GenesisSeedSpec): StrategyGenome {
  const { ast } = parseRademaDSL(spec.formula);
  const canonicalDsl = canonicalPrint(ast);
  return Object.freeze({
    id: spec.id,
    name: spec.name,
    description: spec.description,
    asset: spec.asset,
    dsl: canonicalDsl,
    stopLossBps: spec.stopLossBps,
    cooldownBars: spec.cooldownBars,
    origin: 'genesis' as const,
    generation: 0,
    parentIds: [],
  });
}

export const GENESIS_GENOMES: readonly StrategyGenome[] = Object.freeze(
  GENESIS_SPECS.map(buildGenesisGenome),
);
