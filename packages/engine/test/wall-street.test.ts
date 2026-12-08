import { describe, expect, it, vi } from 'vitest';
import ts from 'typescript';
import {
  ASSETS,
  BAR_MS,
  CRYPTO_ASSETS,
  DSL_MAX_DEPTH,
  DSL_MAX_NODES,
  EPOCH_BARS,
  GENESIS_GENOMES,
  HOUR_MS,
  MARKET_SPECS,
  THESIS_STARTER_PRESETS,
  WALL_STREET_ASSETS,
  WARMUP_BARS,
  WARMUP_HOURS,
  alignCandlesAndFunding,
  canonicalPrint,
  compileThesisDeterministic,
  createFeatureContext,
  evaluateStrategy,
  exportRunnableBot,
  fetchAlignedMarketBundle,
  getAssetFromHyperliquidCoin,
  getHyperliquidCoin,
  getMarketCategory,
  getUniqueHip3Dexes,
  getWallStreetMarketStatus,
  isWallStreetAsset,
  mutateWithOptionalLLM,
  parseRademaDSL,
  type AlignedAssetSeries,
  type AlignedMarketBundle,
  type AssetSymbol,
  type Candle5m,
  type FundingPoint,
} from '../src/index.js';

const BASE_EVAL_START_MS = Date.UTC(2026, 5, 1, 14, 0, 0, 0);

function makeCandles(evalStartMs: number, evalBars: number, basePrice: number, phase = 0): Candle5m[] {
  const gridStartMs = evalStartMs - WARMUP_BARS * BAR_MS;
  const totalBars = WARMUP_BARS + evalBars;
  const out: Candle5m[] = [];
  for (let i = 0; i < totalBars; i += 1) {
    const t = gridStartMs + i * BAR_MS;
    const wave = Math.sin((i + phase * 7) * 0.13) * 0.015 + Math.cos(i * 0.05) * 0.008;
    const drift = i * 0.0001 * (phase % 2 === 0 ? 1 : -0.5);
    const c = basePrice * (1 + wave + drift);
    const o = basePrice * (1 + Math.sin((i - 0.5 + phase * 7) * 0.13) * 0.015 + drift);
    const h = Math.max(o, c) * 1.003;
    const l = Math.min(o, c) * 0.997;
    const v = 500 + 200 * Math.abs(Math.sin(i * 0.27 + phase));
    out.push({ t, T: t + BAR_MS - 1, o, h, l, c, v });
  }
  return out;
}

function makeAllAssetsBundle(evalStartMs: number, evalBars: number): AlignedMarketBundle {
  const evalEndMs = evalStartMs + evalBars * BAR_MS;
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
  const series = {} as Record<AssetSymbol, AlignedAssetSeries>;
  for (let i = 0; i < ASSETS.length; i += 1) {
    const asset = ASSETS[i]!;
    const rawCandles = makeCandles(evalStartMs, evalBars, basePrices[asset], i);
    const rawFunding: FundingPoint[] = Array.from(
      { length: WARMUP_HOURS + Math.ceil((evalBars * BAR_MS) / HOUR_MS) + 2 },
      (_, h) => ({
        time:
          Math.floor((evalStartMs - WARMUP_HOURS * HOUR_MS) / HOUR_MS) * HOUR_MS +
          h * HOUR_MS +
          25,
        fundingRate: 0.00004 * Math.sin(h * 0.21 + i),
        premium: 0.00007 * Math.cos(h * 0.19 + i),
      }),
    );
    series[asset] = alignCandlesAndFunding({
      asset,
      rawCandles,
      rawFunding,
      evalStartMs,
      evalEndMs,
      cutoffMs: evalEndMs,
    });
  }
  return {
    fetchedAtMs: evalEndMs,
    cutoffMs: evalEndMs,
    evalStartMs,
    evalEndMs,
    series,
  };
}

