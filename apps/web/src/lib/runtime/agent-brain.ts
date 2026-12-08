import {
  ASSETS,
  createFeatureContext,
  parseRademaDSL,
  type AlignedMarketBundle,
  type AssetSymbol,
  type AstNode,
  type FeatureAstNode,
  type FeatureContext,
  type ScoredStrategy,
} from '@radema/engine';
import type {
  AgentBrainSnapshot,
  AgentTradeMarker,
  BrainFeatureReading,
  LiveAnchor,
  RecentCandle,
} from '@/lib/repo/types';

const LIVE_POS_THRESHOLD = 0.05;
const MAX_BRAIN_INPUTS = 5;

function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

function toDiscreteSide(raw: number | undefined): -1 | 0 | 1 {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  if (raw > LIVE_POS_THRESHOLD) return 1;
  if (raw < -LIVE_POS_THRESHOLD) return -1;
  return 0;
}

function formatSignedNumber(value: number, digits: number): string {
  if (!Number.isFinite(value)) return '0';
  const normalized = Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value;
  const sign = normalized > 0 ? '+' : '';
  return `${sign}${normalized.toFixed(digits)}`;
}

export function canonicalFeatureKey(node: FeatureAstNode): string {
  switch (node.kind) {
    case 'funding':
      return 'funding()';
    case 'basis':
      return 'basis()';
    case 'feat1n':
      return `${node.fn}(${node.n})`;
    case 'beta_spread':
      return `beta_spread(${node.refAsset}, ${node.n})`;
    case 'lead_ret':
      return `lead_ret(${node.refAsset}, ${node.n})`;
  }
}

export function extractAstFeatureLeaves(ast: AstNode): FeatureAstNode[] {
  const seen = new Set<string>();
  const leaves: FeatureAstNode[] = [];

  const visit = (node: AstNode): void => {
    switch (node.kind) {
      case 'num':
        return;
      case 'neg':
        visit(node.arg);
        return;
      case 'bin':
        visit(node.left);
        visit(node.right);
        return;
      case 'fn1':
        visit(node.arg);
        return;
      case 'fn2':
        visit(node.a);
        visit(node.b);
        return;
      case 'clip':
        visit(node.x);
        visit(node.lo);
        visit(node.hi);
        return;
      case 'if_gt':
        visit(node.a);
        visit(node.b);
        visit(node.thenBranch);
        visit(node.elseBranch);
        return;
      case 'ntz':
        visit(node.x);
        return;
      case 'funding':
      case 'basis':
      case 'feat1n':
      case 'beta_spread':
      case 'lead_ret': {
        const key = canonicalFeatureKey(node);
        if (!seen.has(key)) {
          seen.add(key);
          leaves.push(node);
        }
        return;
      }
    }
  };

  visit(ast);
  return leaves;
}

