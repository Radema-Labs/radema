import type { AssetSymbol, AstNode, StrategyGenome } from '../types.js';
import { parseRademaDSL } from '../dsl/parser.js';
import { canonicalPrint } from '../dsl/printer.js';

function collectReferencedAssets(node: AstNode, target: AssetSymbol, out: Set<AssetSymbol>): void {
  out.add(target);
  switch (node.kind) {
    case 'num':
    case 'funding':
    case 'feat1n':
      return;
    case 'beta_spread':
      out.add(node.refAsset);
      return;
    case 'neg':
    case 'fn1':
      collectReferencedAssets(node.arg, target, out);
      return;
    case 'bin':
      collectReferencedAssets(node.left, target, out);
      collectReferencedAssets(node.right, target, out);
      return;
    case 'fn2':
      collectReferencedAssets(node.a, target, out);
      collectReferencedAssets(node.b, target, out);
      return;
    case 'clip':
      collectReferencedAssets(node.x, target, out);
      collectReferencedAssets(node.lo, target, out);
      collectReferencedAssets(node.hi, target, out);
      return;
    case 'if_gt':
      collectReferencedAssets(node.a, target, out);
      collectReferencedAssets(node.b, target, out);
      collectReferencedAssets(node.thenBranch, target, out);
      collectReferencedAssets(node.elseBranch, target, out);
      return;
  }
}

function escapeSingleLineComment(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/\*\//g, '* /').trim();
}

