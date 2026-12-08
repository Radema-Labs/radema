import { describe, expect, it, vi } from 'vitest';
import {
  ASSETS,
  GENESIS_GENOMES,
  parseRademaDSL,
  type AlignedAssetSeries,
  type AlignedMarketBundle,
  type AssetSymbol,
  type Candle5m,
  type FundingPoint,
} from '../src/index.js';
import {
  BAR_MS,
  EPOCH_BARS,
  HOUR_MS,
  HYPERLIQUID_INFO_URL,
  PREVIEW_BARS,
  WARMUP_BARS,
  WARMUP_HOURS,
  alignCandlesAndFunding,
  fetchAlignedMarketBundle,
} from '../src/market/hypercore.js';
import { createFeatureContext } from '../src/eval/features.js';
import { TURNOVER_COST, evaluateStrategy } from '../src/eval/simulator.js';

const BASE_EVAL_START_MS = Date.UTC(2026, 5, 1, 12, 0, 0, 0); // 2026-06-01T12:00:00.000Z (exact hour)

function makeRawCandles(
  evalStartMs: number,
  evalBars: number,
  priceFn: (i: number) => { o: number; h: number; l: number; c: number; v: number },
): Candle5m[] {
  const gridStartMs = evalStartMs - WARMUP_BARS * BAR_MS;
  const total = WARMUP_BARS + evalBars;
  const out: Candle5m[] = [];
  for (let i = 0; i < total; i += 1) {
    const t = gridStartMs + i * BAR_MS;
    const p = priceFn(i);
    out.push({
      t,
      T: t + BAR_MS - 1,
      o: p.o,
      h: p.h,
      l: p.l,
      c: p.c,
      v: p.v,
    });
  }
  return out;
}

function makeConstantCandles(
  evalStartMs: number,
  evalBars: number,
  price: number,
  volume = 1000,
): Candle5m[] {
  return makeRawCandles(evalStartMs, evalBars, () => ({
    o: price,
    h: price,
    l: price,
    c: price,
    v: volume,
  }));
}

function makeSyntheticBundle(
  evalStartMs: number,
  evalBars: number,
  overrides?: Partial<
    Record<
      AssetSymbol,
      {
        rawCandles?: Candle5m[];
        rawFunding?: FundingPoint[];
      }
    >
  >,
): AlignedMarketBundle {
  const evalEndMs = evalStartMs + evalBars * BAR_MS;
  const cutoffMs = evalEndMs;
  const basePrices: Record<AssetSymbol, number> = {
    HYPE: 25,
    BTC: 95_000,
    ETH: 3_200,
    SOL: 180,
    NVDA: 140,
    TSLA: 310,
    SP500: 6_050,
    OIL: 74.5,
  };

  const seriesEntries = {} as Record<AssetSymbol, AlignedAssetSeries>;
  for (let aIdx = 0; aIdx < ASSETS.length; aIdx += 1) {
    const asset = ASSETS[aIdx]!;
    const ov = overrides?.[asset];
    const base = basePrices[asset];
    const rawCandles =
      ov?.rawCandles ??
      makeRawCandles(evalStartMs, evalBars, (i) => {
        const wave = Math.sin((i + aIdx * 7) * 0.13) * 0.015 + Math.cos(i * 0.05) * 0.008;
        const drift = i * 0.0001 * (aIdx % 2 === 0 ? 1 : -0.5);
        const c = base * (1 + wave + drift);
        const o = base * (1 + Math.sin((i - 0.5 + aIdx * 7) * 0.13) * 0.015 + drift);
        const h = Math.max(o, c) * 1.003;
        const l = Math.min(o, c) * 0.997;
        const v = 500 + 200 * Math.abs(Math.sin(i * 0.27 + aIdx));
        return { o, h, l, c, v };
      });

    const rawFunding =
      ov?.rawFunding ??
      Array.from({ length: WARMUP_HOURS + Math.ceil((evalBars * BAR_MS) / HOUR_MS) + 2 }, (_, h) => {
        const hourTs =
          Math.floor((evalStartMs - WARMUP_HOURS * HOUR_MS) / HOUR_MS) * HOUR_MS + h * HOUR_MS;
        return {
          time: hourTs + ((h * 19 + aIdx * 11) % 85) + 3, // realistic +3..+87ms jitter
          fundingRate: 0.00005 * Math.sin(h * 0.21 + aIdx) + 0.00001,
        };
      });

    seriesEntries[asset] = alignCandlesAndFunding({
      asset,
      rawCandles,
      rawFunding,
      evalStartMs,
      evalEndMs,
      cutoffMs,
    });
  }

  return {
    fetchedAtMs: cutoffMs,
    cutoffMs,
    evalStartMs,
    evalEndMs,
    series: seriesEntries,
  };
}

describe('Task 4 constants', () => {
  it('exports exact time, warmup, epoch, preview, and friction constants', () => {
    expect(BAR_MS).toBe(60_000);
    expect(HOUR_MS).toBe(3_600_000);
    expect(WARMUP_BARS).toBe(300);
    expect(WARMUP_HOURS).toBe(320);
    expect(EPOCH_BARS).toBe(30);
    expect(PREVIEW_BARS).toBe(360);
    expect(TURNOVER_COST).toBe(0.0007);
    expect(HYPERLIQUID_INFO_URL).toBe('https://api.hyperliquid.xyz/info');
  });
});

