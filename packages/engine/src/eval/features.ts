import type {
  AlignedAssetSeries,
  AlignedMarketBundle,
  AssetSymbol,
  AstNode,
  Feature1N,
} from '../types.js';
import { HOUR_MS } from '../market/hypercore.js';

const EPS = 1e-9;
const BETA_VAR_EPS = 1e-12;
const SIGN_EPS = 1e-12;
const FUNDING_BPS_SCALE = 1e4;
const EMPTY_F64 = new Float64Array(0);

export type FeatureAstNode = Extract<
  AstNode,
  { kind: 'funding' | 'basis' | 'feat1n' | 'beta_spread' | 'lead_ret' }
>;

export interface FeatureContext {
  readonly bundle: AlignedMarketBundle;
  getFeatureSeries(asset: AssetSymbol, node: FeatureAstNode): Float64Array;
  evalAstAt(ast: AstNode, asset: AssetSymbol, barIndex: number, prevPos?: number): number;
}

interface AssetArrays {
  readonly series: AlignedAssetSeries;
  readonly len: number;
  readonly O: Float64Array;
  readonly H: Float64Array;
  readonly L: Float64Array;
  readonly C: Float64Array;
  readonly V: Float64Array;
  readonly logRet1: Float64Array;
  readonly hourIndexByBar: Int32Array;
}