describe('Wall Street 24/7 (HIP-3 trade.xyz) asset registry & MARKET_SPECS', () => {
  it('defines canonical CRYPTO_ASSETS, WALL_STREET_ASSETS, ASSETS, and exact MARKET_SPECS mappings', () => {
    expect(CRYPTO_ASSETS).toEqual(['HYPE', 'BTC', 'ETH', 'SOL']);
    expect(WALL_STREET_ASSETS).toEqual(['NVDA', 'TSLA', 'SP500', 'OIL']);
    expect(ASSETS).toEqual(['HYPE', 'BTC', 'ETH', 'SOL', 'NVDA', 'TSLA', 'SP500', 'OIL']);

    expect(MARKET_SPECS.HYPE).toEqual({
      symbol: 'HYPE',
      hlCoin: 'HYPE',
      dex: null,
      category: 'crypto',
      label: 'Hyperliquid',
      shortName: 'HYPE',
      priceDecimals: 3,
      defaultRefAsset: 'BTC',
    });
    expect(MARKET_SPECS.NVDA).toEqual({
      symbol: 'NVDA',
      hlCoin: 'xyz:NVDA',
      dex: 'xyz',
      category: 'wallstreet',
      label: 'Nvidia 24/7 Perp',
      shortName: 'NVDA',
      priceDecimals: 2,
      defaultRefAsset: 'SP500',
    });
    expect(MARKET_SPECS.TSLA).toEqual({
      symbol: 'TSLA',
      hlCoin: 'xyz:TSLA',
      dex: 'xyz',
      category: 'wallstreet',
      label: 'Tesla 24/7 Perp',
      shortName: 'TSLA',
      priceDecimals: 2,
      defaultRefAsset: 'SP500',
    });
    expect(MARKET_SPECS.SP500).toEqual({
      symbol: 'SP500',
      hlCoin: 'xyz:SP500',
      dex: 'xyz',
      category: 'wallstreet',
      label: 'S&P 500 24/7 Perp',
      shortName: 'S&P 500',
      priceDecimals: 1,
      defaultRefAsset: 'NVDA',
    });
    expect(MARKET_SPECS.OIL).toEqual({
      symbol: 'OIL',
      hlCoin: 'xyz:BRENTOIL',
      dex: 'xyz',
      category: 'wallstreet',
      label: 'Brent Oil 24/7 Perp',
      shortName: 'BRENT OIL',
      priceDecimals: 3,
      defaultRefAsset: 'SP500',
    });

    expect(getHyperliquidCoin('HYPE')).toBe('HYPE');
    expect(getHyperliquidCoin('NVDA')).toBe('xyz:NVDA');
    expect(getHyperliquidCoin('OIL')).toBe('xyz:BRENTOIL');

    expect(getAssetFromHyperliquidCoin('NVDA')).toBe('NVDA');
    expect(getAssetFromHyperliquidCoin('xyz:NVDA')).toBe('NVDA');
    expect(getAssetFromHyperliquidCoin('xyz:BRENTOIL')).toBe('OIL');
    expect(getAssetFromHyperliquidCoin('OIL')).toBe('OIL');
    expect(getAssetFromHyperliquidCoin('HYPE')).toBe('HYPE');
    expect(getAssetFromHyperliquidCoin('DOGE')).toBeNull();

    expect(getMarketCategory('BTC')).toBe('crypto');
    expect(getMarketCategory('NVDA')).toBe('wallstreet');
    expect(isWallStreetAsset('SOL')).toBe(false);
    expect(isWallStreetAsset('OIL')).toBe(true);
    expect(getUniqueHip3Dexes()).toEqual(['xyz']);
  });

  it('classifies NYSE open, weekday after-hours/pre-market, and weekend ET sessions accurately', () => {
    // Wednesday 2026-06-03 10:30 EDT (UTC-4 -> 14:30 UTC): NYSE OPEN
    const nyseOpenMs = Date.UTC(2026, 5, 3, 14, 30, 0);
    expect(getWallStreetMarketStatus(nyseOpenMs)).toEqual({
      isNyseOpen: true,
      isWeekend: false,
      badge: 'NYSE OPEN · HL HIP-3 LIVE',
      headline: 'Wall Street & Hyperliquid Live',
    });

    // Exact open boundary 09:30 EDT (13:30 UTC) -> open; exact close 16:00 EDT (20:00 UTC) -> closed
    expect(getWallStreetMarketStatus(Date.UTC(2026, 5, 3, 13, 30, 0)).isNyseOpen).toBe(true);
    expect(getWallStreetMarketStatus(Date.UTC(2026, 5, 3, 20, 0, 0))).toEqual({
      isNyseOpen: false,
      isWeekend: false,
      badge: 'NYSE CLOSED · HL HIP-3 24/7 LIVE',
      headline: 'After-Hours Wall Street AI Live',
    });

    // Weekday midnight ET (00:15 EDT = 04:15 UTC) -> after-hours, not weekend
    expect(getWallStreetMarketStatus(Date.UTC(2026, 5, 3, 4, 15, 0))).toEqual({
      isNyseOpen: false,
      isWeekend: false,
      badge: 'NYSE CLOSED · HL HIP-3 24/7 LIVE',
      headline: 'After-Hours Wall Street AI Live',
    });

    // Saturday 2026-06-06 15:00 UTC (11:00 EDT) -> weekend
    expect(getWallStreetMarketStatus(Date.UTC(2026, 5, 6, 15, 0, 0))).toEqual({
      isNyseOpen: false,
      isWeekend: true,
      badge: 'WEEKEND GAP ORACLE · NYSE CLOSED',
      headline: 'Wall Street Closed — AI Trading 24/7',
    });

    // Sunday 2026-06-07 18:00 UTC (14:00 EDT) -> weekend
    expect(getWallStreetMarketStatus(Date.UTC(2026, 5, 7, 18, 0, 0))).toEqual({
      isNyseOpen: false,
      isWeekend: true,
      badge: 'WEEKEND GAP ORACLE · NYSE CLOSED',
      headline: 'Wall Street Closed — AI Trading 24/7',
    });
  });
});