describe('alignCandlesAndFunding: forming-bar exclusion & gap-fill', () => {
  it('excludes unclosed forming bars (T >= cutoffMs) and forward-fills interior 1m gaps with v = 0', () => {
    const evalBars = 12;
    const evalStartMs = BASE_EVAL_START_MS;
    const evalEndMs = evalStartMs + evalBars * BAR_MS;
    // Cut off the very last eval bar so its raw candle is treated as forming
    const lastBarStart = evalEndMs - BAR_MS;
    const cutoffMs = evalEndMs - 1; // last bar has T = evalEndMs - 1 >= cutoffMs

    const fullCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      const p = 100 + i * 0.5;
      return { o: p - 0.1, h: p + 0.2, l: p - 0.2, c: p, v: 50 + i };
    });

    // Inject extreme forming-bar values on the last bar (must be dropped!)
    const lastCandle = fullCandles[fullCandles.length - 1]!;
    lastCandle.o = 999_999;
    lastCandle.h = 999_999;
    lastCandle.l = 1;
    lastCandle.c = 999_999;
    lastCandle.v = 999_999;
    expect(lastCandle.t).toBe(lastBarStart);
    expect(lastCandle.T).toBe(evalEndMs - 1);

    // Drop 3 interior bars (indices WARMUP_BARS + 2, +3, +4) AND 4 leading warmup bars (0..3)
    const droppedSet = new Set([0, 1, 2, 3, WARMUP_BARS + 2, WARMUP_BARS + 3, WARMUP_BARS + 4]);
    const gappedCandles = fullCandles.filter((_, idx) => !droppedSet.has(idx));

    const aligned = alignCandlesAndFunding({
      asset: 'HYPE',
      rawCandles: gappedCandles,
      rawFunding: [],
      evalStartMs,
      evalEndMs,
      cutoffMs,
    });

    expect(aligned.asset).toBe('HYPE');
    expect(aligned.evalStartIndex).toBe(WARMUP_BARS);
    expect(aligned.evalBars).toBe(evalBars);
    expect(aligned.candles).toHaveLength(WARMUP_BARS + evalBars);

    // Exact contiguous 300_000ms grid
    const gridStartMs = evalStartMs - WARMUP_BARS * BAR_MS;
    for (let i = 0; i < aligned.candles.length; i += 1) {
      expect(aligned.candles[i]!.t).toBe(gridStartMs + i * BAR_MS);
      expect(aligned.candles[i]!.T).toBe(gridStartMs + i * BAR_MS + BAR_MS - 1);
    }

    // Leading missing warmup bars back-filled from first valid candle (index 4, c = 102)
    const firstValidClose = 100 + 4 * 0.5;
    for (let i = 0; i < 4; i += 1) {
      expect(aligned.candles[i]!.o).toBe(firstValidClose);
      expect(aligned.candles[i]!.h).toBe(firstValidClose);
      expect(aligned.candles[i]!.l).toBe(firstValidClose);
      expect(aligned.candles[i]!.c).toBe(firstValidClose);
      expect(aligned.candles[i]!.v).toBe(0);
    }

    // Interior gap forward-filled flat from index WARMUP_BARS + 1
    const prevClose = aligned.candles[WARMUP_BARS + 1]!.c;
    for (const gapIdx of [WARMUP_BARS + 2, WARMUP_BARS + 3, WARMUP_BARS + 4]) {
      const c = aligned.candles[gapIdx]!;
      expect(c.o).toBe(prevClose);
      expect(c.h).toBe(prevClose);
      expect(c.l).toBe(prevClose);
      expect(c.c).toBe(prevClose);
      expect(c.v).toBe(0);
    }

    // Forming bar at the end was dropped and forward-filled from penultimate closed bar
    const penultimateClose = aligned.candles[aligned.candles.length - 2]!.c;
    const finalBar = aligned.candles[aligned.candles.length - 1]!;
    expect(finalBar.c).toBe(penultimateClose);
    expect(finalBar.o).toBe(penultimateClose);
    expect(finalBar.h).toBe(penultimateClose);
    expect(finalBar.l).toBe(penultimateClose);
    expect(finalBar.v).toBe(0);

    // Real-candle coverage metadata: 12 eval bars minus 3 interior gaps minus 1 forming final bar = 8 matched
    expect(aligned.matchedEvalBars).toBe(evalBars - 4);
    expect(aligned.hasFinalEvalBar).toBe(false);
  });

  it('reports full matchedEvalBars and hasFinalEvalBar=true when all eval candles are closed, and false when final bar is missing', () => {
    const evalBars = 10;
    const evalStartMs = BASE_EVAL_START_MS;
    const evalEndMs = evalStartMs + evalBars * BAR_MS;
    const fullCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      const p = 50 + i * 0.25;
      return { o: p, h: p + 0.1, l: p - 0.1, c: p, v: 200 };
    });

    // Drop 5 warmup bars only -> eval coverage must still be 100%
    const warmupGapped = fullCandles.filter((_, idx) => idx >= 5);
    const complete = alignCandlesAndFunding({
      asset: 'HYPE',
      rawCandles: warmupGapped,
      rawFunding: [],
      evalStartMs,
      evalEndMs,
      cutoffMs: evalEndMs,
    });
    expect(complete.matchedEvalBars).toBe(evalBars);
    expect(complete.hasFinalEvalBar).toBe(true);

    // Drop the final eval bar -> forward-filled final bar must set hasFinalEvalBar = false
    const missingFinal = fullCandles.slice(0, fullCandles.length - 1);
    const incomplete = alignCandlesAndFunding({
      asset: 'HYPE',
      rawCandles: missingFinal,
      rawFunding: [],
      evalStartMs,
      evalEndMs,
      cutoffMs: evalEndMs,
    });
    expect(incomplete.matchedEvalBars).toBe(evalBars - 1);
    expect(incomplete.hasFinalEvalBar).toBe(false);
  });

  it('snaps unaligned evalStartMs (+37_000ms) to exact 1m boundaries so Hyperliquid candles are never wiped flat', () => {
    const evalBars = 12;
    const unalignedStartMs = BASE_EVAL_START_MS + 37_000;
    const unalignedEndMs = BASE_EVAL_START_MS + evalBars * BAR_MS + 37_000;
    const cutoffMs = unalignedEndMs;

    // Hyperliquid 1m candles always open on exact :00 minute boundaries (t % BAR_MS === 0)
    const rawCandles = makeRawCandles(BASE_EVAL_START_MS, evalBars, (i) => {
      const p = 25 + i * 0.1;
      return { o: p - 0.05, h: p + 0.1, l: p - 0.1, c: p, v: 100 + i };
    });

    const aligned = alignCandlesAndFunding({
      asset: 'HYPE',
      rawCandles,
      rawFunding: [],
      evalStartMs: unalignedStartMs,
      evalEndMs: unalignedEndMs,
      cutoffMs,
    });

    expect(aligned.evalBars).toBe(evalBars);
    expect(aligned.candles).toHaveLength(WARMUP_BARS + evalBars);
    for (let k = 0; k < evalBars; k += 1) {
      const bar = aligned.candles[WARMUP_BARS + k]!;
      const expected = rawCandles[WARMUP_BARS + k]!;
      expect(bar.t % BAR_MS).toBe(0);
      expect(bar.t).toBe(expected.t);
      expect(bar.c).toBe(expected.c);
      expect(bar.v).toBe(expected.v);
      expect(bar.v).toBeGreaterThan(0);
    }
  });
});

describe('alignCandlesAndFunding & features: funding jitter bucketing and strict causality', () => {
  it('buckets +93ms jitter to UTC hour, deduplicates keeping last, and enforces bar 11:59 -> 11:00 vs bar 12:00 -> 12:00', () => {
    const evalStartMs = BASE_EVAL_START_MS; // 12:00:00.000Z
    const evalBars = 12;
    const evalEndMs = evalStartMs + evalBars * BAR_MS; // 13:00:00.000Z
    const hour11 = evalStartMs - HOUR_MS; // 11:00:00.000Z
    const hour12 = evalStartMs; // 12:00:00.000Z

    const rawCandles = makeConstantCandles(evalStartMs, evalBars, 100);
    const rawFunding: FundingPoint[] = [
      { time: hour11 + 14, fundingRate: 0.0001 }, // overwritten by duplicate below
      { time: hour11 + 61, fundingRate: 0.0002 }, // 11:00 -> 2.0 bps
      { time: hour12 + 93, fundingRate: 0.0005 }, // 12:00:00.093 -> 12:00:00.000 -> 5.0 bps
    ];

    const aligned = alignCandlesAndFunding({
      asset: 'HYPE',
      rawCandles,
      rawFunding,
      evalStartMs,
      evalEndMs,
      cutoffMs: evalEndMs,
    });

    // Verify exact bucketing in fundingRates Float64Array
    const idx11 = Math.floor((hour11 - aligned.fundingGridStartMs) / HOUR_MS);
    const idx12 = Math.floor((hour12 - aligned.fundingGridStartMs) / HOUR_MS);
    expect(aligned.fundingRates[idx11]).toBeCloseTo(0.0002, 12);
    expect(aligned.fundingRates[idx12]).toBeCloseTo(0.0005, 12);
    expect(aligned.hourlyFunding.find((p) => p.time === hour12)?.fundingRate).toBeCloseTo(
      0.0005,
      12,
    );

    const bundle = makeSyntheticBundle(evalStartMs, evalBars, {
      HYPE: { rawCandles, rawFunding },
    });
    const ctx = createFeatureContext(bundle);
    const { ast } = parseRademaDSL('funding()');

    // Bar WARMUP_BARS - 1 is 11:55:00.000 -> MUST read 11:00 (2.0 bps), NEVER 12:00 (5.0 bps)
    const bar1155Idx = WARMUP_BARS - 1;
    expect(aligned.candles[bar1155Idx]!.t).toBe(evalStartMs - BAR_MS);
    expect(ctx.evalAstAt(ast, 'HYPE', bar1155Idx)).toBeCloseTo(2.0, 10);

    // Bar WARMUP_BARS is 12:00:00.000 -> reads 12:00 (5.0 bps)
    const bar1200Idx = WARMUP_BARS;
    expect(aligned.candles[bar1200Idx]!.t).toBe(evalStartMs);
    expect(ctx.evalAstAt(ast, 'HYPE', bar1200Idx)).toBeCloseTo(5.0, 10);

    // In simulator: k=0 (12:00) decides from bar 11:55 -> clip(2.0 / 10, -1, 1) = 0.2
    // k=1 (12:05) decides from bar 12:00 -> clip(5.0 / 10, -1, 1) = 0.5
    const posAst = parseRademaDSL('clip(funding() / 10, -1, 1)').ast;
    const sim = evaluateStrategy({
      ast: posAst,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle,
      evalBars,
      featureContext: ctx,
    });
    expect(sim.positions[0]).toBeCloseTo(0.2, 10);
    expect(sim.positions[1]).toBeCloseTo(0.5, 10);
  });
});

