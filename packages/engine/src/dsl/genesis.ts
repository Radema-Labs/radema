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
      'Fades stretched HYPE perpetual funding rates and short-term price z-score dislocations to harvest carry and mean reversion.',
    asset: 'HYPE',
    formula: 'ntz(tanh(-0.85 * funding_z(24) - 0.55 * zscore(24) - 0.3 * funding()), 0.14)',
    stopLossBps: 200,
    cooldownBars: 4,
  },
  {
    id: 'GEN-002',
    name: 'Orderflow & Volume Breakout',
    description:
      'Detects HYPE volume expansion regimes and scales directional candle orderflow pressure with short-horizon EMA confirmation.',
    asset: 'HYPE',
    formula:
      'ntz(tanh(if_gt(volume_z(24), 0.75, 2.2 * pressure(6) + 1.5 * ema(12), 0.6 * pressure(12))), 0.16)',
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
      'ntz(tanh(if_gt(hl_range(12), 1.45 * hl_range(72), 0.25 * sign(ret(18)), 18 * ema(24) + 12 * ret(12))), 0.14)',
    stopLossBps: 175,
    cooldownBars: 6,
  },
  {
    id: 'GEN-004',
    name: 'HYPE/BTC Beta Residual',
    description:
      'Mean-reverts HYPE idiosyncratic returns relative to rolling BTC beta while aligning with intrabar orderflow pressure and funding shifts.',
    asset: 'HYPE',
    formula:
      'ntz(tanh(-22 * beta_spread(BTC, 24) + 0.45 * pressure(8) - 0.35 * funding_delta(4)), 0.15)',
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
      'ntz(clip(if_gt(abs(funding_delta(3)), 0.15, -1.2 * sign(funding_delta(3)) * abs(zscore(18)), 10 * ema(18)), -1, 1), 0.14)',
    stopLossBps: 250,
    cooldownBars: 5,
  },
  {
    id: 'GEN-006',
    name: 'Multi-TF Vol-Scaled Scalper',
    description:
      'Combines medium-horizon ETH trend with short-horizon z-score pullbacks, inversely scaled by realized volatility.',
    asset: 'ETH',
    formula: 'ntz(tanh((14 * ema(36) - 0.45 * zscore(12)) / max(vol(24) * 180, 0.5)), 0.14)',
    stopLossBps: 150,
    cooldownBars: 3,
  },
  {
    id: 'GEN-007',
    name: 'NVDA/SP500 AI Beta Residual',
    description:
      'Mean-reverts Nvidia 24/7 perp idiosyncratic returns relative to rolling S&P 500 beta while aligning with intrabar orderflow pressure and VWAP reversion.',
    asset: 'NVDA',
    formula: 'ntz(tanh(-22 * beta_spread(SP500, 24) + 0.55 * pressure(8) - 0.35 * vwap_z(18)), 0.14)',
    stopLossBps: 200,
    cooldownBars: 4,
  },
  {
    id: 'GEN-008',
    name: 'TSLA Mean-Reversion Shield',
    description:
      'Fades stretched Tesla 24/7 perp VWAP and z-score dislocations confirmed by asymmetric liquidation wick sweeps under a Fee-Shield deadband.',
    asset: 'TSLA',
    formula: 'ntz(tanh(-0.75 * vwap_z(24) - 0.55 * zscore(18) + 1.15 * wick_skew(6)), 0.15)',
    stopLossBps: 250,
    cooldownBars: 4,
  },
  {
    id: 'GEN-009',
    name: 'S&P 500 Macro Trend Drift',
    description:
      'Rides clean S&P 500 24/7 perpetual trend regimes gated by Kaufman efficiency while mean-reverting choppy macro ranges.',
    asset: 'SP500',
    formula:
      'ntz(tanh(if_gt(efficiency(18), 0.32, 18 * ema(24) + 12 * ret(12), -0.45 * zscore(18))), 0.14)',
    stopLossBps: 150,
    cooldownBars: 5,
  },
  {
    id: 'GEN-010',
    name: 'Brent Oil Shock Momentum',
    description:
      'Captures Brent Oil 24/7 macro shock breakouts via Parkinson range expansion, volume surges, and directional candle pressure.',
    asset: 'OIL',
    formula:
      'ntz(tanh(if_gt(hl_range(12), 1.35 * hl_range(72), 16 * ret(12) + 1.8 * pressure(6), 0.65 * volume_z(24) * sign(ret(12)) + 10 * ema(18))), 0.14)',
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