export function formatFeatureReading(
  node: FeatureAstNode,
  rawValue: number,
): BrainFeatureReading {
  const safeRaw = Number.isFinite(rawValue) ? rawValue : 0;
  const key = canonicalFeatureKey(node);

  if (node.kind === 'funding') {
    // engine features.ts stores funding() in bps (hourlyRate * 1e4).
    // Guard against both raw rate (< 0.01) and bps-scaled values cleanly.
    const normalized = clamp(Math.tanh(safeRaw * 1.25), -1, 1);
    const polarity: BrainFeatureReading['polarity'] =
      normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral';
    return {
      key,
      label: 'Hourly Funding',
      rawValue: safeRaw,
      displayValue: `${formatSignedNumber(safeRaw, 2)} bps`,
      normalized,
      polarity,
    };
  }

  if (node.kind === 'basis') {
    const normalized = clamp(Math.tanh(safeRaw * 0.2), -1, 1);
    const polarity: BrainFeatureReading['polarity'] =
      normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral';
    return {
      key,
      label: 'Perp Basis',
      rawValue: safeRaw,
      displayValue: `${formatSignedNumber(safeRaw, 2)} bps`,
      normalized,
      polarity,
    };
  }

  if (node.kind === 'beta_spread') {
    const normalized = clamp(Math.tanh(safeRaw * 150), -1, 1);
    const polarity: BrainFeatureReading['polarity'] =
      normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral';
    return {
      key,
      label: `${node.refAsset} Beta Spread (${node.n}m)`,
      rawValue: safeRaw,
      displayValue: `${formatSignedNumber(safeRaw * 100, 2)}%`,
      normalized,
      polarity,
    };
  }

  if (node.kind === 'lead_ret') {
    const normalized = clamp(Math.tanh(safeRaw * 150), -1, 1);
    const polarity: BrainFeatureReading['polarity'] =
      normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral';
    return {
      key,
      label: `${node.refAsset} Lead Return (${node.n}m)`,
      rawValue: safeRaw,
      displayValue: `${formatSignedNumber(safeRaw * 100, 2)}%`,
      normalized,
      polarity,
    };
  }

  switch (node.fn) {
    case 'ret': {
      const normalized = clamp(Math.tanh(safeRaw * 150), -1, 1);
      return {
        key,
        label: `Price Return (${node.n}m)`,
        rawValue: safeRaw,
        displayValue: `${formatSignedNumber(safeRaw * 100, 2)}%`,
        normalized,
        polarity: normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral',
      };
    }
    case 'ema': {
      const normalized = clamp(Math.tanh(safeRaw * 200), -1, 1);
      return {
        key,
        label: `EMA Trend (${node.n}m)`,
        rawValue: safeRaw,
        displayValue: `${formatSignedNumber(safeRaw * 100, 2)}%`,
        normalized,
        polarity: normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral',
      };
    }
    case 'zscore': {
      const normalized = clamp(Math.tanh(safeRaw * 0.5), -1, 1);
      return {
        key,
        label: `Price Z-Score (${node.n}m)`,
        rawValue: safeRaw,
        displayValue: `${formatSignedNumber(safeRaw, 2)}σ`,
        normalized,
        polarity: normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral',
      };
    }
    case 'funding_z': {
      const normalized = clamp(Math.tanh(safeRaw * 0.5), -1, 1);
      return {
        key,
        label: `Funding Z-Score (${node.n}h)`,
        rawValue: safeRaw,
        displayValue: `${formatSignedNumber(safeRaw, 2)}σ`,
        normalized,
        polarity: normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral',
      };
    }
    case 'volume_z': {
      const normalized = clamp(Math.tanh(safeRaw * 0.5), -1, 1);
      return {
        key,
        label: `Volume Z-Score (${node.n}m)`,
        rawValue: safeRaw,
        displayValue: `${formatSignedNumber(safeRaw, 2)}σ`,
        normalized,
        polarity: normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral',
      };
    }
    case 'pressure': {
      const normalized = clamp(safeRaw, -1, 1);
      return {
        key,
        label: `Orderflow Pressure (${node.n}m)`,
        rawValue: safeRaw,
        displayValue: formatSignedNumber(safeRaw, 2),
        normalized,
        polarity: normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral',
      };
    }
    case 'hl_range': {
      const normalized = clamp(Math.tanh(safeRaw * 150), -1, 1);
      return {
        key,
        label: `High-Low Range (${node.n}m)`,
        rawValue: safeRaw,
        displayValue: `${(Math.max(0, safeRaw) * 100).toFixed(2)}%`,
        normalized,
        polarity: 'neutral',
      };
    }
    case 'vol': {
      const normalized = clamp(Math.tanh(safeRaw * 150), -1, 1);
      return {
        key,
        label: `Realized Vol (${node.n}m)`,
        rawValue: safeRaw,
        displayValue: `${(Math.max(0, safeRaw) * 100).toFixed(2)}%`,
        normalized,
        polarity: 'neutral',
      };
    }
    case 'funding_delta': {
      const normalized = clamp(Math.tanh(safeRaw * 2), -1, 1);
      return {
        key,
        label: `Funding Shift (${node.n}h)`,
        rawValue: safeRaw,
        displayValue: `${formatSignedNumber(safeRaw, 2)} bps`,
        normalized,
        polarity: normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral',
      };
    }
    case 'basis_z': {
      const normalized = clamp(Math.tanh(safeRaw * 0.5), -1, 1);
      return {
        key,
        label: `Basis Z-Score (${node.n}h)`,
        rawValue: safeRaw,
        displayValue: `${formatSignedNumber(safeRaw, 2)}σ`,
        normalized,
        polarity: normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral',
      };
    }
    case 'efficiency': {
      const clamped = clamp(safeRaw, 0, 1);
      return {
        key,
        label: `Trend Efficiency (${node.n}m)`,
        rawValue: safeRaw,
        displayValue: `${(clamped * 100).toFixed(0)}%`,
        normalized: clamped,
        polarity: 'neutral',
      };
    }
    case 'vwap_z': {
      const normalized = clamp(Math.tanh(safeRaw * 0.5), -1, 1);
      return {
        key,
        label: `VWAP Z-Score (${node.n}m)`,
        rawValue: safeRaw,
        displayValue: `${formatSignedNumber(safeRaw, 2)}σ`,
        normalized,
        polarity: normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral',
      };
    }
    case 'wick_skew': {
      const normalized = clamp(safeRaw, -1, 1);
      return {
        key,
        label: `Wick Skew (${node.n}m)`,
        rawValue: safeRaw,
        displayValue: formatSignedNumber(safeRaw, 2),
        normalized,
        polarity: normalized > 0.08 ? 'bullish' : normalized < -0.08 ? 'bearish' : 'neutral',
      };
    }
  }
}