describe('fetchAlignedMarketBundle', () => {
  it('posts exact Hyperliquid info payloads, parses string OHLCV/funding, and drops forming bars', async () => {
    const evalBars = 6;
    const evalStartMs = BASE_EVAL_START_MS;
    const evalEndMs = evalStartMs + evalBars * BAR_MS;
    const cutoffMs = evalEndMs;

    const capturedBodies: Array<Record<string, unknown>> = [];
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      capturedBodies.push(body);
      expect(init?.method).toBe('POST');
      expect(init?.signal).toBeDefined();

      if (body.type === 'candleSnapshot') {
        const req = body.req as { coin: string; interval: string; startTime: number; endTime: number };
        expect(req.interval).toBe('1m');
        expect(req.startTime).toBe(evalStartMs - WARMUP_BARS * BAR_MS);
        expect(req.endTime).toBe(evalEndMs);

        const raw = makeConstantCandles(evalStartMs, evalBars, 50, 250).map((c) => ({
          t: c.t,
          T: c.T,
          s: req.coin,
          i: '1m',
          o: String(c.o),
          h: String(c.h),
          l: String(c.l),
          c: String(c.c),
          v: String(c.v),
          n: 10,
        }));
        // Append an unclosed forming candle at evalEndMs (T >= cutoffMs)
        raw.push({
          t: evalEndMs,
          T: evalEndMs + BAR_MS - 1,
          s: req.coin,
          i: '1m',
          o: '9999',
          h: '9999',
          l: '9999',
          c: '9999',
          v: '9999',
          n: 1,
        });
        return new Response(JSON.stringify(raw), { status: 200 });
      }

      if (body.type === 'fundingHistory') {
        expect(body.startTime).toBe(evalStartMs - WARMUP_HOURS * HOUR_MS);
        expect(body.endTime).toBe(evalEndMs + 5_000);
        return new Response(
          JSON.stringify([
            {
              coin: body.coin,
              fundingRate: '0.000125',
              premium: '0.0001',
              time: evalStartMs + 47,
            },
          ]),
          { status: 200 },
        );
      }

      return new Response('unexpected', { status: 400 });
    });

    const bundle = await fetchAlignedMarketBundle({
      assets: ['HYPE', 'BTC'],
      evalStartMs,
      evalEndMs,
      cutoffMs,
      fetcher: mockFetch as unknown as typeof fetch,
    });

    expect(mockFetch).toHaveBeenCalledTimes(4); // 2 assets x (candles + funding)
    expect(capturedBodies.some((b) => b.type === 'candleSnapshot')).toBe(true);
    expect(capturedBodies.some((b) => b.type === 'fundingHistory')).toBe(true);
    expect(bundle.evalStartMs).toBe(evalStartMs);
    expect(bundle.evalEndMs).toBe(evalEndMs);
    expect(bundle.cutoffMs).toBe(cutoffMs);
    expect(bundle.series.HYPE.candles).toHaveLength(WARMUP_BARS + evalBars);
    expect(bundle.series.BTC.candles).toHaveLength(WARMUP_BARS + evalBars);
    expect(bundle.series.HYPE.candles[WARMUP_BARS]!.c).toBe(50);
    expect(bundle.series.HYPE.fundingByBar[WARMUP_BARS]).toBeCloseTo(0.000125, 12);
  });

  it('throws a descriptive error when Hyperliquid returns a non-OK HTTP status', async () => {
    const failFetch = vi.fn(async () => new Response('rate limited', { status: 429 }));
    await expect(
      fetchAlignedMarketBundle({
        assets: ['HYPE'],
        evalStartMs: BASE_EVAL_START_MS,
        evalEndMs: BASE_EVAL_START_MS + 6 * BAR_MS,
        cutoffMs: BASE_EVAL_START_MS + 6 * BAR_MS,
        fetcher: failFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/HTTP 429/);
  });

  it('requests fundingHistory with endTime + 5_000 buffer to capture jittered final-hour funding while preserving cutoffMs causality', async () => {
    const evalBars = 60; // 12:00..13:00 exact hour boundary at evalEndMs
    const evalStartMs = BASE_EVAL_START_MS;
    const evalEndMs = evalStartMs + HOUR_MS;
    const cutoffMs = evalEndMs;

    let observedFundingEndTime: number | null = null;
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (body.type === 'candleSnapshot') {
        const raw = makeConstantCandles(evalStartMs, evalBars, 40, 150).map((c) => ({
          t: c.t,
          T: c.T,
          o: String(c.o),
          h: String(c.h),
          l: String(c.l),
          c: String(c.c),
          v: String(c.v),
        }));
        return new Response(JSON.stringify(raw), { status: 200 });
      }
      if (body.type === 'fundingHistory') {
        observedFundingEndTime = Number(body.endTime);
        // Simulate Hyperliquid API strictly filtering time <= endTime
        const allRecords = [
          { coin: body.coin, fundingRate: '0.0001', time: evalStartMs + 25 },
          { coin: body.coin, fundingRate: '0.00042', time: evalEndMs + 93 }, // +93ms jitter past evalEndMs
          { coin: body.coin, fundingRate: '0.00999', time: evalEndMs + HOUR_MS + 12 }, // future hour
        ].filter((r) => r.time <= Number(body.endTime));
        return new Response(JSON.stringify(allRecords), { status: 200 });
      }
      return new Response('unexpected', { status: 400 });
    });

    const bundle = await fetchAlignedMarketBundle({
      assets: ['HYPE'],
      evalStartMs,
      evalEndMs,
      cutoffMs,
      fetcher: mockFetch as unknown as typeof fetch,
    });

    expect(observedFundingEndTime).toBe(evalEndMs + 5_000);
    const series = bundle.series.HYPE;
    const endHourIdx = Math.floor((evalEndMs - series.fundingGridStartMs) / HOUR_MS);
    expect(series.fundingRates[endHourIdx]).toBeCloseTo(0.00042, 12);
    expect(series.hourlyFunding.some((p) => p.time === evalEndMs + HOUR_MS)).toBe(false);
  });
});