export function exportRunnableBot(
  genome: StrategyGenome,
  commitmentHash?: `0x${string}`,
): string {
  if (!Number.isFinite(genome.stopLossBps) || genome.stopLossBps < 0 || genome.stopLossBps > 10_000) {
    throw new Error(`Invalid stopLossBps for bot export: ${String(genome.stopLossBps)}`);
  }
  if (!Number.isFinite(genome.cooldownBars) || genome.cooldownBars < 0 || genome.cooldownBars > 1_000) {
    throw new Error(`Invalid cooldownBars for bot export: ${String(genome.cooldownBars)}`);
  }

  const { ast } = parseRademaDSL(genome.dsl);
  const canonicalDSL = canonicalPrint(ast);
  const requiredAssets = new Set<AssetSymbol>();
  collectReferencedAssets(ast, genome.asset, requiredAssets);

  const astJson = JSON.stringify(ast, null, 2);
  const assetsJson = JSON.stringify(Array.from(requiredAssets));
  const safeName = escapeSingleLineComment(genome.name);
  const safeId = escapeSingleLineComment(genome.id);
  const safeAsset = escapeSingleLineComment(String(genome.asset));
  const safeOrigin = escapeSingleLineComment(String(genome.origin));
  const safeGeneration = Number.isFinite(genome.generation) ? Math.trunc(genome.generation) : 0;
  const stopLossBps = Math.trunc(genome.stopLossBps);
  const cooldownBars = Math.trunc(genome.cooldownBars);
  const commitLine = commitmentHash ?? 'UNCOMMITTED_PREVIEW';
  const safeCommitComment = escapeSingleLineComment(commitLine);

  return `/**
 * RADEMA Autonomous Strategy Runner — Standalone TypeScript Bot
 * Strategy: ${safeId} (${safeName})
 * Asset: ${safeAsset} | Generation: ${safeGeneration} | Origin: ${safeOrigin}
 * Commitment Hash: ${safeCommitComment}
 *
 * Usage:
 *   npx tsx bot.ts
 *
 * Safety Notice:
 *   DRY_RUN is enabled by default and MAX_NOTIONAL_USD is capped at 100 USD.
 *   Never hardcode private keys; supply credentials via process.env only when live trading.
 */

export const DRY_RUN = true;
export const MAX_NOTIONAL_USD = 100;
export const STRATEGY_ID = ${JSON.stringify(genome.id)};
export const STRATEGY_NAME = ${JSON.stringify(genome.name)};
export const ASSET = ${JSON.stringify(genome.asset)} as const;
export const CANONICAL_DSL = ${JSON.stringify(canonicalDSL)};
export const STOP_LOSS_BPS = ${stopLossBps};
export const COOLDOWN_BARS = ${cooldownBars};
export const COMMITMENT_HASH = ${JSON.stringify(commitLine)};

const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info';
const BAR_MS = 60_000;
const HOUR_MS = 3_600_000;
const WARMUP_BARS = 300;
const WARMUP_HOURS = 320;
const EPS = 1e-9;
const REQUIRED_ASSETS: readonly string[] = ${assetsJson};

type AstNode =
  | { kind: 'num'; value: number }
  | { kind: 'neg'; arg: AstNode }
  | { kind: 'bin'; op: '+' | '-' | '*' | '/'; left: AstNode; right: AstNode }
  | { kind: 'fn1'; fn: 'tanh' | 'abs' | 'sign'; arg: AstNode }
  | { kind: 'fn2'; fn: 'min' | 'max'; a: AstNode; b: AstNode }
  | { kind: 'clip'; x: AstNode; lo: AstNode; hi: AstNode }
  | { kind: 'if_gt'; a: AstNode; b: AstNode; thenBranch: AstNode; elseBranch: AstNode }
  | { kind: 'funding' }
  | { kind: 'feat1n'; fn: string; n: number }
  | { kind: 'beta_spread'; refAsset: string; n: number };

const STRATEGY_AST: AstNode = ${astJson};

interface Candle1m {
  t: number;
  T: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

interface AssetSeries {
  candles: Candle1m[];
  fundingByHour: Map<number, number>;
}

function sanitize(value: number): number {
  return Number.isFinite(value) && value !== 0 ? value : 0;
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

async function postHyperliquid<T>(payload: Record<string, unknown>): Promise<T> {
  const response = await fetch(HYPERLIQUID_INFO_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(8_000),
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(\`HyperCore API error: HTTP \${response.status}\`);
  }
  return (await response.json()) as T;
}

async function fetchClosedSeries(coin: string, cutoffMs: number): Promise<AssetSeries> {
  const lastClosedOpen = Math.floor(cutoffMs / BAR_MS) * BAR_MS - BAR_MS;
  const startTime = lastClosedOpen - WARMUP_BARS * BAR_MS;
  const fundingStart = Math.floor(lastClosedOpen / HOUR_MS) * HOUR_MS - WARMUP_HOURS * HOUR_MS;

  const [rawCandles, rawFunding] = await Promise.all([
    postHyperliquid<Array<{ t: number; T: number; o: string; h: string; l: string; c: string; v: string }>>({
      type: 'candleSnapshot',
      req: { coin, interval: '1m', startTime, endTime: cutoffMs },
    }),
    postHyperliquid<Array<{ time: number; fundingRate: string }>>({
      type: 'fundingHistory',
      coin,
      startTime: fundingStart,
      endTime: cutoffMs,
    }),
  ]);

  // Drop unclosed forming bars (T >= cutoffMs) for strict causality
  const closedCandles: Candle1m[] = [];
  for (const row of rawCandles) {
    if (row.T >= cutoffMs) {
      continue;
    }
    const o = Number(row.o);
    const h = Number(row.h);
    const l = Number(row.l);
    const c = Number(row.c);
    const v = Number(row.v);
    if (
      !Number.isFinite(o) ||
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(c) ||
      !Number.isFinite(v)
    ) {
      continue;
    }
    closedCandles.push({ t: row.t, T: row.T, o, h, l, c, v });
  }

  if (closedCandles.length === 0) {
    return { candles: [], fundingByHour: new Map() };
  }

  // Match engine hypercore.ts alignment: resolve initialClose so every asset emits an identical grid.
  closedCandles.sort((a, b) => a.t - b.t);
  const byOpen = new Map<number, Candle1m>();
  let preGridLatest: Candle1m | null = null;
  let onOrAfterGridEarliest: Candle1m | null = null;
  for (const bar of closedCandles) {
    byOpen.set(bar.t, bar);
    if (bar.t < startTime) {
      preGridLatest = bar;
    } else if (onOrAfterGridEarliest === null) {
      onOrAfterGridEarliest = bar;
    }
  }

  const initialClose =
    preGridLatest !== null
      ? preGridLatest.c
      : onOrAfterGridEarliest !== null
        ? onOrAfterGridEarliest.c
        : closedCandles[0]!.c;

  const candles: Candle1m[] = [];
  let prevClose = initialClose;
  for (let ts = startTime; ts <= lastClosedOpen; ts += BAR_MS) {
    const bar = byOpen.get(ts);
    if (bar) {
      candles.push(bar);
      prevClose = bar.c;
    } else {
      candles.push({
        t: ts,
        T: ts + BAR_MS - 1,
        o: prevClose,
        h: prevClose,
        l: prevClose,
        c: prevClose,
        v: 0,
      });
    }
  }

  const fundingByHour = new Map<number, number>();
  for (const pt of rawFunding) {
    const bucket = Math.floor(pt.time / HOUR_MS) * HOUR_MS;
    if (bucket <= lastClosedOpen) {
      fundingByHour.set(bucket, Number(pt.fundingRate));
    }
  }

  return { candles, fundingByHour };
}

function meanAndStd(values: readonly number[]): { mean: number; std: number } {
  if (values.length === 0) {
    return { mean: 0, std: 0 };
  }
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / values.length;
  let sq = 0;
  for (const v of values) {
    const d = v - mean;
    sq += d * d;
  }
  return { mean, std: Math.sqrt(sq / values.length) };
}

function evalFeature1N(series: AssetSeries, fn: string, n: number, idx: number): number {
  const { candles, fundingByHour } = series;
  if (idx < 0 || idx >= candles.length) return 0;

  if (fn === 'ret') {
    if (idx < n) return 0;
    return sanitize(Math.log(Math.max(candles[idx]!.c, EPS) / Math.max(candles[idx - n]!.c, EPS)));
  }
  if (fn === 'ema') {
    const alpha = 2 / (n + 1);
    let e = candles[0]!.c;
    for (let i = 1; i <= idx; i += 1) {
      e = alpha * candles[i]!.c + (1 - alpha) * e;
    }
    return sanitize((candles[idx]!.c - e) / Math.max(e, EPS));
  }
  if (fn === 'zscore') {
    if (idx + 1 < n) return 0;
    const slice = candles.slice(idx - n + 1, idx + 1).map((b) => b.c);
    const { mean, std } = meanAndStd(slice);
    return std < EPS ? 0 : sanitize((candles[idx]!.c - mean) / std);
  }
  if (fn === 'vol') {
    if (idx < n) return 0;
    const rets: number[] = [];
    for (let i = idx - n + 1; i <= idx; i += 1) {
      rets.push(Math.log(Math.max(candles[i]!.c, EPS) / Math.max(candles[i - 1]!.c, EPS)));
    }
    const { std } = meanAndStd(rets);
    return std < EPS ? 0 : sanitize(std);
  }
  if (fn === 'volume_z') {
    if (idx + 1 < n) return 0;
    const slice = candles.slice(idx - n + 1, idx + 1).map((b) => b.v);
    const { mean, std } = meanAndStd(slice);
    return std < EPS ? 0 : sanitize((candles[idx]!.v - mean) / std);
  }
  if (fn === 'hl_range') {
    if (idx + 1 < n) return 0;
    let sum = 0;
    for (let i = idx - n + 1; i <= idx; i += 1) {
      const b = candles[i]!;
      sum += (b.h - b.l) / Math.max(b.c, EPS);
    }
    return sanitize(sum / n);
  }
  if (fn === 'pressure') {
    if (idx + 1 < n) return 0;
    let sum = 0;
    for (let i = idx - n + 1; i <= idx; i += 1) {
      const b = candles[i]!;
      sum += (b.c - b.o) / (b.h - b.l + EPS);
    }
    return sanitize(sum / n);
  }
  if (fn === 'funding_z') {
    const latestHour = Math.floor(candles[idx]!.t / HOUR_MS) * HOUR_MS;
    const window: number[] = [];
    for (let h = n - 1; h >= 0; h -= 1) {
      window.push(fundingByHour.get(latestHour - h * HOUR_MS) ?? 0);
    }
    const { mean, std } = meanAndStd(window);
    const curr = window[window.length - 1] ?? 0;
    return std < EPS ? 0 : sanitize((curr - mean) / std);
  }
  if (fn === 'funding_delta') {
    const latestHour = Math.floor(candles[idx]!.t / HOUR_MS) * HOUR_MS;
    const curr = fundingByHour.get(latestHour) ?? 0;
    const prev = fundingByHour.get(latestHour - n * HOUR_MS) ?? 0;
    return sanitize((curr - prev) * 1e4);
  }
  return 0;
}

function evalBetaSpread(
  target: AssetSeries,
  ref: AssetSeries,
  n: number,
  idx: number,
): number {
  if (idx < n || idx >= target.candles.length || idx >= ref.candles.length) return 0;
  const rx: number[] = [];
  const ry: number[] = [];
  for (let i = idx - n + 1; i <= idx; i += 1) {
    rx.push(Math.log(Math.max(target.candles[i]!.c, EPS) / Math.max(target.candles[i - 1]!.c, EPS)));
    ry.push(Math.log(Math.max(ref.candles[i]!.c, EPS) / Math.max(ref.candles[i - 1]!.c, EPS)));
  }
  const { mean: mx } = meanAndStd(rx);
  const { mean: my } = meanAndStd(ry);
  let cov = 0;
  let varY = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = rx[i]! - mx;
    const dy = ry[i]! - my;
    cov += dx * dy;
    varY += dy * dy;
  }
  const beta = clamp(sanitize((cov / n) / (varY / n + 1e-12)), -5, 5);
  const retTarget = Math.log(
    Math.max(target.candles[idx]!.c, EPS) / Math.max(target.candles[idx - n]!.c, EPS),
  );
  const retRef = Math.log(
    Math.max(ref.candles[idx]!.c, EPS) / Math.max(ref.candles[idx - n]!.c, EPS),
  );
  return sanitize(retTarget - beta * retRef);
}

function evalAst(
  node: AstNode,
  seriesMap: Record<string, AssetSeries>,
  idx: number,
): number {
  const target = seriesMap[ASSET]!;
  switch (node.kind) {
    case 'num':
      return sanitize(node.value);
    case 'neg':
      return sanitize(-evalAst(node.arg, seriesMap, idx));
    case 'bin': {
      const l = evalAst(node.left, seriesMap, idx);
      const r = evalAst(node.right, seriesMap, idx);
      if (node.op === '+') return sanitize(l + r);
      if (node.op === '-') return sanitize(l - r);
      if (node.op === '*') return sanitize(l * r);
      return Math.abs(r) < EPS ? 0 : sanitize(l / r);
    }
    case 'fn1': {
      const v = evalAst(node.arg, seriesMap, idx);
      if (node.fn === 'tanh') return sanitize(Math.tanh(v));
      if (node.fn === 'abs') return sanitize(Math.abs(v));
      return v > 1e-12 ? 1 : v < -1e-12 ? -1 : 0;
    }
    case 'fn2': {
      const a = evalAst(node.a, seriesMap, idx);
      const b = evalAst(node.b, seriesMap, idx);
      return node.fn === 'min' ? Math.min(a, b) : Math.max(a, b);
    }
    case 'clip': {
      const x = evalAst(node.x, seriesMap, idx);
      const a = evalAst(node.lo, seriesMap, idx);
      const b = evalAst(node.hi, seriesMap, idx);
      return clamp(x, Math.min(a, b), Math.max(a, b));
    }
    case 'if_gt':
      return evalAst(node.a, seriesMap, idx) > evalAst(node.b, seriesMap, idx)
        ? evalAst(node.thenBranch, seriesMap, idx)
        : evalAst(node.elseBranch, seriesMap, idx);
    case 'funding': {
      const latestHour = Math.floor(target.candles[idx]!.t / HOUR_MS) * HOUR_MS;
      return sanitize((target.fundingByHour.get(latestHour) ?? 0) * 1e4);
    }
    case 'feat1n':
      return evalFeature1N(target, node.fn, node.n, idx);
    case 'beta_spread': {
      const ref = seriesMap[node.refAsset];
      if (!ref || node.refAsset === ASSET) return 0;
      return evalBetaSpread(target, ref, node.n, idx);
    }
  }
}

export async function runOnce(): Promise<{
  asset: string;
  targetPosition: number;
  targetNotionalUsd: number;
  dryRun: boolean;
}> {
  const cutoffMs = Date.now();
  const entries = await Promise.all(
    REQUIRED_ASSETS.map(async (coin) => [coin, await fetchClosedSeries(coin, cutoffMs)] as const),
  );
  const seriesMap = Object.fromEntries(entries);
  const targetSeries = seriesMap[ASSET];
  if (!targetSeries || targetSeries.candles.length === 0) {
    throw new Error(\`No closed 1m HyperCore candles available for \${ASSET}\`);
  }

  const lastIdx = targetSeries.candles.length - 1;
  const rawSignal = evalAst(STRATEGY_AST, seriesMap, lastIdx);
  const targetPosition = clamp(sanitize(rawSignal), -1, 1);
  const targetNotionalUsd = Number((targetPosition * MAX_NOTIONAL_USD).toFixed(2));

  if (DRY_RUN) {
    console.log(
      JSON.stringify({
        mode: 'DRY_RUN',
        strategyId: STRATEGY_ID,
        asset: ASSET,
        commitmentHash: COMMITMENT_HASH,
        barTimestamp: new Date(targetSeries.candles[lastIdx]!.t).toISOString(),
        targetPosition,
        targetNotionalUsd,
        stopLossBps: STOP_LOSS_BPS,
        cooldownBars: COOLDOWN_BARS,
      }),
    );
  } else {
    const signerKey = process.env.HYPERLIQUID_PRIVATE_KEY;
    if (!signerKey) {
      throw new Error('Set HYPERLIQUID_PRIVATE_KEY in environment before disabling DRY_RUN.');
    }
    // Live execution hook: connect your signed Hyperliquid exchange client here.
    console.log(
      JSON.stringify({
        mode: 'LIVE_INTENT',
        strategyId: STRATEGY_ID,
        asset: ASSET,
        targetPosition,
        targetNotionalUsd,
      }),
    );
  }

  return { asset: ASSET, targetPosition, targetNotionalUsd, dryRun: DRY_RUN };
}

const isDirectRun =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string' &&
  process.argv[1].length > 0 &&
  import.meta.url.endsWith(process.argv[1].replace(/\\\\/g, '/'));

if (isDirectRun) {
  runOnce().catch((err: unknown) => {
    console.error('RADEMA bot execution failed:', err);
    process.exit(1);
  });
}
`;
}