const PRESERVED_UPPERCASE_TOKENS =
  /\b(btc|eth|sol|hype|nvda|tsla|sp500|oil|brent|hip3|nyse|vwap|ema|atr)\b/gi;

function preserveTickersAndAcronyms(label: string): string {
  return label.replace(PRESERVED_UPPERCASE_TOKENS, (token) => token.toUpperCase());
}

function describeFeaturePhrase(reading: BrainFeatureReading): string {
  const key = reading.key;
  if (key.startsWith('funding_z')) {
    if (reading.rawValue > 0.75) return `stretched funding (${reading.displayValue})`;
    if (reading.rawValue < -0.75) return `negative funding (${reading.displayValue})`;
    return `funding z-score (${reading.displayValue})`;
  }
  if (key === 'funding()') {
    return `${reading.rawValue >= 0 ? 'positive' : 'negative'} hourly funding (${reading.displayValue})`;
  }
  if (key.startsWith('funding_delta')) {
    return `${reading.rawValue >= 0 ? 'rising' : 'falling'} funding shift (${reading.displayValue})`;
  }
  if (key.startsWith('zscore')) {
    if (reading.rawValue > 0.75) return `extended price z-score (${reading.displayValue})`;
    if (reading.rawValue < -0.75) return `oversold price z-score (${reading.displayValue})`;
    return `price z-score (${reading.displayValue})`;
  }
  if (key.startsWith('pressure')) {
    if (reading.rawValue > 0.1) return `bullish orderflow (${reading.displayValue})`;
    if (reading.rawValue < -0.1) return `bearish orderflow (${reading.displayValue})`;
    return `balanced orderflow (${reading.displayValue})`;
  }
  if (key.startsWith('ema')) {
    return `${reading.rawValue >= 0 ? 'upward' : 'downward'} EMA trend (${reading.displayValue})`;
  }
  if (key.startsWith('ret')) {
    return `${reading.rawValue >= 0 ? 'positive' : 'negative'} momentum (${reading.displayValue})`;
  }
  if (key.startsWith('volume_z')) {
    return `${reading.rawValue > 0.5 ? 'elevated' : 'muted'} volume (${reading.displayValue})`;
  }
  if (key.startsWith('hl_range')) {
    return `high-low range (${reading.displayValue})`;
  }
  if (key.startsWith('vol(')) {
    return `realized volatility (${reading.displayValue})`;
  }
  if (key.startsWith('basis_z')) {
    if (reading.rawValue > 0.75) return `elevated perp basis (${reading.displayValue})`;
    if (reading.rawValue < -0.75) return `discounted perp basis (${reading.displayValue})`;
    return `perp basis z-score (${reading.displayValue})`;
  }
  if (key === 'basis()') {
    return `${reading.rawValue >= 0 ? 'positive' : 'negative'} perp basis (${reading.displayValue})`;
  }
  if (key.startsWith('efficiency')) {
    return `${reading.rawValue >= 0.4 ? 'clean directional' : 'choppy'} efficiency (${reading.displayValue})`;
  }
  if (key.startsWith('vwap_z')) {
    if (reading.rawValue > 0.75) return `stretched above VWAP (${reading.displayValue})`;
    if (reading.rawValue < -0.75) return `stretched below VWAP (${reading.displayValue})`;
    return `VWAP z-score (${reading.displayValue})`;
  }
  if (key.startsWith('wick_skew')) {
    if (reading.rawValue > 0.15) return `lower-wick rejection (${reading.displayValue})`;
    if (reading.rawValue < -0.15) return `upper-wick rejection (${reading.displayValue})`;
    return `balanced wick skew (${reading.displayValue})`;
  }
  return `${preserveTickersAndAcronyms(reading.label)} (${reading.displayValue})`;
}