describe('11 memoized O(N) features exactness', () => {
  it('computes ret, ema, zscore, vol, volume_z, hl_range, pressure, funding, funding_z, funding_delta, beta_spread accurately', () => {
    const evalBars = 12;
    const evalStartMs = BASE_EVAL_START_MS;

    // Controlled geometric + oscillatory prices for exact formula checks
    const btcCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      const base = 100 * Math.exp(0.002 * i + 0.01 * Math.sin(i * 0.4));
      return {
        o: base * 0.998,
        h: base * 1.005,
        l: base * 0.995,
        c: base,
        v: 100 + (i % 5) * 25,
      };
    });

    // HYPE moves with exact beta = 2 against BTC log returns on every step
    const hypeCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      const btcC = btcCandles[i]!.c;
      const btcC0 = btcCandles[0]!.c;
      const c = 20 * Math.pow(btcC / btcC0, 2);
      return {
        o: c * 0.999,
        h: c * 1.006,
        l: c * 0.994,
        c,
        v: 200 + (i % 4) * 50,
      };
    });

    const hour12 = evalStartMs;
    const hypeFunding: FundingPoint[] = [
      { time: hour12 - 4 * HOUR_MS + 10, fundingRate: 0.0001 },
      { time: hour12 - 3 * HOUR_MS + 10, fundingRate: 0.0002 },
      { time: hour12 - 2 * HOUR_MS + 10, fundingRate: 0.0003 },
      { time: hour12 - 1 * HOUR_MS + 10, fundingRate: 0.0004 },
      { time: hour12 + 10, fundingRate: 0.0005 },
    ];

    const bundle = makeSyntheticBundle(evalStartMs, evalBars, {
      BTC: { rawCandles: btcCandles },
      HYPE: { rawCandles: hypeCandles, rawFunding: hypeFunding },
    });
    const ctx = createFeatureContext(bundle);
    const idx = WARMUP_BARS;

    // 1. ret(4)
    const expectedRet = Math.log(btcCandles[idx]!.c / btcCandles[idx - 4]!.c);
    expect(ctx.evalAstAt(parseRademaDSL('ret(4)').ast, 'BTC', idx)).toBeCloseTo(expectedRet, 12);

    // 2. ema(6)
    let e = btcCandles[0]!.c;
    const alpha = 2 / 7;
    for (let i = 1; i <= idx; i += 1) {
      e = alpha * btcCandles[i]!.c + (1 - alpha) * e;
    }
    const expectedEma = (btcCandles[idx]!.c - e) / e;
    expect(ctx.evalAstAt(parseRademaDSL('ema(6)').ast, 'BTC', idx)).toBeCloseTo(expectedEma, 12);

    // 3. zscore(5)
    const slice5 = btcCandles.slice(idx - 4, idx + 1).map((c) => c.c);
    const mean5 = slice5.reduce((a, b) => a + b, 0) / 5;
    const std5 = Math.sqrt(slice5.reduce((a, b) => a + (b - mean5) ** 2, 0) / 5);
    expect(ctx.evalAstAt(parseRademaDSL('zscore(5)').ast, 'BTC', idx)).toBeCloseTo(
      (btcCandles[idx]!.c - mean5) / std5,
      10,
    );

    // 4. vol(5)
    const rets5: number[] = [];
    for (let j = idx - 4; j <= idx; j += 1) {
      rets5.push(Math.log(btcCandles[j]!.c / btcCandles[j - 1]!.c));
    }
    const rMean = rets5.reduce((a, b) => a + b, 0) / 5;
    const rStd = Math.sqrt(rets5.reduce((a, b) => a + (b - rMean) ** 2, 0) / 5);
    expect(ctx.evalAstAt(parseRademaDSL('vol(5)').ast, 'BTC', idx)).toBeCloseTo(rStd, 12);

    // 5. volume_z(5)
    const vols5 = btcCandles.slice(idx - 4, idx + 1).map((c) => c.v);
    const vMean = vols5.reduce((a, b) => a + b, 0) / 5;
    const vStd = Math.sqrt(vols5.reduce((a, b) => a + (b - vMean) ** 2, 0) / 5);
    expect(ctx.evalAstAt(parseRademaDSL('volume_z(5)').ast, 'BTC', idx)).toBeCloseTo(
      (btcCandles[idx]!.v - vMean) / vStd,
      10,
    );

    // 6. hl_range(4)
    const hl4 =
      btcCandles
        .slice(idx - 3, idx + 1)
        .reduce((acc, c) => acc + (c.h - c.l) / c.c, 0) / 4;
    expect(ctx.evalAstAt(parseRademaDSL('hl_range(4)').ast, 'BTC', idx)).toBeCloseTo(hl4, 12);

    // 7. pressure(4)
    const pr4 =
      btcCandles
        .slice(idx - 3, idx + 1)
        .reduce((acc, c) => acc + (c.c - c.o) / (c.h - c.l + 1e-9), 0) / 4;
    expect(ctx.evalAstAt(parseRademaDSL('pressure(4)').ast, 'BTC', idx)).toBeCloseTo(pr4, 12);

    // 8. funding()
    expect(ctx.evalAstAt(parseRademaDSL('funding()').ast, 'HYPE', idx)).toBeCloseTo(5.0, 10);

    // 9. funding_z(4) at hour12 uses [0.0002, 0.0003, 0.0004, 0.0005]
    const fSlice = [0.0002, 0.0003, 0.0004, 0.0005];
    const fMean = fSlice.reduce((a, b) => a + b, 0) / 4;
    const fStd = Math.sqrt(fSlice.reduce((a, b) => a + (b - fMean) ** 2, 0) / 4);
    expect(ctx.evalAstAt(parseRademaDSL('funding_z(4)').ast, 'HYPE', idx)).toBeCloseTo(
      (0.0005 - fMean) / fStd,
      10,
    );

    // 10. funding_delta(3) at hour12 = (0.0005 - 0.0002) * 1e4 = 3.0 bps
    expect(ctx.evalAstAt(parseRademaDSL('funding_delta(3)').ast, 'HYPE', idx)).toBeCloseTo(
      3.0,
      10,
    );

    // 11. beta_spread(refAsset, n)
    // Same-asset returns exact 0
    expect(ctx.evalAstAt(parseRademaDSL('beta_spread(HYPE, 12)').ast, 'HYPE', idx)).toBe(0);
    // HYPE = 2x BTC log return -> beta ~ 2 -> residual ~ 0
    expect(
      Math.abs(ctx.evalAstAt(parseRademaDSL('beta_spread(BTC, 12)').ast, 'HYPE', idx)),
    ).toBeLessThan(1e-6);

    // Extreme 10x correlation -> beta clipped at +5 so spread ~ (10 - 5) * ret_ref = 5 * ret_ref
    const extremeCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      const btcC = btcCandles[i]!.c;
      const btcC0 = btcCandles[0]!.c;
      const c = 10 * Math.pow(btcC / btcC0, 10);
      return { o: c, h: c, l: c, c, v: 100 };
    });
    const extremeBundle = makeSyntheticBundle(evalStartMs, evalBars, {
      BTC: { rawCandles: btcCandles },
      SOL: { rawCandles: extremeCandles },
    });
    const extremeCtx = createFeatureContext(extremeBundle);
    const refRet12 = Math.log(btcCandles[idx]!.c / btcCandles[idx - 12]!.c);
    expect(extremeCtx.evalAstAt(parseRademaDSL('beta_spread(BTC, 12)').ast, 'SOL', idx)).toBeCloseTo(
      5 * refRet12,
      5,
    );
  });
});