export function sanitizeNumber(value: number): number {
  if (!Number.isFinite(value) || value === 0) {
    return 0;
  }
  return value;
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function extractAssetArrays(series: AlignedAssetSeries): AssetArrays {
  const len = series.candles.length;
  const O = new Float64Array(len);
  const H = new Float64Array(len);
  const L = new Float64Array(len);
  const C = new Float64Array(len);
  const V = new Float64Array(len);
  const logRet1 = new Float64Array(len);
  const hourIndexByBar = new Int32Array(len);

  for (let i = 0; i < len; i += 1) {
    const bar = series.candles[i]!;
    O[i] = bar.o;
    H[i] = bar.h;
    L[i] = bar.l;
    C[i] = bar.c;
    V[i] = bar.v;

    if (i > 0) {
      const r = Math.log(Math.max(C[i]!, EPS) / Math.max(C[i - 1]!, EPS));
      logRet1[i] = Number.isFinite(r) ? r : 0;
    }

    const latestHour = Math.floor(bar.t / HOUR_MS) * HOUR_MS;
    hourIndexByBar[i] = Math.floor((latestHour - series.fundingGridStartMs) / HOUR_MS);
  }

  return { series, len, O, H, L, C, V, logRet1, hourIndexByBar };
}

/**
 * O(N) cancellation-free rolling population mean & std using a Two-Stack Queue (SWAG)
 * with Chan's parallel Welford merge. Guarantees exact 0 variance on constant windows
 * regardless of price scale (e.g. BTC at 100,000).
 */
function computeRollingMeanStd(
  values: Float64Array,
  window: number,
  minStartIndex: number,
): { mean: Float64Array; std: Float64Array } {
  const len = values.length;
  const meanOut = new Float64Array(len);
  const stdOut = new Float64Array(len);
  if (window < 1 || len === 0) {
    return { mean: meanOut, std: stdOut };
  }

  const cap = window + 1;
  const fCount = new Int32Array(cap);
  const fMean = new Float64Array(cap);
  const fM2 = new Float64Array(cap);
  let fTop = 0;

  const bVal = new Float64Array(cap);
  const bCount = new Int32Array(cap);
  const bMean = new Float64Array(cap);
  const bM2 = new Float64Array(cap);
  let bTop = 0;

  const pushBack = (x: number): void => {
    bVal[bTop] = x;
    if (bTop === 0) {
      bCount[0] = 1;
      bMean[0] = x;
      bM2[0] = 0;
    } else {
      const nA = bCount[bTop - 1]!;
      const mA = bMean[bTop - 1]!;
      const m2A = bM2[bTop - 1]!;
      const nAB = nA + 1;
      const d = x - mA;
      bCount[bTop] = nAB;
      bMean[bTop] = mA + d / nAB;
      bM2[bTop] = m2A + (d * d * nA) / nAB;
    }
    bTop += 1;
  };

  const popFront = (): void => {
    if (fTop === 0) {
      while (bTop > 0) {
        bTop -= 1;
        const x = bVal[bTop]!;
        if (fTop === 0) {
          fCount[0] = 1;
          fMean[0] = x;
          fM2[0] = 0;
        } else {
          const nA = fCount[fTop - 1]!;
          const mA = fMean[fTop - 1]!;
          const m2A = fM2[fTop - 1]!;
          const nAB = nA + 1;
          const d = x - mA;
          fCount[fTop] = nAB;
          fMean[fTop] = mA + d / nAB;
          fM2[fTop] = m2A + (d * d * nA) / nAB;
        }
        fTop += 1;
      }
    }
    if (fTop > 0) {
      fTop -= 1;
    }
  };

  // Start feeding from minStartIndex - window + 1 (clamped at 0)
  const feedStart = Math.max(0, minStartIndex - window + 1);
  let active = 0;

  for (let i = feedStart; i < len; i += 1) {
    if (active === window) {
      popFront();
      active -= 1;
    }
    pushBack(values[i]!);
    active += 1;

    if (i >= minStartIndex && active === window) {
      let winMean: number;
      let winM2: number;
      if (fTop === 0) {
        winMean = bMean[bTop - 1]!;
        winM2 = bM2[bTop - 1]!;
      } else if (bTop === 0) {
        winMean = fMean[fTop - 1]!;
        winM2 = fM2[fTop - 1]!;
      } else {
        const nA = fCount[fTop - 1]!;
        const mA = fMean[fTop - 1]!;
        const m2A = fM2[fTop - 1]!;
        const nB = bCount[bTop - 1]!;
        const mB = bMean[bTop - 1]!;
        const m2B = bM2[bTop - 1]!;
        const nAB = nA + nB;
        const d = mB - mA;
        winMean = mA + (d * nB) / nAB;
        winM2 = m2A + m2B + (d * d * nA * nB) / nAB;
      }
      meanOut[i] = winMean;
      stdOut[i] = winM2 > 0 ? Math.sqrt(winM2 / window) : 0;
    }
  }

  return { mean: meanOut, std: stdOut };
}

/**
 * O(N) cancellation-free rolling population Cov(x, y) and Var(y) over [i - window + 1 .. i]
 * using a Two-Stack Queue (SWAG) with Pebay's parallel covariance merge.
 */
function computeRollingBeta(
  x: Float64Array,
  y: Float64Array,
  window: number,
  minStartIndex: number,
): Float64Array {
  const len = Math.min(x.length, y.length);
  const betaOut = new Float64Array(len);
  if (window < 1 || len === 0) {
    return betaOut;
  }

  const cap = window + 1;
  const fCount = new Int32Array(cap);
  const fMx = new Float64Array(cap);
  const fMy = new Float64Array(cap);
  const fM2y = new Float64Array(cap);
  const fCxy = new Float64Array(cap);
  let fTop = 0;

  const bVx = new Float64Array(cap);
  const bVy = new Float64Array(cap);
  const bCount = new Int32Array(cap);
  const bMx = new Float64Array(cap);
  const bMy = new Float64Array(cap);
  const bM2y = new Float64Array(cap);
  const bCxy = new Float64Array(cap);
  let bTop = 0;

  const pushBack = (vx: number, vy: number): void => {
    bVx[bTop] = vx;
    bVy[bTop] = vy;
    if (bTop === 0) {
      bCount[0] = 1;
      bMx[0] = vx;
      bMy[0] = vy;
      bM2y[0] = 0;
      bCxy[0] = 0;
    } else {
      const nA = bCount[bTop - 1]!;
      const mxA = bMx[bTop - 1]!;
      const myA = bMy[bTop - 1]!;
      const m2yA = bM2y[bTop - 1]!;
      const cxyA = bCxy[bTop - 1]!;
      const nAB = nA + 1;
      const dx = vx - mxA;
      const dy = vy - myA;
      const w = nA / nAB;
      bCount[bTop] = nAB;
      bMx[bTop] = mxA + dx / nAB;
      bMy[bTop] = myA + dy / nAB;
      bM2y[bTop] = m2yA + dy * dy * w;
      bCxy[bTop] = cxyA + dx * dy * w;
    }
    bTop += 1;
  };

  const popFront = (): void => {
    if (fTop === 0) {
      while (bTop > 0) {
        bTop -= 1;
        const vx = bVx[bTop]!;
        const vy = bVy[bTop]!;
        if (fTop === 0) {
          fCount[0] = 1;
          fMx[0] = vx;
          fMy[0] = vy;
          fM2y[0] = 0;
          fCxy[0] = 0;
        } else {
          const nA = fCount[fTop - 1]!;
          const mxA = fMx[fTop - 1]!;
          const myA = fMy[fTop - 1]!;
          const m2yA = fM2y[fTop - 1]!;
          const cxyA = fCxy[fTop - 1]!;
          const nAB = nA + 1;
          const dx = vx - mxA;
          const dy = vy - myA;
          const w = nA / nAB;
          fCount[fTop] = nAB;
          fMx[fTop] = mxA + dx / nAB;
          fMy[fTop] = myA + dy / nAB;
          fM2y[fTop] = m2yA + dy * dy * w;
          fCxy[fTop] = cxyA + dx * dy * w;
        }
        fTop += 1;
      }
    }
    if (fTop > 0) {
      fTop -= 1;
    }
  };

  const feedStart = Math.max(0, minStartIndex - window + 1);
  let active = 0;

  for (let i = feedStart; i < len; i += 1) {
    if (active === window) {
      popFront();
      active -= 1;
    }
    pushBack(x[i]!, y[i]!);
    active += 1;

    if (i >= minStartIndex && active === window) {
      let winM2y: number;
      let winCxy: number;
      if (fTop === 0) {
        winM2y = bM2y[bTop - 1]!;
        winCxy = bCxy[bTop - 1]!;
      } else if (bTop === 0) {
        winM2y = fM2y[fTop - 1]!;
        winCxy = fCxy[fTop - 1]!;
      } else {
        const nA = fCount[fTop - 1]!;
        const mxA = fMx[fTop - 1]!;
        const myA = fMy[fTop - 1]!;
        const m2yA = fM2y[fTop - 1]!;
        const cxyA = fCxy[fTop - 1]!;
        const nB = bCount[bTop - 1]!;
        const mxB = bMx[bTop - 1]!;
        const myB = bMy[bTop - 1]!;
        const m2yB = bM2y[bTop - 1]!;
        const cxyB = bCxy[bTop - 1]!;
        const nAB = nA + nB;
        const dx = mxB - mxA;
        const dy = myB - myA;
        const w = (nA * nB) / nAB;
        winM2y = m2yA + m2yB + dy * dy * w;
        winCxy = cxyA + cxyB + dx * dy * w;
      }
      const cov = winCxy / window;
      const varB = Math.max(0, winM2y / window);
      betaOut[i] = clamp(sanitizeNumber(cov / (varB + BETA_VAR_EPS)), -5, 5);
    }
  }

  return betaOut;
}

function computeRollingMean(values: Float64Array, window: number): Float64Array {
  const len = values.length;
  const out = new Float64Array(len);
  if (window < 1 || len === 0) {
    return out;
  }
  const prefix = new Float64Array(len + 1);
  for (let i = 0; i < len; i += 1) {
    prefix[i + 1] = prefix[i]! + values[i]!;
  }
  const invN = 1 / window;
  for (let i = window - 1; i < len; i += 1) {
    out[i] = sanitizeNumber((prefix[i + 1]! - prefix[i + 1 - window]!) * invN);
  }
  return out;
}

function computeFeature1N(arr: AssetArrays, fn: Feature1N, n: number): Float64Array {
  const { len, O, H, L, C, V, logRet1, hourIndexByBar, series } = arr;
  const out = new Float64Array(len);

  switch (fn) {
    case 'ret': {
      for (let i = n; i < len; i += 1) {
        const ci = C[i]!;
        const cp = C[i - n]!;
        if (ci > 0 && cp > 0) {
          out[i] = sanitizeNumber(Math.log(ci / cp));
        }
      }
      return out;
    }

    case 'ema': {
      if (len === 0) {
        return out;
      }
      const alpha = 2 / (n + 1);
      const oneMinusAlpha = 1 - alpha;
      let e = C[0]!;
      out[0] = sanitizeNumber((C[0]! - e) / Math.max(e, EPS));
      for (let i = 1; i < len; i += 1) {
        const ci = C[i]!;
        e = alpha * ci + oneMinusAlpha * e;
        out[i] = sanitizeNumber((ci - e) / Math.max(e, EPS));
      }
      return out;
    }

    case 'zscore': {
      const { mean, std } = computeRollingMeanStd(C, n, n - 1);
      for (let i = n - 1; i < len; i += 1) {
        const s = std[i]!;
        out[i] = s < EPS ? 0 : sanitizeNumber((C[i]! - mean[i]!) / s);
      }
      return out;
    }

    case 'vol': {
      // 1-bar log return starts at index 1, so full window of n real returns begins at index n.
      const { std } = computeRollingMeanStd(logRet1, n, n);
      for (let i = n; i < len; i += 1) {
        const s = std[i]!;
        out[i] = s < EPS ? 0 : sanitizeNumber(s);
      }
      return out;
    }

    case 'volume_z': {
      const { mean, std } = computeRollingMeanStd(V, n, n - 1);
      for (let i = n - 1; i < len; i += 1) {
        const s = std[i]!;
        out[i] = s < EPS ? 0 : sanitizeNumber((V[i]! - mean[i]!) / s);
      }
      return out;
    }

    case 'hl_range': {
      const raw = new Float64Array(len);
      for (let i = 0; i < len; i += 1) {
        raw[i] = sanitizeNumber((H[i]! - L[i]!) / Math.max(C[i]!, EPS));
      }
      return computeRollingMean(raw, n);
    }

    case 'pressure': {
      const raw = new Float64Array(len);
      for (let i = 0; i < len; i += 1) {
        raw[i] = sanitizeNumber((C[i]! - O[i]!) / (H[i]! - L[i]! + EPS));
      }
      return computeRollingMean(raw, n);
    }

    case 'funding_z': {
      const f = series.fundingRates;
      const fLen = f.length;
      const { mean, std } = computeRollingMeanStd(f, n, n - 1);
      const hourlyZ = new Float64Array(fLen);
      for (let h = n - 1; h < fLen; h += 1) {
        const s = std[h]!;
        hourlyZ[h] = s < EPS ? 0 : sanitizeNumber((f[h]! - mean[h]!) / s);
      }
      for (let i = 0; i < len; i += 1) {
        const hIdx = hourIndexByBar[i]!;
        out[i] = hIdx >= 0 && hIdx < fLen ? hourlyZ[hIdx]! : 0;
      }
      return out;
    }

    case 'funding_delta': {
      const f = series.fundingRates;
      const fLen = f.length;
      for (let i = 0; i < len; i += 1) {
        const hIdx = hourIndexByBar[i]!;
        if (hIdx >= n && hIdx < fLen) {
          out[i] = sanitizeNumber((f[hIdx]! - f[hIdx - n]!) * FUNDING_BPS_SCALE);
        }
      }
      return out;
    }

    case 'basis_z': {
      const p = series.fundingPremiums ?? EMPTY_F64;
      const pLen = p.length;
      const { mean, std } = computeRollingMeanStd(p, n, n - 1);
      const hourlyZ = new Float64Array(pLen);
      for (let h = n - 1; h < pLen; h += 1) {
        const s = std[h]!;
        hourlyZ[h] = s < EPS ? 0 : sanitizeNumber((p[h]! - mean[h]!) / s);
      }
      for (let i = 0; i < len; i += 1) {
        const hIdx = hourIndexByBar[i]!;
        out[i] = hIdx >= 0 && hIdx < pLen ? hourlyZ[hIdx]! : 0;
      }
      return out;
    }

    case 'efficiency': {
      const prefix = new Float64Array(len + 1);
      for (let i = 1; i < len; i += 1) {
        prefix[i + 1] = prefix[i]! + Math.abs(C[i]! - C[i - 1]!);
      }
      for (let i = n; i < len; i += 1) {
        const pathLen = prefix[i + 1]! - prefix[i - n + 1]!;
        if (pathLen > EPS) {
          const netMove = Math.abs(C[i]! - C[i - n]!);
          out[i] = clamp(sanitizeNumber(netMove / pathLen), 0, 1);
        }
      }
      return out;
    }

    case 'vwap_z': {
      const { mean, std } = computeRollingMeanStd(C, n, n - 1);
      const prefixPV = new Float64Array(len + 1);
      const prefixV = new Float64Array(len + 1);
      for (let i = 0; i < len; i += 1) {
        const tp = (H[i]! + L[i]! + C[i]!) / 3;
        const vol = V[i]!;
        prefixPV[i + 1] = prefixPV[i]! + tp * vol;
        prefixV[i + 1] = prefixV[i]! + vol;
      }
      for (let i = n - 1; i < len; i += 1) {
        const s = std[i]!;
        if (s <= EPS) {
          out[i] = 0;
          continue;
        }
        const sumV = prefixV[i + 1]! - prefixV[i + 1 - n]!;
        const vwap = sumV > EPS ? (prefixPV[i + 1]! - prefixPV[i + 1 - n]!) / sumV : mean[i]!;
        out[i] = clamp(sanitizeNumber((C[i]! - vwap) / s), -6, 6);
      }
      return out;
    }

    case 'wick_skew': {
      const raw = new Float64Array(len);
      for (let i = 0; i < len; i += 1) {
        const h = H[i]!;
        const l = L[i]!;
        const range = h - l;
        if (range > EPS) {
          const o = O[i]!;
          const c = C[i]!;
          const lowerWick = Math.min(o, c) - l;
          const upperWick = h - Math.max(o, c);
          raw[i] = clamp(sanitizeNumber((lowerWick - upperWick) / range), -1, 1);
        }
      }
      return computeRollingMean(raw, n);
    }
  }
}

export function createFeatureContext(bundle: AlignedMarketBundle): FeatureContext {
  const assetCache = new Map<AssetSymbol, AssetArrays>();
  const featureCache = new Map<string, Float64Array>();

  const getArrays = (asset: AssetSymbol): AssetArrays => {
    let cached = assetCache.get(asset);
    if (cached !== undefined) {
      return cached;
    }
    const series = bundle.series[asset];
    if (!series) {
      throw new Error(`Missing aligned market series for asset ${asset}`);
    }
    cached = extractAssetArrays(series);
    assetCache.set(asset, cached);
    return cached;
  };

  const getFeatureSeries = (asset: AssetSymbol, node: FeatureAstNode): Float64Array => {
    let key: string;
    if (node.kind === 'funding') {
      key = `${asset}:funding`;
    } else if (node.kind === 'basis') {
      key = `${asset}:basis`;
    } else if (node.kind === 'feat1n') {
      key = `${asset}:${node.fn}:${node.n}`;
    } else if (node.kind === 'beta_spread') {
      key = `${asset}:beta_spread:${node.refAsset}:${node.n}`;
    } else {
      key = `${asset}:lead_ret:${node.refAsset}:${node.n}`;
    }

    const hit = featureCache.get(key);
    if (hit !== undefined) {
      return hit;
    }

    const arr = getArrays(asset);
    let computed: Float64Array;

    if (node.kind === 'funding') {
      const f = arr.series.fundingRates;
      const fLen = f.length;
      computed = new Float64Array(arr.len);
      for (let i = 0; i < arr.len; i += 1) {
        const hIdx = arr.hourIndexByBar[i]!;
        computed[i] =
          hIdx >= 0 && hIdx < fLen ? sanitizeNumber(f[hIdx]! * FUNDING_BPS_SCALE) : 0;
      }
    } else if (node.kind === 'basis') {
      const p = arr.series.fundingPremiums ?? EMPTY_F64;
      const pLen = p.length;
      computed = new Float64Array(arr.len);
      for (let i = 0; i < arr.len; i += 1) {
        const hIdx = arr.hourIndexByBar[i]!;
        computed[i] =
          hIdx >= 0 && hIdx < pLen ? sanitizeNumber(p[hIdx]! * FUNDING_BPS_SCALE) : 0;
      }
    } else if (node.kind === 'feat1n') {
      computed = computeFeature1N(arr, node.fn, node.n);
    } else if (node.kind === 'beta_spread') {
      computed = new Float64Array(arr.len);
      if (node.refAsset !== asset && bundle.series[node.refAsset]) {
        const refArr = getArrays(node.refAsset);
        const n = node.n;
        const limit = Math.min(arr.len, refArr.len);
        const betas = computeRollingBeta(arr.logRet1, refArr.logRet1, n, n);
        for (let i = n; i < limit; i += 1) {
          const ci = arr.C[i]!;
          const cp = arr.C[i - n]!;
          const ri = refArr.C[i]!;
          const rp = refArr.C[i - n]!;
          if (ci > 0 && cp > 0 && ri > 0 && rp > 0) {
            const retAsset = Math.log(ci / cp);
            const retRef = Math.log(ri / rp);
            computed[i] = sanitizeNumber(retAsset - betas[i]! * retRef);
          }
        }
      }
    } else {
      computed = new Float64Array(arr.len);
      if (bundle.series[node.refAsset]) {
        const refArr = getArrays(node.refAsset);
        const n = node.n;
        const limit = Math.min(arr.len, refArr.len);
        for (let i = n; i < limit; i += 1) {
          const ri = refArr.C[i]!;
          const rp = refArr.C[i - n]!;
          if (ri > 0 && rp > EPS) {
            computed[i] = sanitizeNumber((ri - rp) / rp);
          }
        }
      }
    }

    featureCache.set(key, computed);
    return computed;
  };

  const evalAstAt = (ast: AstNode, asset: AssetSymbol, barIndex: number, prevPos = 0): number => {
    switch (ast.kind) {
      case 'num':
        return sanitizeNumber(ast.value);

      case 'neg':
        return sanitizeNumber(-evalAstAt(ast.arg, asset, barIndex, prevPos));

      case 'bin': {
        const left = evalAstAt(ast.left, asset, barIndex, prevPos);
        const right = evalAstAt(ast.right, asset, barIndex, prevPos);
        switch (ast.op) {
          case '+':
            return sanitizeNumber(left + right);
          case '-':
            return sanitizeNumber(left - right);
          case '*':
            return sanitizeNumber(left * right);
          case '/':
            return Math.abs(right) < EPS ? 0 : sanitizeNumber(left / right);
        }
      }

      case 'fn1': {
        const arg = evalAstAt(ast.arg, asset, barIndex, prevPos);
        switch (ast.fn) {
          case 'tanh':
            return sanitizeNumber(Math.tanh(arg));
          case 'abs':
            return sanitizeNumber(Math.abs(arg));
          case 'sign':
            return arg > SIGN_EPS ? 1 : arg < -SIGN_EPS ? -1 : 0;
        }
      }

      case 'fn2': {
        const a = evalAstAt(ast.a, asset, barIndex, prevPos);
        const b = evalAstAt(ast.b, asset, barIndex, prevPos);
        return ast.fn === 'min' ? sanitizeNumber(Math.min(a, b)) : sanitizeNumber(Math.max(a, b));
      }

      case 'clip': {
        const x = evalAstAt(ast.x, asset, barIndex, prevPos);
        const loRaw = evalAstAt(ast.lo, asset, barIndex, prevPos);
        const hiRaw = evalAstAt(ast.hi, asset, barIndex, prevPos);
        const lo = loRaw <= hiRaw ? loRaw : hiRaw;
        const hi = loRaw <= hiRaw ? hiRaw : loRaw;
        return sanitizeNumber(clamp(x, lo, hi));
      }

      case 'if_gt': {
        const a = evalAstAt(ast.a, asset, barIndex, prevPos);
        const b = evalAstAt(ast.b, asset, barIndex, prevPos);
        return a > b
          ? evalAstAt(ast.thenBranch, asset, barIndex, prevPos)
          : evalAstAt(ast.elseBranch, asset, barIndex, prevPos);
      }

      case 'ntz': {
        const target = clamp(sanitizeNumber(evalAstAt(ast.x, asset, barIndex, prevPos)), -1, 1);
        const held = clamp(sanitizeNumber(prevPos), -1, 1);
        return Math.abs(target - held) < ast.delta ? held : target;
      }

      case 'funding':
      case 'basis':
      case 'feat1n':
      case 'beta_spread':
      case 'lead_ret': {
        const series = getFeatureSeries(asset, ast);
        if (barIndex < 0 || barIndex >= series.length) {
          return 0;
        }
        return sanitizeNumber(series[barIndex]!);
      }
    }
  };

  return {
    bundle,
    getFeatureSeries,
    evalAstAt,
  };
}
