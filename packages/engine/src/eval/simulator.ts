import type {
  AlignedMarketBundle,
  AssetSymbol,
  AstNode,
  SimulationResult,
} from '../types.js';
import { HOUR_MS } from '../market/hypercore.js';
import { createFeatureContext, sanitizeNumber, type FeatureContext } from './features.js';

export const TURNOVER_COST = 0.0007;

const PRICE_EPS = 1e-9;
const FLAT_POS_EPS = 1e-6;
const ACTIVE_POS_THRESHOLD = 0.05;
const REBALANCE_POS_EPS = 1e-12;
const MIN_BAR_RET = -0.99;
const MAX_BAR_RET = 10.0;

export interface EvaluateStrategyParams {
  ast: AstNode;
  asset: AssetSymbol;
  stopLossBps: number;
  cooldownBars: number;
  bundle: AlignedMarketBundle;
  evalBars: number;
  featureContext?: FeatureContext;
  frictionMultiplier?: number;
  extraDelayBars?: number;
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

export function evaluateStrategy(
  params: EvaluateStrategyParams,
): SimulationResult & {
  meanAbsPosition: number;
  rebalanceBars: number;
  normalizedMaxDrawdown: number;
} {
  const {
    ast,
    asset,
    stopLossBps,
    cooldownBars,
    bundle,
    evalBars,
    featureContext,
    frictionMultiplier = 1,
    extraDelayBars = 0,
  } = params;

  const effectiveFriction =
    Number.isFinite(frictionMultiplier) && frictionMultiplier >= 0 ? frictionMultiplier : 1;
  const delayBars = clamp(
    Math.trunc(Number.isFinite(extraDelayBars) ? extraDelayBars : 0),
    0,
    2,
  );

  const series = bundle.series[asset];
  if (!series) {
    throw new Error(`Missing aligned market series for asset ${asset}`);
  }

  const startIdx = series.evalStartIndex;
  if (evalBars < 0 || startIdx < 1 || startIdx + evalBars > series.candles.length) {
    throw new Error(
      `Invalid evaluation range for ${asset}: startIdx=${startIdx}, evalBars=${evalBars}, totalCandles=${series.candles.length}`,
    );
  }

  const ctx = featureContext ?? createFeatureContext(bundle);
  const candles = series.candles;
  const fundingRates = series.fundingRates;
  const fundingGridStartMs = series.fundingGridStartMs;
  const fundingLen = fundingRates.length;

  const returns: number[] = new Array(evalBars);
  const positions: number[] = new Array(evalBars);
  const equityCurve: number[] = new Array(evalBars);
  const timestamps: number[] = new Array(evalBars);

  let prevPos = 0;
  let cooldownLeft = 0;
  let tradeEq = 1;
  let tradePeak = 1;
  let equity = 1;
  let peakEquity = 1;
  let maxDrawdown = 0;
  let activeBars = 0;
  let nonFlatBars = 0;
  let nonFlatAbsPosSum = 0;
  let rebalanceBars = 0;
  let totalTurnover = 0;
  let stopLossTriggers = 0;
  let grossEquityDelta = 0;
  let feeEquityDelta = 0;
  let fundingEquityDelta = 0;

  const slThreshold = stopLossBps > 0 ? stopLossBps / 10_000 : 0;

  for (let k = 0; k < evalBars; k += 1) {
    const idx = startIdx + k;

    // Step 1 (Zero Lookahead): position for bar idx is decided solely from closed bar idx - 1 - delayBars.
    let pos: number;
    if (cooldownLeft > 0) {
      pos = 0;
      cooldownLeft -= 1;
    } else {
      const signalIdx = Math.max(0, idx - 1 - delayBars);
      pos = clamp(sanitizeNumber(ctx.evalAstAt(ast, asset, signalIdx, prevPos)), -1, 1);
    }

    // Step 2 (Friction): 5 bps taker + 2 bps slippage on turnover, scaled by frictionMultiplier.
    // Count only post-entry rebalances (k > 0) so initial entry + 1 tiny wiggle cannot spoof dynamic trading.
    const turnover = Math.abs(pos - prevPos);
    if (k > 0 && turnover >= ACTIVE_POS_THRESHOLD - REBALANCE_POS_EPS) {
      rebalanceBars += 1;
    }
    const feeCost = TURNOVER_COST * effectiveFriction * turnover;
    totalTurnover += turnover;

    // Step 3 (Price Return).
    const prevClose = candles[idx - 1]!.c;
    const currClose = candles[idx]!.c;
    const priceRet = (currClose - prevClose) / Math.max(prevClose, PRICE_EPS);
    const grossRet = pos * priceRet;

    // Step 4 (Exact Hourly Funding): charged on held prevPos entering the HH:00:00 snapshot (never on k = 0).
    const barTs = candles[idx]!.t;
    const isHourBoundary = barTs % HOUR_MS === 0;
    let fundingRate = 0;
    if (isHourBoundary && k > 0) {
      const hourIdx = Math.floor((barTs - fundingGridStartMs) / HOUR_MS);
      if (hourIdx >= 0 && hourIdx < fundingLen) {
        fundingRate = fundingRates[hourIdx]!;
      }
    }
    const fundingCost = prevPos * fundingRate;
    const fundingPnl = fundingCost === 0 ? 0 : -fundingCost;

    // Step 5 (Net Return & Exact 3-Way Attribution: grossReturnPct - feeDragPct + fundingPnlPct === netReturnPct).
    const eqBefore = equity;
    const rawRk = sanitizeNumber(grossRet - feeCost + fundingPnl);
    const rk = clamp(rawRk, MIN_BAR_RET, MAX_BAR_RET);
    const effectiveGrossRet = grossRet + (rk - rawRk);
    grossEquityDelta += eqBefore * effectiveGrossRet;
    feeEquityDelta += eqBefore * feeCost;
    fundingEquityDelta += eqBefore * fundingPnl;
    equity *= 1 + rk;
    if (equity > peakEquity) {
      peakEquity = equity;
    }
    const dd = peakEquity > 0 ? 1 - equity / peakEquity : 0;
    if (dd > maxDrawdown) {
      maxDrawdown = dd;
    }

    // Step 6 (Close-of-Bar Stop-Loss & Cooldown).
    if (Math.abs(pos) < FLAT_POS_EPS || (prevPos !== 0 && Math.sign(pos) !== Math.sign(prevPos))) {
      tradeEq = 1;
      tradePeak = 1;
    }
    if (Math.abs(pos) >= FLAT_POS_EPS) {
      tradeEq *= 1 + rk;
      if (tradeEq > tradePeak) {
        tradePeak = tradeEq;
      }
      if (slThreshold > 0 && tradePeak > 0 && 1 - tradeEq / tradePeak >= slThreshold) {
        cooldownLeft = Math.max(1, cooldownBars);
        tradeEq = 1;
        tradePeak = 1;
        stopLossTriggers += 1;
      }
    }

    // Step 7: commit bar outputs.
    if (Math.abs(pos) >= FLAT_POS_EPS) {
      nonFlatBars += 1;
      nonFlatAbsPosSum += Math.abs(pos);
    }
    if (Math.abs(pos) >= ACTIVE_POS_THRESHOLD) {
      activeBars += 1;
    }
    returns[k] = rk;
    positions[k] = pos;
    equityCurve[k] = equity;
    timestamps[k] = barTs;
    prevPos = pos;
  }

  const meanAbsPosition = nonFlatBars > 0 ? sanitizeNumber(nonFlatAbsPosSum / nonFlatBars) : 0;
  const normScale =
    meanAbsPosition > 0 && meanAbsPosition < 1
      ? 1 / Math.max(meanAbsPosition, ACTIVE_POS_THRESHOLD)
      : 1;
  let normEquity = 1;
  let normPeak = 1;
  let normalizedMaxDrawdown = 0;
  for (let k = 0; k < evalBars; k += 1) {
    normEquity = Math.max(0, normEquity * (1 + returns[k]! * normScale));
    if (normEquity > normPeak) {
      normPeak = normEquity;
    }
    const normDd = normPeak > 0 ? 1 - normEquity / normPeak : 0;
    if (normDd > normalizedMaxDrawdown) {
      normalizedMaxDrawdown = normDd;
    }
  }

  let realizedVol = 0;
  if (evalBars > 0) {
    let sum = 0;
    for (let k = 0; k < evalBars; k += 1) {
      sum += returns[k]!;
    }
    const mean = sum / evalBars;
    let sq = 0;
    for (let k = 0; k < evalBars; k += 1) {
      const d = returns[k]! - mean;
      sq += d * d;
    }
    realizedVol = sanitizeNumber(Math.sqrt(sq / evalBars));
  }

  const lastBarIdx = Math.max(0, startIdx + evalBars - 1 - delayBars);
  const lastSignal =
    cooldownLeft > 0
      ? 0
      : clamp(sanitizeNumber(ctx.evalAstAt(ast, asset, lastBarIdx, prevPos)), -1, 1);

  return {
    returns,
    positions,
    equityCurve,
    timestamps,
    activeBars,
    totalTurnover: sanitizeNumber(totalTurnover),
    netReturnPct: sanitizeNumber((equity - 1) * 100),
    grossReturnPct: sanitizeNumber(grossEquityDelta * 100),
    feeDragPct: sanitizeNumber(feeEquityDelta * 100),
    fundingPnlPct: sanitizeNumber(fundingEquityDelta * 100),
    maxDrawdown: sanitizeNumber(maxDrawdown),
    meanAbsPosition,
    rebalanceBars,
    normalizedMaxDrawdown: sanitizeNumber(normalizedMaxDrawdown),
    realizedVol,
    stopLossTriggers,
    lastSignal,
  };
}