describe('evaluateStrategy: zero-lookahead, exact 7 bps friction, and hourly funding accounting', () => {
  it('charges 7 bps entry friction at k=0, 0 funding at k=0, and exact pos*fundingRate at k>0 hour boundaries', () => {
    const evalBars = 70; // 70 minutes: 12:00..13:09 (hour boundaries at k=0 [12:00] and k=60 [13:00])
    const evalStartMs = BASE_EVAL_START_MS; // 12:00:00.000Z

    // Price rises +1% on bar k=0 (idx=300), flat on k=1..60 (13:00), +2% on k=61
    const rawCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      let c = 100;
      if (i >= WARMUP_BARS && i < WARMUP_BARS + 61) {
        c = 101;
      } else if (i >= WARMUP_BARS + 61) {
        c = 103.02; // +2% over 101
      }
      return { o: c, h: c, l: c, c, v: 100 };
    });

    const rawFunding: FundingPoint[] = [
      { time: evalStartMs + 20, fundingRate: 0.001 }, // 12:00 (k=0 -> MUST NOT BE CHARGED)
      { time: evalStartMs + HOUR_MS + 35, fundingRate: 0.002 }, // 13:00 (k=60 -> MUST BE CHARGED)
    ];

    const bundle = makeSyntheticBundle(evalStartMs, evalBars, {
      HYPE: { rawCandles, rawFunding },
    });

    // Constant +1 long
    const longRes = evaluateStrategy({
      ast: parseRademaDSL('1').ast,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle,
      evalBars,
    });

    expect(longRes.returns).toHaveLength(evalBars);
    expect(longRes.positions).toHaveLength(evalBars);
    expect(longRes.equityCurve).toHaveLength(evalBars);
    expect(longRes.timestamps).toHaveLength(evalBars);
    expect(longRes.activeBars).toBe(evalBars);
    expect(longRes.totalTurnover).toBeCloseTo(1, 12); // entered once at k=0, held forever

    // k=0: priceRet = +0.01, fee = 0.0007, funding = 0
    expect(longRes.returns[0]).toBeCloseTo(0.01 - 0.0007, 12);
    // k=1..59: flat price, 0 turnover, 0 funding
    for (let k = 1; k < 60; k += 1) {
      expect(longRes.returns[k]).toBe(0);
    }
    // k=60 (13:00 hour boundary, k > 0): flat price, 0 turnover, long pays +0.002 funding
    expect(longRes.returns[60]).toBeCloseTo(-0.002, 12);
    // k=61: +2% price return
    expect(longRes.returns[61]).toBeCloseTo(0.02, 12);
    expect(longRes.lastSignal).toBe(1);

    // Constant -1 short earns positive funding at k=60 (13:00)
    const shortRes = evaluateStrategy({
      ast: parseRademaDSL('-1').ast,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle,
      evalBars,
    });
    expect(shortRes.returns[0]).toBeCloseTo(-0.01 - 0.0007, 12);
    expect(shortRes.returns[60]).toBeCloseTo(+0.002, 12);
    expect(shortRes.lastSignal).toBe(-1);
  });

  it('enforces strict zero-lookahead: mutating bar k price cannot affect bar k position', () => {
    const evalBars = 12;
    const evalStartMs = BASE_EVAL_START_MS;
    const ast = parseRademaDSL('sign(ret(2))').ast;

    const candlesA = makeRawCandles(evalStartMs, evalBars, (i) => {
      const c = 100 + i * 0.1;
      return { o: c, h: c, l: c, c, v: 100 };
    });
    const candlesB = candlesA.map((c) => ({ ...c }));
    // Massive -50% crash at bar k=4 (idx = WARMUP_BARS + 4)
    candlesB[WARMUP_BARS + 4]!.c = 50;
    candlesB[WARMUP_BARS + 4]!.l = 50;

    const bundleA = makeSyntheticBundle(evalStartMs, evalBars, { HYPE: { rawCandles: candlesA } });
    const bundleB = makeSyntheticBundle(evalStartMs, evalBars, { HYPE: { rawCandles: candlesB } });

    const resA = evaluateStrategy({
      ast,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle: bundleA,
      evalBars,
    });
    const resB = evaluateStrategy({
      ast,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle: bundleB,
      evalBars,
    });

    // Bar k=4 position is decided at bar k=3 close -> MUST be identical despite bar k=4 crash!
    expect(resB.positions[4]).toBe(resA.positions[4]);
    // Bar k=5 position is decided at bar k=4 close -> reacts to the crash (-1 vs +1)
    expect(resA.positions[5]).toBe(1);
    expect(resB.positions[5]).toBe(-1);
  });
});