export function synthesizePlainThought(params: {
  asset: AssetSymbol;
  inputs: readonly BrainFeatureReading[];
  conviction: number;
  livePosition: -1 | 0 | 1;
  stopLossBps: number;
}): string {
  const { asset, inputs, conviction, livePosition, stopLossBps } = params;
  const top1 = inputs[0];
  const top2 = inputs[1];

  if (livePosition === 0) {
    if (top1 && Math.abs(top1.normalized) >= 0.18) {
      return `Tracking ${asset} ${describeFeaturePhrase(top1)} — conviction below entry threshold, staying FLAT on 1m closed bars.`;
    }
    return `Signals mixed across ${asset} sensors — staying FLAT while scanning 1m closed bars.`;
  }

  const sideLabel = livePosition > 0 ? 'LONG' : 'SHORT';
  const weightPct = Math.max(1, Math.round(Math.abs(conviction) * 100));
  const stopPct = (Math.max(0, stopLossBps) / 100).toFixed(1);

  if (top1 && top2) {
    return `Reading ${describeFeaturePhrase(top1)} and ${describeFeaturePhrase(top2)} on ${asset} — holding ${weightPct}% ${sideLabel} with ${stopPct}% stop.`;
  }
  if (top1) {
    return `Reading ${describeFeaturePhrase(top1)} on ${asset} — holding ${weightPct}% ${sideLabel} with ${stopPct}% stop.`;
  }
  return `Systematic signal active on ${asset} — holding ${weightPct}% ${sideLabel} with ${stopPct}% stop.`;
}

export function buildRecentCandlesFromBundle(
  bundle: AlignedMarketBundle,
  evalBars: number,
): Partial<Record<AssetSymbol, RecentCandle[]>> {
  const result: Partial<Record<AssetSymbol, RecentCandle[]>> = {};

  for (const asset of ASSETS) {
    const series = bundle.series[asset];
    if (!series) continue;
    const start = Math.max(0, series.evalStartIndex);
    const slice = series.candles.slice(start, start + evalBars);
    const cleaned: RecentCandle[] = [];

    for (const bar of slice) {
      if (
        Number.isFinite(bar.t) &&
        Number.isFinite(bar.o) &&
        Number.isFinite(bar.h) &&
        Number.isFinite(bar.l) &&
        Number.isFinite(bar.c) &&
        Number.isFinite(bar.v) &&
        bar.o > 0 &&
        bar.h > 0 &&
        bar.l > 0 &&
        bar.c > 0 &&
        bar.v >= 0
      ) {
        cleaned.push({
          t: bar.t,
          o: bar.o,
          h: bar.h,
          l: bar.l,
          c: bar.c,
          v: bar.v,
        });
      }
    }
    result[asset] = cleaned;
  }

  return result;
}