describe('Wall Street Genesis Genomes (GEN-007..GEN-010)', () => {
  it('preserves GEN-001..006 and parses, prints, and evaluates all 10 GENESIS_GENOMES cleanly', () => {
    expect(GENESIS_GENOMES).toHaveLength(10);

    const wsGenomes = GENESIS_GENOMES.slice(6);
    expect(wsGenomes.map((g) => ({ id: g.id, asset: g.asset, name: g.name }))).toEqual([
      { id: 'GEN-007', asset: 'NVDA', name: 'NVDA/SP500 AI Beta Residual' },
      { id: 'GEN-008', asset: 'TSLA', name: 'TSLA Mean-Reversion Shield' },
      { id: 'GEN-009', asset: 'SP500', name: 'S&P 500 Macro Trend Drift' },
      { id: 'GEN-010', asset: 'OIL', name: 'Brent Oil Shock Momentum' },
    ]);

    const bundle = makeAllAssetsBundle(BASE_EVAL_START_MS, EPOCH_BARS);
    const ctx = createFeatureContext(bundle);

    for (const genome of GENESIS_GENOMES) {
      const parsed = parseRademaDSL(genome.dsl);
      expect(parsed.ast.kind).toBe('ntz');
      expect(parsed.depth).toBeLessThanOrEqual(DSL_MAX_DEPTH);
      expect(parsed.nodes).toBeLessThanOrEqual(DSL_MAX_NODES);
      expect(canonicalPrint(parsed.ast)).toBe(genome.dsl);

      const sim = evaluateStrategy({
        ast: parsed.ast,
        asset: genome.asset,
        stopLossBps: genome.stopLossBps,
        cooldownBars: genome.cooldownBars,
        bundle,
        evalBars: EPOCH_BARS,
        featureContext: ctx,
      });
      expect(sim.returns).toHaveLength(EPOCH_BARS);
      expect(Number.isFinite(sim.netReturnPct)).toBe(true);
      expect(sim.rebalanceBars).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('Wall Street Thesis Compiler & LLM Mutator', () => {
  it('resolves Wall Street theses and aliases accurately', () => {
    const nvdaLag = compileThesisDeterministic({
      thesis: 'Long NVDA when it lags S&P 500',
    });
    expect(nvdaLag.asset).toBe('NVDA');
    expect(nvdaLag.dsl).toContain('SP500');
    expect(() => parseRademaDSL(nvdaLag.dsl)).not.toThrow();

    const oilFade = compileThesisDeterministic({
      thesis: 'Fade Brent Oil spikes',
    });
    expect(oilFade.asset).toBe('OIL');
    expect(() => parseRademaDSL(oilFade.dsl)).not.toThrow();

    const tslaRes = compileThesisDeterministic({
      thesis: 'Trade Tesla VWAP reversion relative to SPY with 14% fee shield',
    });
    expect(tslaRes.asset).toBe('TSLA');
    expect(tslaRes.dsl).toContain('beta_spread(SP500, 24)');
    expect(tslaRes.dsl).toContain('ntz(');

    // Includes Wall Street starter presets
    expect(THESIS_STARTER_PRESETS.some((p) => p.asset === 'NVDA')).toBe(true);
    expect(THESIS_STARTER_PRESETS.some((p) => p.asset === 'OIL')).toBe(true);
  });

  it('includes all 8 assets in LLM mutation prompt and accepts Wall Street LLM mutations', async () => {
    let capturedPrompt = '';
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };
      capturedPrompt = body.contents?.[0]?.parts?.[0]?.text ?? '';
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      formula: 'ntz(tanh(-20 * beta_spread(SP500, 18) + 0.4 * pressure(6)), 0.14)',
                      asset: 'NVDA',
                      stopLossBps: 210,
                      cooldownBars: 4,
                      rationale: 'Tightens NVDA/SP500 residual beta window to 18m.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const res = await mutateWithOptionalLLM({
      parents: [GENESIS_GENOMES[6]!],
      seed: 77,
      geminiApiKey: 'mock-key',
      fetcher: mockFetch,
    });
    expect(capturedPrompt).toContain(ASSETS.join(', '));
    expect(res.origin).toBe('llm');
    expect(res.genome.asset).toBe('NVDA');
    expect(res.genome.dsl).toContain('beta_spread(SP500, 18)');
  });
});

describe('HyperCore HIP-3 transport boundary & resilience (hypercore.ts & bot-exporter.ts)', () => {
  it('sends xyz:NVDA / xyz:BRENTOIL to Hyperliquid API and survives transient HIP-3 errors without crashing crypto', async () => {
    const evalBars = 6;
    const evalStartMs = BASE_EVAL_START_MS;
    const evalEndMs = evalStartMs + evalBars * BAR_MS;
    const cutoffMs = evalEndMs;

    const seenCoins = new Set<string>();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        type?: string;
        coin?: string;
        req?: { coin: string };
      };
      const coin = body.type === 'candleSnapshot' ? body.req?.coin : body.coin;
      if (coin) {
        seenCoins.add(coin);
      }
      // Simulate transient HIP-3 failure on xyz:BRENTOIL
      if (coin === 'xyz:BRENTOIL') {
        return new Response('HIP-3 backend hiccup', { status: 503 });
      }
      if (body.type === 'candleSnapshot') {
        const rows = makeCandles(evalStartMs, evalBars, coin === 'xyz:NVDA' ? 140 : 25).map((c) => ({
          t: c.t,
          T: c.T,
          o: String(c.o),
          h: String(c.h),
          l: String(c.l),
          c: String(c.c),
          v: String(c.v),
        }));
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (body.type === 'fundingHistory') {
        return new Response(
          JSON.stringify([{ coin, fundingRate: '0.0001', premium: '0.00005', time: evalStartMs + 20 }]),
          { status: 200 },
        );
      }
      return new Response('unexpected', { status: 400 });
    });

    try {
      const bundle = await fetchAlignedMarketBundle({
        assets: ['HYPE', 'NVDA', 'OIL'],
        evalStartMs,
        evalEndMs,
        cutoffMs,
        fetcher: mockFetch as unknown as typeof fetch,
      });

      expect(seenCoins.has('HYPE')).toBe(true);
      expect(seenCoins.has('xyz:NVDA')).toBe(true);
      expect(seenCoins.has('xyz:BRENTOIL')).toBe(true);
      expect(seenCoins.has('NVDA')).toBe(false);
      expect(seenCoins.has('OIL')).toBe(false);

      expect(bundle.series.HYPE.asset).toBe('HYPE');
      expect(bundle.series.NVDA.asset).toBe('NVDA');
      expect(bundle.series.OIL).toBeUndefined();
      expect(bundle.degradedAssets).toEqual(['OIL']);
      expect(warnSpy).toHaveBeenCalled();

      // Cross-asset feature referencing a missing degraded HIP-3 asset returns 0 safely instead of crashing
      const ctx = createFeatureContext(bundle);
      expect(ctx.evalAstAt(parseRademaDSL('beta_spread(OIL, 12)').ast, 'NVDA', WARMUP_BARS)).toBe(0);
      expect(ctx.evalAstAt(parseRademaDSL('lead_ret(OIL, 6)').ast, 'NVDA', WARMUP_BARS)).toBe(0);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('still fails strictly when a core CRYPTO_ASSETS market errors', async () => {
    const evalBars = 6;
    const evalStartMs = BASE_EVAL_START_MS;
    const evalEndMs = evalStartMs + evalBars * BAR_MS;

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failCryptoFetch = vi.fn(async () => new Response('down', { status: 503 }));
    try {
      await expect(
        fetchAlignedMarketBundle({
          assets: ['HYPE', 'NVDA'],
          evalStartMs,
          evalEndMs,
          cutoffMs: evalEndMs,
          fetcher: failCryptoFetch as unknown as typeof fetch,
          retryDelaysMs: [1, 2],
        }),
      ).rejects.toThrow(/HTTP 503/);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('recovers from transient HTTP 429 rate-limits with backoff and bounds asset concurrency to <= 6 in-flight POSTs', async () => {
    const evalBars = 6;
    const evalStartMs = BASE_EVAL_START_MS;
    const evalEndMs = evalStartMs + evalBars * BAR_MS;
    const cutoffMs = evalEndMs;

    let inFlight = 0;
    let maxInFlight = 0;
    const attemptsByKey = new Map<string, number>();

    const throttledFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      try {
        await new Promise((resolve) => setTimeout(resolve, 4));
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          type?: string;
          coin?: string;
          req?: { coin: string };
        };
        const coin = body.type === 'candleSnapshot' ? (body.req?.coin ?? '') : (body.coin ?? '');
        const key = `${body.type}:${coin}`;
        const attempt = (attemptsByKey.get(key) ?? 0) + 1;
        attemptsByKey.set(key, attempt);

        // Return 429 on first attempt for xyz:NVDA candles (with numeric Retry-After: 0) and HYPE funding
        if (attempt === 1 && (key === 'candleSnapshot:xyz:NVDA' || key === 'fundingHistory:HYPE')) {
          return new Response('rate limited', {
            status: 429,
            headers: { 'Retry-After': '0' },
          });
        }

        if (body.type === 'candleSnapshot') {
          const rows = makeCandles(evalStartMs, evalBars, 100).map((c) => ({
            t: c.t,
            T: c.T,
            o: String(c.o),
            h: String(c.h),
            l: String(c.l),
            c: String(c.c),
            v: String(c.v),
          }));
          return new Response(JSON.stringify(rows), { status: 200 });
        }

        return new Response(
          JSON.stringify([{ coin, fundingRate: '0.0001', premium: '0.00005', time: evalStartMs + 20 }]),
          { status: 200 },
        );
      } finally {
        inFlight -= 1;
      }
    });

    const bundle = await fetchAlignedMarketBundle({
      assets: ASSETS,
      evalStartMs,
      evalEndMs,
      cutoffMs,
      fetcher: throttledFetch as unknown as typeof fetch,
      retryDelaysMs: [2, 5],
    });

    expect(maxInFlight).toBeLessThanOrEqual(6);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
    expect(attemptsByKey.get('candleSnapshot:xyz:NVDA')).toBe(2);
    expect(attemptsByKey.get('fundingHistory:HYPE')).toBe(2);
    expect(Object.keys(bundle.series)).toEqual([...ASSETS]);
    expect(bundle.degradedAssets).toBeUndefined();

    // Non-retryable HTTP 400 fails immediately without retrying
    const badRequestFetch = vi.fn(async () => new Response('bad request', { status: 400 }));
    await expect(
      fetchAlignedMarketBundle({
        assets: ['HYPE'],
        evalStartMs,
        evalEndMs,
        cutoffMs,
        fetcher: badRequestFetch as unknown as typeof fetch,
        retryDelaysMs: [500, 500],
      }),
    ).rejects.toThrow(/HTTP 400/);
    expect(badRequestFetch).toHaveBeenCalledTimes(2); // 1 candle + 1 funding, zero retries
  });

  it('exports Wall Street bots that fetch xyz:NVDA / xyz:SP500 / xyz:BRENTOIL from Hyperliquid API', async () => {
    const nvdaGenome = GENESIS_GENOMES[6]!;
    const oilGenome = GENESIS_GENOMES[9]!;
    expect(nvdaGenome.asset).toBe('NVDA');
    expect(oilGenome.asset).toBe('OIL');

    const nvdaCode = exportRunnableBot(nvdaGenome);
    const oilCode = exportRunnableBot(oilGenome);
    expect(nvdaCode).toContain('xyz:NVDA');
    expect(nvdaCode).toContain('xyz:SP500');
    expect(oilCode).toContain('xyz:BRENTOIL');

    const js = ts.transpileModule(nvdaCode, {
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        strict: true,
      },
    });
    expect(js.diagnostics ?? []).toHaveLength(0);

    const requestedCoins = new Set<string>();
    const origFetch = globalThis.fetch;
    const origLog = console.log;
    console.log = () => {};
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        type?: string;
        coin?: string;
        req?: { coin: string; startTime: number; endTime: number };
      };
      if (body.type === 'candleSnapshot' && body.req) {
        requestedCoins.add(body.req.coin);
        const lastClosedOpen = Math.floor(body.req.endTime / BAR_MS) * BAR_MS - BAR_MS;
        const rows = [];
        let idx = 0;
        for (let t = body.req.startTime; t <= lastClosedOpen; t += BAR_MS) {
          const base =
            body.req.coin === 'xyz:NVDA'
              ? 140 * Math.exp(0.001 * idx)
              : 6000 * Math.exp(0.0004 * idx);
          rows.push({
            t,
            T: t + BAR_MS - 1,
            o: String(base * 0.999),
            h: String(base * 1.002),
            l: String(base * 0.998),
            c: String(base),
            v: '500',
          });
          idx += 1;
        }
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (body.type === 'fundingHistory' && body.coin) {
        requestedCoins.add(body.coin);
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as typeof fetch;

    try {
      const dataUrl = `data:text/javascript;base64,${Buffer.from(js.outputText, 'utf8').toString('base64')}`;
      const mod = (await import(dataUrl)) as {
        runOnce: () => Promise<{ asset: string; targetPosition: number; dryRun: boolean }>;
      };
      const out = await mod.runOnce();
      expect(out.asset).toBe('NVDA');
      expect(out.dryRun).toBe(true);
      expect(Number.isFinite(out.targetPosition)).toBe(true);
      expect(requestedCoins.has('xyz:NVDA')).toBe(true);
      expect(requestedCoins.has('xyz:SP500')).toBe(true);
      expect(requestedCoins.has('NVDA')).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
      console.log = origLog;
    }
  });
});