describe('evaluateStrategy: stop-loss & cooldown state machine', () => {
  it('forces pos=0 for cooldownBars after open-trade drawdown >= stopLossBps and charges close-out friction', () => {
    const evalBars = 10;
    const evalStartMs = BASE_EVAL_START_MS;

    // k=0: +2% (tradePeak rises to ~1.0193), k=1: -4% drop (drawdown > 300 bps -> stop-loss triggers!)
    // k=2,3,4: forced flat cooldown (3 bars); k=5: re-enters +1
    const rawCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      let c = 100;
      if (i === WARMUP_BARS) {
        c = 102;
      } else if (i >= WARMUP_BARS + 1) {
        c = 97.92; // -4% from 102
      }
      return { o: c, h: c, l: c, c, v: 100 };
    });

    const bundle = makeSyntheticBundle(evalStartMs, evalBars, {
      HYPE: { rawCandles, rawFunding: [] },
    });

    const res = evaluateStrategy({
      ast: parseRademaDSL('1').ast,
      asset: 'HYPE',
      stopLossBps: 300, // 3%
      cooldownBars: 3,
      bundle,
      evalBars,
    });

    expect(res.stopLossTriggers).toBe(1);
    expect(res.positions[0]).toBe(1);
    expect(res.positions[1]).toBe(1);
    // Forced flat for exactly 3 cooldown bars (k=2, 3, 4)
    expect(res.positions[2]).toBe(0);
    expect(res.positions[3]).toBe(0);
    expect(res.positions[4]).toBe(0);
    // Re-enters at k=5
    expect(res.positions[5]).toBe(1);

    // Close-out friction charged on exit bar k=2 (turnover = |0 - 1| = 1 -> -0.0007)
    expect(res.returns[2]).toBeCloseTo(-TURNOVER_COST, 12);
    expect(res.returns[3]).toBe(0);
    expect(res.returns[4]).toBe(0);
    // Re-entry friction charged on k=5 (turnover = |1 - 0| = 1 -> -0.0007)
    expect(res.returns[5]).toBeCloseTo(-TURNOVER_COST, 12);

    // Total turnover: 1 (entry k=0) + 1 (exit k=2) + 1 (re-entry k=5) = 3
    expect(res.totalTurnover).toBeCloseTo(3, 12);
    // Active bars: 10 - 3 flat cooldown bars = 7
    expect(res.activeBars).toBe(7);
  });

  it('resets open-trade peak/equity on direction flip so prior drawdown does not falsely trigger stop-loss', () => {
    const evalBars = 6;
    const evalStartMs = BASE_EVAL_START_MS;
    // Price drops -2% at k=0 (while long -> drawdown 2.07% < 3%), then signal flips short at k=1,
    // price rises +1.5% at k=1 (short drawdown ~1.64% < 3%). Without reset, combined drawdown would exceed 3%.
    const rawCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      let c = 100;
      if (i === WARMUP_BARS - 1) {
        c = 101; // ret(2) > 0 at bar WARMUP_BARS-1 -> k=0 goes +1 long
      } else if (i === WARMUP_BARS) {
        c = 98.98; // -2% from 101 -> ret(2) < 0 at bar WARMUP_BARS -> k=1 flips to -1 short
      } else if (i >= WARMUP_BARS + 1) {
        c = 100.46; // +1.5% against short
      }
      return { o: c, h: c, l: c, c, v: 100 };
    });

    const bundle = makeSyntheticBundle(evalStartMs, evalBars, {
      HYPE: { rawCandles, rawFunding: [] },
    });

    const res = evaluateStrategy({
      ast: parseRademaDSL('sign(ret(2))').ast,
      asset: 'HYPE',
      stopLossBps: 300,
      cooldownBars: 2,
      bundle,
      evalBars,
    });

    expect(res.positions[0]).toBe(1);
    expect(res.positions[1]).toBe(-1);
    expect(res.stopLossTriggers).toBe(0);
  });

  it('outputs lastSignal === 0 when strategy hits stop-loss on the final bar (including cooldownBars === 0)', () => {
    const evalBars = 4;
    const evalStartMs = BASE_EVAL_START_MS;
    // Price flat through k=0..2, then crashes -5% on final bar k=3 -> triggers 300 bps stop-loss
    const rawCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      const c = i === WARMUP_BARS + evalBars - 1 ? 95 : 100;
      return { o: c, h: c, l: c, c, v: 100 };
    });

    const bundle = makeSyntheticBundle(evalStartMs, evalBars, {
      HYPE: { rawCandles, rawFunding: [] },
    });

    const withCooldown = evaluateStrategy({
      ast: parseRademaDSL('1').ast,
      asset: 'HYPE',
      stopLossBps: 300,
      cooldownBars: 2,
      bundle,
      evalBars,
    });
    expect(withCooldown.stopLossTriggers).toBe(1);
    expect(withCooldown.lastSignal).toBe(0);

    // With cooldownBars === 0, stop-loss still forces at least 1 flat exit bar so lastSignal === 0
    const zeroCooldown = evaluateStrategy({
      ast: parseRademaDSL('1').ast,
      asset: 'HYPE',
      stopLossBps: 300,
      cooldownBars: 0,
      bundle,
      evalBars,
    });
    expect(zeroCooldown.stopLossTriggers).toBe(1);
    expect(zeroCooldown.lastSignal).toBe(0);
  });

  it('H1: charges hourly funding strictly on held prevPos (entry at HH:00 pays 0, stop-loss exit at HH:00 still pays held prevPos)', () => {
    const evalBars = 70; // k=0 is 12:00, k=60 is 13:00 exact hour boundary
    const evalStartMs = BASE_EVAL_START_MS;

    // Case A: Strategy stays flat (0) until k=59 close, then enters +1 at k=60 (13:00 hour boundary).
    // At k=59 (idx = WARMUP_BARS + 59), price rises so ret(2) > 0 ONLY starting at k=59 close -> k=60 pos = +1, prevPos = 0.
    const entryCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      const c = i >= WARMUP_BARS + 59 ? 101 : 100;
      return { o: c, h: c, l: c, c, v: 100 };
    });
    const rawFunding: FundingPoint[] = [
      { time: evalStartMs + HOUR_MS + 15, fundingRate: 0.002 }, // 13:00 (k=60)
    ];
    const entryBundle = makeSyntheticBundle(evalStartMs, evalBars, {
      HYPE: { rawCandles: entryCandles, rawFunding },
    });

    const entryRes = evaluateStrategy({
      ast: parseRademaDSL('sign(ret(2))').ast,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle: entryBundle,
      evalBars,
    });
    expect(entryRes.positions[59]).toBe(0);
    expect(entryRes.positions[60]).toBe(1);
    // Entered AT 13:00 (prevPos = 0 -> pos = 1): price flat on k=60, only entry fee charged, ZERO funding!
    expect(entryRes.returns[60]).toBeCloseTo(-TURNOVER_COST, 12);
    expect(entryRes.fundingPnlPct).toBeCloseTo(0, 12);

    // Case B: Strategy holds +1 into k=59, crashes -5% on k=59 triggering stop-loss, so k=60 flattens to pos=0.
    // Because prevPos = 1 was held into the 13:00 snapshot, k=60 MUST pay both exit friction AND 1 * fundingRate!
    const exitCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      const c = i >= WARMUP_BARS + 59 ? 95 : 100;
      return { o: c, h: c, l: c, c, v: 100 };
    });
    const exitBundle = makeSyntheticBundle(evalStartMs, evalBars, {
      HYPE: { rawCandles: exitCandles, rawFunding },
    });
    const exitRes = evaluateStrategy({
      ast: parseRademaDSL('1').ast,
      asset: 'HYPE',
      stopLossBps: 300,
      cooldownBars: 2,
      bundle: exitBundle,
      evalBars,
    });
    expect(exitRes.stopLossTriggers).toBe(1);
    expect(exitRes.positions[59]).toBe(1);
    expect(exitRes.positions[60]).toBe(0);
    // k=60: price flat (95 -> 95), exit turnover = 1 (-TURNOVER_COST), funding on held prevPos = 1 (-0.002)
    expect(exitRes.returns[60]).toBeCloseTo(-TURNOVER_COST - 0.002, 12);
    expect(exitRes.fundingPnlPct).toBeLessThan(0);
    expect(exitRes.grossReturnPct - exitRes.feeDragPct + exitRes.fundingPnlPct).toBeCloseTo(
      exitRes.netReturnPct,
      9,
    );
  });

  it('H2: flattens positions[k + 1] === 0 with exit turnover and flat prevPos for ntz even when cooldownBars === 0', () => {
    const evalBars = 8;
    const evalStartMs = BASE_EVAL_START_MS;
    // Flat through k=0, crashes -5% at k=1 (triggers 300 bps SL), flat thereafter
    const rawCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      const c = i >= WARMUP_BARS + 1 ? 95 : 100;
      return { o: c, h: c, l: c, c, v: 100 };
    });
    const bundle = makeSyntheticBundle(evalStartMs, evalBars, {
      HYPE: { rawCandles, rawFunding: [] },
    });

    // Constant +1 strategy with cooldownBars === 0 must still flatten on k=2 and re-enter on k=3
    const res = evaluateStrategy({
      ast: parseRademaDSL('1').ast,
      asset: 'HYPE',
      stopLossBps: 300,
      cooldownBars: 0,
      bundle,
      evalBars,
    });
    expect(res.stopLossTriggers).toBe(1);
    expect(res.positions[0]).toBe(1);
    expect(res.positions[1]).toBe(1);
    expect(res.positions[2]).toBe(0);
    expect(res.positions[3]).toBe(1);
    expect(res.returns[2]).toBeCloseTo(-TURNOVER_COST, 12);
    expect(res.returns[3]).toBeCloseTo(-TURNOVER_COST, 12);
    expect(res.totalTurnover).toBeCloseTo(3, 12);

    // Verify flat prevPos = 0 is passed into ntz on k=3 after cooldownBars === 0 stop-loss exit at k=2:
    // k=0: ret(2)=0 > -0.01 -> target=0.8 -> enters 0.8; k=1: -5% crash triggers SL; k=2: forced flat (prevPos=0);
    // k=3: ret(2) at bar k=2 is log(95/100) < -0.01 -> target=0.2; since |0.2 - 0| < 0.3, ntz holds 0!
    const ntzSlRes = evaluateStrategy({
      ast: parseRademaDSL('ntz(if_gt(ret(2), -0.01, 0.8, 0.2), 0.3)').ast,
      asset: 'HYPE',
      stopLossBps: 300,
      cooldownBars: 0,
      bundle,
      evalBars,
    });
    expect(ntzSlRes.stopLossTriggers).toBe(1);
    expect(ntzSlRes.positions[0]).toBeCloseTo(0.8, 12);
    expect(ntzSlRes.positions[1]).toBeCloseTo(0.8, 12);
    expect(ntzSlRes.positions[2]).toBe(0);
    expect(ntzSlRes.positions[3]).toBe(0);
  });
});

describe('sanitization & numerical stability', () => {
  it('handles div-by-zero, inverted clip bounds, flat high-magnitude BTC zscore, and produces zero NaN/Infinity', () => {
    const evalBars = 12;
    const evalStartMs = BASE_EVAL_START_MS;
    // Flat BTC price at 100_000 tests catastrophic-cancellation immunity
    const flatBtc = makeConstantCandles(evalStartMs, evalBars, 100_000, 500);
    const bundle = makeSyntheticBundle(evalStartMs, evalBars, {
      BTC: { rawCandles: flatBtc, rawFunding: [] },
    });
    const ctx = createFeatureContext(bundle);
    const idx = WARMUP_BARS;

    // 1 / 0 -> 0
    expect(ctx.evalAstAt(parseRademaDSL('1 / 0').ast, 'BTC', idx)).toBe(0);
    expect(ctx.evalAstAt(parseRademaDSL('1 / (ret(2) - ret(2))').ast, 'BTC', idx)).toBe(0);

    // clip(x, 1, -1) auto-swaps inverted bounds
    expect(ctx.evalAstAt(parseRademaDSL('clip(0.5, 1, -1)').ast, 'BTC', idx)).toBe(0.5);
    expect(ctx.evalAstAt(parseRademaDSL('clip(5, 1, -1)').ast, 'BTC', idx)).toBe(1);
    expect(ctx.evalAstAt(parseRademaDSL('clip(-5, 1, -1)').ast, 'BTC', idx)).toBe(-1);

    // Flat-price zscore(12) -> exact 0 (zero cancellation drift even at 100_000)
    expect(ctx.evalAstAt(parseRademaDSL('zscore(12)').ast, 'BTC', idx)).toBe(0);
    expect(ctx.evalAstAt(parseRademaDSL('volume_z(12)').ast, 'BTC', idx)).toBe(0);
    expect(ctx.evalAstAt(parseRademaDSL('vol(12)').ast, 'BTC', idx)).toBe(0);
    expect(ctx.evalAstAt(parseRademaDSL('funding_z(12)').ast, 'BTC', idx)).toBe(0);

    // sign deadzone |x| <= 1e-12 -> 0
    expect(ctx.evalAstAt(parseRademaDSL('sign(0)').ast, 'BTC', idx)).toBe(0);
    expect(ctx.evalAstAt(parseRademaDSL('sign(0.001)').ast, 'BTC', idx)).toBe(1);
    expect(ctx.evalAstAt(parseRademaDSL('sign(-0.001)').ast, 'BTC', idx)).toBe(-1);

    // Full simulation with pathological division expression has zero NaN/Infinity
    const res = evaluateStrategy({
      ast: parseRademaDSL('tanh((1 / 0) + zscore(12) + clip(2, 1, -1) - 1)').ast,
      asset: 'BTC',
      stopLossBps: 300,
      cooldownBars: 3,
      bundle,
      evalBars,
      featureContext: ctx,
    });
    for (let k = 0; k < evalBars; k += 1) {
      expect(Number.isFinite(res.returns[k])).toBe(true);
      expect(Number.isFinite(res.positions[k])).toBe(true);
      expect(Number.isFinite(res.equityCurve[k])).toBe(true);
    }
    expect(Number.isFinite(res.netReturnPct)).toBe(true);
    expect(Number.isFinite(res.maxDrawdown)).toBe(true);
    expect(Number.isFinite(res.realizedVol)).toBe(true);
    expect(Number.isFinite(res.lastSignal)).toBe(true);
  });
});