export function extractAgentBrain(params: {
  item: ScoredStrategy;
  bundle: AlignedMarketBundle;
  featureContext?: FeatureContext;
  liveAnchor?: LiveAnchor;
}): AgentBrainSnapshot | null {
  const { item, bundle, liveAnchor } = params;
  // Security invariant: NEVER extract live brain telemetry for sealed user strategies.
  if (item.genome.origin === 'user') {
    return null;
  }

  const asset = item.genome.asset;
  const series = bundle.series[asset];
  if (!series || series.candles.length === 0) {
    return null;
  }

  let ast: AstNode;
  try {
    ast = parseRademaDSL(item.genome.dsl).ast;
  } catch {
    return null;
  }

  const ctx = params.featureContext ?? createFeatureContext(bundle);
  const candles = series.candles;
  const evalStart = series.evalStartIndex;
  const positions = item.simulation.positions;
  const timestamps = item.simulation.timestamps;
  const evalLen = positions.length;
  const lastBarIdx =
    evalLen > 0
      ? Math.max(0, Math.min(evalStart + evalLen - 1, candles.length - 1))
      : Math.max(0, candles.length - 1);

  const leaves = extractAstFeatureLeaves(ast);
  const inputs: BrainFeatureReading[] = leaves
    .map((leaf) => {
      const rawSeries = ctx.getFeatureSeries(asset, leaf);
      const rawVal = lastBarIdx >= 0 && lastBarIdx < rawSeries.length ? (rawSeries[lastBarIdx] ?? 0) : 0;
      return formatFeatureReading(leaf, rawVal);
    })
    .sort((a, b) => Math.abs(b.normalized) - Math.abs(a.normalized) || a.key.localeCompare(b.key))
    .slice(0, MAX_BRAIN_INPUTS);

  const conviction = clamp(
    liveAnchor && Number.isFinite(liveAnchor.positionWeight)
      ? liveAnchor.positionWeight
      : Number.isFinite(item.simulation.lastSignal)
        ? item.simulation.lastSignal
        : 0,
    -1,
    1,
  );
  const livePosition: -1 | 0 | 1 = liveAnchor
    ? liveAnchor.livePosition
    : toDiscreteSide(conviction);

  const tradeMarkers: AgentTradeMarker[] = [];
  for (let i = 0; i < evalLen; i += 1) {
    const prevSide: -1 | 0 | 1 = i === 0 ? 0 : toDiscreteSide(positions[i - 1]);
    const currSide = toDiscreteSide(positions[i]);
    if (currSide === prevSide) continue;

    // Exact zero-lookahead alignment with simulator.ts: positions[i] fills at candles[evalStart + i - 1].c
    const fillCandleIdx = Math.max(0, Math.min(evalStart + i - 1, candles.length - 1));
    const fillPrice = candles[fillCandleIdx]?.c ?? 0;
    if (!Number.isFinite(fillPrice) || fillPrice <= 0) continue;

    const barCandleIdx = Math.max(0, Math.min(evalStart + i, candles.length - 1));
    const timestampMs = timestamps[i] ?? candles[barCandleIdx]?.t ?? bundle.cutoffMs;
    const side: AgentTradeMarker['side'] =
      currSide === 1 ? 'LONG' : currSide === -1 ? 'SHORT' : 'CLOSE';

    tradeMarkers.push({
      barIndex: i,
      timestampMs,
      price: fillPrice,
      side,
    });
  }

  const dominantDriver = inputs[0]?.label ?? 'Systematic Signal';
  const plainThought = synthesizePlainThought({
    asset,
    inputs,
    conviction,
    livePosition,
    stopLossBps: item.genome.stopLossBps,
  });

  return {
    strategyId: item.genome.id,
    asset,
    inputs,
    conviction,
    livePosition,
    dominantDriver,
    plainThought,
    tradeMarkers,
  };
}

export function buildAgentBrainsFromBundle(
  scored: readonly ScoredStrategy[],
  bundle: AlignedMarketBundle,
  liveAnchors: Record<string, LiveAnchor>,
  featureContext?: FeatureContext,
): Record<string, AgentBrainSnapshot> {
  const ctx = featureContext ?? createFeatureContext(bundle);
  const brains: Record<string, AgentBrainSnapshot> = {};

  for (const item of scored) {
    if (item.genome.origin === 'user') continue;
    const snapshot = extractAgentBrain({
      item,
      bundle,
      featureContext: ctx,
      liveAnchor: liveAnchors[item.genome.id],
    });
    if (snapshot) {
      brains[item.genome.id] = snapshot;
    }
  }

  return brains;
}