describe('all 10 Genesis genomes performance & validity', () => {
  it('evaluates all 10 Genesis genomes over 30 bars + 300 warmup in < 50ms with finite outputs', () => {
    const bundle = makeSyntheticBundle(BASE_EVAL_START_MS, EPOCH_BARS);
    const parsedGenomes = GENESIS_GENOMES.map((g) => ({
      genome: g,
      ast: parseRademaDSL(g.dsl).ast,
    }));

    const t0 = performance.now();
    const ctx = createFeatureContext(bundle);
    const results = parsedGenomes.map(({ genome, ast }) =>
      evaluateStrategy({
        ast,
        asset: genome.asset,
        stopLossBps: genome.stopLossBps,
        cooldownBars: genome.cooldownBars,
        bundle,
        evalBars: EPOCH_BARS,
        featureContext: ctx,
      }),
    );
    const elapsedMs = performance.now() - t0;

    expect(results).toHaveLength(10);
    expect(elapsedMs).toBeLessThan(50);

    for (const res of results) {
      expect(res.returns).toHaveLength(EPOCH_BARS);
      expect(res.positions).toHaveLength(EPOCH_BARS);
      expect(res.equityCurve).toHaveLength(EPOCH_BARS);
      expect(res.timestamps).toHaveLength(EPOCH_BARS);
      expect(Number.isFinite(res.netReturnPct)).toBe(true);
      expect(Number.isFinite(res.maxDrawdown)).toBe(true);
      expect(res.maxDrawdown).toBeGreaterThanOrEqual(0);
      expect(res.maxDrawdown).toBeLessThanOrEqual(1);
      expect(Number.isFinite(res.realizedVol)).toBe(true);
      expect(res.realizedVol).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(res.lastSignal)).toBe(true);
      expect(res.lastSignal).toBeGreaterThanOrEqual(-1);
      expect(res.lastSignal).toBeLessThanOrEqual(1);

      for (let k = 0; k < EPOCH_BARS; k += 1) {
        expect(Number.isFinite(res.returns[k])).toBe(true);
        expect(Number.isFinite(res.positions[k])).toBe(true);
        expect(res.positions[k]!).toBeGreaterThanOrEqual(-1);
        expect(res.positions[k]!).toBeLessThanOrEqual(1);
        expect(Number.isFinite(res.equityCurve[k])).toBe(true);
        expect(res.equityCurve[k]!).toBeGreaterThan(0);
      }

      // Exact 3-way PnL attribution conservation identity
      expect(res.feeDragPct).toBeGreaterThanOrEqual(0);
      expect(res.grossReturnPct - res.feeDragPct + res.fundingPnlPct).toBeCloseTo(
        res.netReturnPct,
        9,
      );
      // ntz() Fee Shield still rebalances dynamically on real swings (>= 2 rebalances)
      expect(res.rebalanceBars).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('DSL v2 causal features, ntz hysteresis fee-shield, and 3-way PnL attribution', () => {
  it('computes basis(), basis_z(n), efficiency(n), vwap_z(n), wick_skew(n), and lead_ret(ASSET, n) accurately and causally', () => {
    const evalBars = 12;
    const evalStartMs = BASE_EVAL_START_MS;
    const hour12 = evalStartMs;

    // Monotonic uptrend on BTC -> efficiency = 1.0, exact simple lead_ret
    const btcCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      const c = 100 + i * 0.5;
      return { o: c - 0.1, h: c + 0.2, l: c - 0.2, c, v: 100 };
    });

    // Controlled HYPE candles with asymmetric lower wicks and weighted volume
    const hypeCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      const c = 20 + (i % 4) * 0.5 + (i >= WARMUP_BARS ? 0.25 : 0);
      const o = c - 0.1;
      // Lower wick = 0.6, upper wick = 0.2, total range = 0.9 -> skew = (0.6 - 0.2) / 0.9 = 4/9
      const l = Math.min(o, c) - 0.6;
      const h = Math.max(o, c) + 0.2;
      const v = i % 2 === 0 ? 1000 : 200;
      return { o, h, l, c, v };
    });

    const hypeFunding: FundingPoint[] = [
      { time: hour12 - 3 * HOUR_MS + 15, fundingRate: 0.0001, premium: 0.0002 },
      { time: hour12 - 2 * HOUR_MS + 15, fundingRate: 0.0001, premium: 0.0004 },
      { time: hour12 - 1 * HOUR_MS + 15, fundingRate: 0.0002, premium: 0.0006 },
      { time: hour12 + 42, fundingRate: 0.0003, premium: 0.0010 }, // 10.0 bps at 12:00
    ];

    const bundle = makeSyntheticBundle(evalStartMs, evalBars, {
      BTC: { rawCandles: btcCandles },
      HYPE: { rawCandles: hypeCandles, rawFunding: hypeFunding },
    });
    const ctx = createFeatureContext(bundle);
    const idx1159 = WARMUP_BARS - 1;
    const idx1200 = WARMUP_BARS;

    // 1. basis(): strict causality across hour boundary (11:59 reads 6.0 bps, 12:00 reads 10.0 bps)
    expect(ctx.evalAstAt(parseRademaDSL('basis()').ast, 'HYPE', idx1159)).toBeCloseTo(6.0, 10);
    expect(ctx.evalAstAt(parseRademaDSL('basis()').ast, 'HYPE', idx1200)).toBeCloseTo(10.0, 10);

    // 2. basis_z(4) at 12:00 uses [0.0002, 0.0004, 0.0006, 0.0010]
    const premSlice = [0.0002, 0.0004, 0.0006, 0.0010];
    const pMean = premSlice.reduce((a, b) => a + b, 0) / 4;
    const pStd = Math.sqrt(premSlice.reduce((a, b) => a + (b - pMean) ** 2, 0) / 4);
    expect(ctx.evalAstAt(parseRademaDSL('basis_z(4)').ast, 'HYPE', idx1200)).toBeCloseTo(
      (0.0010 - pMean) / pStd,
      10,
    );

    // 3. efficiency(10): straight monotonic uptrend on BTC gives exact 1.0
    expect(ctx.evalAstAt(parseRademaDSL('efficiency(10)').ast, 'BTC', idx1200)).toBeCloseTo(1.0, 10);
    // Perfect zig-zag back to start gives exact 0.0
    const chopCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      const c = i % 2 === 0 ? 100 : 102;
      return { o: c, h: c, l: c, c, v: 100 };
    });
    const chopBundle = makeSyntheticBundle(evalStartMs, evalBars, { SOL: { rawCandles: chopCandles } });
    const chopCtx = createFeatureContext(chopBundle);
    expect(chopCtx.evalAstAt(parseRademaDSL('efficiency(10)').ast, 'SOL', idx1200)).toBeCloseTo(0, 10);

    // 4. vwap_z(4): exact typicalPrice volume-weighted average vs rolling close std
    const hSlice = hypeCandles.slice(idx1200 - 3, idx1200 + 1);
    const sumPV = hSlice.reduce((acc, b) => acc + ((b.h + b.l + b.c) / 3) * b.v, 0);
    const sumV = hSlice.reduce((acc, b) => acc + b.v, 0);
    const vwap = sumPV / sumV;
    const cMean = hSlice.reduce((acc, b) => acc + b.c, 0) / 4;
    const cStd = Math.sqrt(hSlice.reduce((acc, b) => acc + (b.c - cMean) ** 2, 0) / 4);
    expect(ctx.evalAstAt(parseRademaDSL('vwap_z(4)').ast, 'HYPE', idx1200)).toBeCloseTo(
      (hypeCandles[idx1200]!.c - vwap) / cStd,
      10,
    );

    // 5. wick_skew(4): every HYPE bar has skew = (0.6 - 0.2) / 0.9 = 4/9
    expect(ctx.evalAstAt(parseRademaDSL('wick_skew(4)').ast, 'HYPE', idx1200)).toBeCloseTo(
      4 / 9,
      10,
    );
    // Zero-range candles give exact 0 wick_skew
    const flatBundle = makeSyntheticBundle(evalStartMs, evalBars, {
      ETH: { rawCandles: makeConstantCandles(evalStartMs, evalBars, 3000, 0) },
    });
    const flatCtx = createFeatureContext(flatBundle);
    expect(flatCtx.evalAstAt(parseRademaDSL('wick_skew(4)').ast, 'ETH', idx1200)).toBe(0);
    expect(flatCtx.evalAstAt(parseRademaDSL('vwap_z(4)').ast, 'ETH', idx1200)).toBe(0);

    // 6. lead_ret(BTC, 5) evaluated on HYPE uses BTC's simple 5-bar return
    const expectedLeadRet =
      (btcCandles[idx1200]!.c - btcCandles[idx1200 - 5]!.c) / btcCandles[idx1200 - 5]!.c;
    expect(ctx.evalAstAt(parseRademaDSL('lead_ret(BTC, 5)').ast, 'HYPE', idx1200)).toBeCloseTo(
      expectedLeadRet,
      12,
    );

    // Zero-lookahead check on lead_ret: mutating BTC bar k=4 must NOT alter HYPE bar k=4 position
    const btcMutated = btcCandles.map((c) => ({ ...c }));
    btcMutated[WARMUP_BARS + 4]!.c = 1;
    const bundleMut = makeSyntheticBundle(evalStartMs, evalBars, {
      BTC: { rawCandles: btcMutated },
      HYPE: { rawCandles: hypeCandles, rawFunding: hypeFunding },
    });
    const leadAst = parseRademaDSL('tanh(50 * lead_ret(BTC, 5))').ast;
    const simBase = evaluateStrategy({
      ast: leadAst,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle,
      evalBars,
    });
    const simMut = evaluateStrategy({
      ast: leadAst,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle: bundleMut,
      evalBars,
    });
    expect(simMut.positions[4]).toBe(simBase.positions[4]);
    expect(simMut.positions[5]).not.toBe(simBase.positions[5]);
  });

  it('reduces turnover and feeDragPct with ntz(expr, delta) hysteresis vs unwrapped baseline', () => {
    const evalBars = 120;
    const evalStartMs = BASE_EVAL_START_MS;
    // Realistic 1m microstructure jitter around a slow wave where raw signal chatters +/-0.10 bar-to-bar
    const noisyCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      const slow = Math.sin(i * 0.06) * 0.02;
      const microNoise = (i % 2 === 0 ? 1 : -1) * 0.0004;
      const c = 25 * (1 + slow + microNoise);
      const o = c * (i % 2 === 0 ? 0.9997 : 1.0003);
      const h = Math.max(o, c) * 1.001;
      const l = Math.min(o, c) * 0.999;
      return { o, h, l, c, v: 600 + (i % 5) * 120 };
    });
    const bundle = makeSyntheticBundle(evalStartMs, evalBars, {
      HYPE: { rawCandles: noisyCandles },
    });
    const ctx = createFeatureContext(bundle);

    const rawAst = parseRademaDSL('tanh(18 * ema(18) - 0.15 * vwap_z(12))').ast;
    const shieldedAst = parseRademaDSL(
      'ntz(tanh(18 * ema(18) - 0.15 * vwap_z(12)), 0.2)',
    ).ast;

    const rawSim = evaluateStrategy({
      ast: rawAst,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle,
      evalBars,
      featureContext: ctx,
    });
    const shieldedSim = evaluateStrategy({
      ast: shieldedAst,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle,
      evalBars,
      featureContext: ctx,
    });

    expect(shieldedSim.totalTurnover).toBeLessThan(rawSim.totalTurnover * 0.5);
    expect(shieldedSim.feeDragPct).toBeLessThan(rawSim.feeDragPct * 0.5);

    // Every non-zero position step under ntz(expr, 0.2) must be >= 0.2
    let prev = 0;
    for (const pos of shieldedSim.positions) {
      const step = Math.abs(pos - prev);
      if (step > 1e-12) {
        expect(step).toBeGreaterThanOrEqual(0.2 - 1e-9);
      }
      prev = pos;
    }

    // 3-way PnL attribution conservation holds on both runs
    expect(rawSim.grossReturnPct - rawSim.feeDragPct + rawSim.fundingPnlPct).toBeCloseTo(
      rawSim.netReturnPct,
      9,
    );
    expect(
      shieldedSim.grossReturnPct - shieldedSim.feeDragPct + shieldedSim.fundingPnlPct,
    ).toBeCloseTo(shieldedSim.netReturnPct, 9);
  });

  it('verifies exact 3-way PnL attribution, frictionMultiplier, and extraDelayBars', () => {
    const evalBars = 70;
    const evalStartMs = BASE_EVAL_START_MS;
    const rawCandles = makeRawCandles(evalStartMs, evalBars, (i) => {
      let c = 100;
      if (i >= WARMUP_BARS && i < WARMUP_BARS + 61) c = 101;
      else if (i >= WARMUP_BARS + 61) c = 103.02;
      return { o: c, h: c, l: c, c, v: 100 };
    });
    const rawFunding: FundingPoint[] = [
      { time: evalStartMs + 10, fundingRate: 0.001 }, // k=0 not charged
      { time: evalStartMs + HOUR_MS + 10, fundingRate: 0.002 }, // k=60 charged
    ];
    const bundle = makeSyntheticBundle(evalStartMs, evalBars, {
      HYPE: { rawCandles, rawFunding },
    });

    const baseSim = evaluateStrategy({
      ast: parseRademaDSL('1').ast,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle,
      evalBars,
    });
    expect(baseSim.feeDragPct).toBeCloseTo(0.07, 10);
    expect(baseSim.fundingPnlPct).toBeLessThan(0); // long paid positive funding
    expect(baseSim.grossReturnPct - baseSim.feeDragPct + baseSim.fundingPnlPct).toBeCloseTo(
      baseSim.netReturnPct,
      10,
    );

    const stressSim = evaluateStrategy({
      ast: parseRademaDSL('1').ast,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle,
      evalBars,
      frictionMultiplier: 1.5,
    });
    expect(stressSim.feeDragPct).toBeCloseTo(baseSim.feeDragPct * 1.5, 10);
    expect(stressSim.netReturnPct).toBeLessThan(baseSim.netReturnPct);

    // extraDelayBars=1 shifts signal lookup by 1 additional closed bar
    const oscBundle = makeSyntheticBundle(evalStartMs, 20);
    const sigAst = parseRademaDSL('sign(ret(2))').ast;
    const d0 = evaluateStrategy({
      ast: sigAst,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle: oscBundle,
      evalBars: 20,
      extraDelayBars: 0,
    });
    const d1 = evaluateStrategy({
      ast: sigAst,
      asset: 'HYPE',
      stopLossBps: 0,
      cooldownBars: 0,
      bundle: oscBundle,
      evalBars: 20,
      extraDelayBars: 1,
    });
    for (let k = 1; k < 20; k += 1) {
      expect(d1.positions[k]).toBe(d0.positions[k - 1]);
    }
  });
});
