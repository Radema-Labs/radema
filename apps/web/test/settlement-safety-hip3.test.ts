import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSETS,
  BAR_MS,
  computeCommitmentHash,
  GENESIS_GENOMES,
  HOUR_MS,
  WARMUP_BARS,
  WARMUP_HOURS,
  type AlignedAssetSeries,
  type AlignedMarketBundle,
  type AssetSymbol,
  type Candle5m,
} from '@radema/engine';
import { JsonFileRepository, resetRepositoryCache } from '@/lib/repo';
import {
  collectCommittedSettlementAssets,
  evaluateSettlementCoverage,
  resetPreviewMarketCacheForTesting,
  runEngineTick,
} from '@/lib/runtime/tick-service';

function makeDummySeries(
  asset: AssetSymbol,
  opts: { matchedEvalBars?: number; hasFinalEvalBar?: boolean } = {},
): AlignedAssetSeries {
  const total = WARMUP_BARS + 30;
  const start = Date.UTC(2026, 5, 1, 0, 0, 0);
  const candles: Candle5m[] = Array.from({ length: total }, (_, i) => {
    const t = start + i * BAR_MS;
    return { t, T: t + BAR_MS - 1, o: 100, h: 101, l: 99, c: 100, v: 1000 };
  });
  return {
    asset,
    candles,
    fundingByBar: new Array(total).fill(0),
    hourlyFunding: [],
    fundingRates: new Float64Array(400),
    fundingPremiums: new Float64Array(400),
    fundingGridStartMs: start - 300 * HOUR_MS,
    evalStartIndex: WARMUP_BARS,
    evalBars: 30,
    matchedEvalBars: opts.matchedEvalBars ?? 30,
    hasFinalEvalBar: opts.hasFinalEvalBar ?? true,
  };
}

function makeBundle(overrides: {
  missingAssets?: AssetSymbol[];
  degradedAssets?: AssetSymbol[];
  coverageByAsset?: Partial<Record<AssetSymbol, { matchedEvalBars?: number; hasFinalEvalBar?: boolean }>>;
} = {}): AlignedMarketBundle {
  const missingSet = new Set(overrides.missingAssets ?? []);
  const series = {} as Record<AssetSymbol, AlignedAssetSeries>;
  for (const asset of ASSETS) {
    if (missingSet.has(asset)) continue;
    series[asset] = makeDummySeries(asset, overrides.coverageByAsset?.[asset]);
  }
  return {
    fetchedAtMs: Date.now(),
    cutoffMs: Date.UTC(2026, 5, 1, 6, 0, 0),
    evalStartMs: Date.UTC(2026, 5, 1, 5, 30, 0),
    evalEndMs: Date.UTC(2026, 5, 1, 6, 0, 0),
    series,
    ...(overrides.degradedAssets ? { degradedAssets: overrides.degradedAssets } : {}),
  };
}

function createSelectiveHyperliquidFetch(options: {
  failCoins?: readonly string[];
  thinCoins?: Partial<Record<string, number>>; // number of trailing eval bars to return
} = {}): typeof fetch {
  const failSet = new Set(options.failCoins ?? []);
  return vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as {
      type: string;
      coin?: string;
      startTime?: number;
      endTime?: number;
      req?: { coin: string; interval: string; startTime: number; endTime: number };
    };

    if (parsed.type === 'candleSnapshot' && parsed.req) {
      const coin = parsed.req.coin;
      if (failSet.has(coin)) {
        return new Response('HIP-3 transient outage', { status: 503 });
      }
      const start = Math.floor(parsed.req.startTime / BAR_MS) * BAR_MS;
      const end = Math.floor(parsed.req.endTime / BAR_MS) * BAR_MS;
      const totalBars = Math.max(0, Math.floor((end - start) / BAR_MS));
      const evalStartBar = Math.max(0, totalBars - 30);
      const thinLimit = options.thinCoins?.[coin];

      const bars: Array<Record<string, number | string>> = [];
      let price = 100;
      for (let i = 0; i < totalBars; i += 1) {
        if (thinLimit !== undefined && i >= evalStartBar + thinLimit) {
          continue;
        }
        const t = start + i * BAR_MS;
        const drift = Math.sin(i * 0.2 + coin.charCodeAt(0)) * 0.004 + 0.0002;
        const open = price;
        const close = Math.max(1, open * (1 + drift));
        bars.push({
          t,
          T: t + BAR_MS - 1,
          s: coin,
          i: '1m',
          o: open.toFixed(6),
          h: (Math.max(open, close) * 1.002).toFixed(6),
          l: (Math.min(open, close) * 0.998).toFixed(6),
          c: close.toFixed(6),
          v: '1200.00',
        });
        price = close;
      }
      return new Response(JSON.stringify(bars), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (parsed.type === 'fundingHistory') {
      const coin = parsed.coin ?? 'HYPE';
      if (failSet.has(coin)) {
        return new Response('HIP-3 transient outage', { status: 503 });
      }
      const start = Math.floor((parsed.startTime ?? Date.now() - WARMUP_HOURS * HOUR_MS) / HOUR_MS) * HOUR_MS;
      const end = Math.floor((parsed.endTime ?? Date.now()) / HOUR_MS) * HOUR_MS;
      const points: Array<Record<string, number | string>> = [];
      for (let t = start; t <= end; t += HOUR_MS) {
        points.push({ coin, fundingRate: '0.0001', premium: '0.00005', time: t + 10 });
      }
      return new Response(JSON.stringify(points), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
}

describe('HIP-3 Settlement Safety & Degraded Isolation', () => {
  let tmpDir: string;
  let repo: JsonFileRepository;
  const origVault = process.env.NEXT_PUBLIC_VAULT_ADDRESS;

  beforeEach(async () => {
    delete process.env.NEXT_PUBLIC_VAULT_ADDRESS;
    resetRepositoryCache();
    resetPreviewMarketCacheForTesting();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'radema-hip3-safety-'));
    repo = new JsonFileRepository(path.join(tmpDir, 'state.json'));
  });

  afterEach(async () => {
    if (origVault === undefined) delete process.env.NEXT_PUBLIC_VAULT_ADDRESS;
    else process.env.NEXT_PUBLIC_VAULT_ADDRESS = origVault;
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('allows epoch settlement when an uncommitted Wall Street asset is degraded or <90% covered', () => {
    const bundle = makeBundle({
      missingAssets: ['OIL'],
      degradedAssets: ['OIL'],
      coverageByAsset: {
        NVDA: { matchedEvalBars: 10, hasFinalEvalBar: false },
      },
    });

    const result = evaluateSettlementCoverage({
      bundle,
      settleBars: 30,
      committedAssets: new Set<AssetSymbol>(['HYPE']),
    });

    expect(result.blockingAssets).toEqual([]);
    expect(result.warningAssets).toContain('OIL(missing)');
    expect(result.warningAssets.some((w) => w.startsWith('NVDA('))).toBe(true);
    expect(result.degradedAssets).toEqual(['OIL']);
  });

  it('BLOCKS epoch settlement when a core crypto asset has <90% coverage or missing final bar', () => {
    const bundle = makeBundle({
      coverageByAsset: {
        BTC: { matchedEvalBars: 25, hasFinalEvalBar: true },
        SOL: { matchedEvalBars: 30, hasFinalEvalBar: false },
      },
    });

    const result = evaluateSettlementCoverage({
      bundle,
      settleBars: 30,
      committedAssets: new Set<AssetSymbol>(),
    });

    expect(result.blockingAssets.some((b) => b.startsWith('BTC('))).toBe(true);
    expect(result.blockingAssets.some((b) => b.startsWith('SOL('))).toBe(true);
  });

  it('BLOCKS epoch settlement when a COMMITTED Wall Street asset is degraded or <90% covered', () => {
    const bundle = makeBundle({
      missingAssets: ['OIL'],
      degradedAssets: ['OIL'],
      coverageByAsset: {
        NVDA: { matchedEvalBars: 12, hasFinalEvalBar: false },
      },
    });

    const committedOil = evaluateSettlementCoverage({
      bundle,
      settleBars: 30,
      committedAssets: new Set<AssetSymbol>(['OIL']),
    });
    expect(committedOil.blockingAssets).toEqual(['OIL(missing)']);
    expect(committedOil.warningAssets.some((w) => w.startsWith('NVDA('))).toBe(true);

    const committedNvda = evaluateSettlementCoverage({
      bundle,
      settleBars: 30,
      committedAssets: new Set<AssetSymbol>(['NVDA']),
    });
    expect(committedNvda.blockingAssets.some((b) => b.startsWith('NVDA('))).toBe(true);
    expect(committedNvda.warningAssets).toEqual(['OIL(missing)']);
  });

  it('end-to-end: settles epoch cleanly during uncommitted xyz:BRENTOIL outage, syncs GEN-007..010, and keeps live tick LIVE', async () => {
    const t0 = Date.UTC(2026, 5, 1, 1, 0, 0);
    const healthyFetch = createSelectiveHyperliquidFetch();
    const boot = await runEngineTick({ repo, nowMs: t0, fetcher: healthyFetch });
    const epochToSettle = boot.state.currentEpochId;

    // Simulate legacy production DB state that only had GEN-001..006 before upgrade
    const legacyState = await repo.getArenaState();
    expect(legacyState).not.toBeNull();
    await repo.saveArenaState({
      ...legacyState!,
      genomes: legacyState!.genomes.filter((g) => !['GEN-007', 'GEN-008', 'GEN-009', 'GEN-010'].includes(g.id)),
      lineageNodes: legacyState!.lineageNodes.filter(
        (n) => !['GEN-007', 'GEN-008', 'GEN-009', 'GEN-010'].includes(n.id),
      ),
    });

    // Now settle with xyz:BRENTOIL returning 503 AND xyz:NVDA having thin off-hours bars (10/30)
    const degradedFetch = createSelectiveHyperliquidFetch({
      failCoins: ['xyz:BRENTOIL'],
      thinCoins: { 'xyz:NVDA': 10 },
    });

    const settled = await runEngineTick({
      repo,
      nowMs: boot.state.epochEndMs + 60_000,
      fetcher: degradedFetch,
    });

    expect(settled.settledEpochId).toBe(epochToSettle);
    expect(settled.state.marketStatus).toBe('LIVE');
    expect(settled.state.marketSnapshots).toHaveLength(ASSETS.length);

    // All 10 Genesis genomes synced cleanly into persisted genomes & lineageNodes
    const genomeIds = new Set(settled.state.genomes.map((g) => g.id));
    const lineageIds = new Set(settled.state.lineageNodes.map((n) => n.id));
    for (const g of GENESIS_GENOMES) {
      expect(genomeIds.has(g.id)).toBe(true);
      expect(lineageIds.has(g.id)).toBe(true);
    }

    const proof = await repo.getEpochProof(epochToSettle);
    expect(proof).not.toBeNull();
    expect(proof!.epochId).toBe(epochToSettle);
  });

  it('end-to-end: aborts settlement when a user has a committed strategy on a degraded Wall Street market', async () => {
    const t0 = Date.UTC(2026, 5, 1, 1, 0, 0);
    const healthyFetch = createSelectiveHyperliquidFetch();
    const boot = await runEngineTick({ repo, nowMs: t0, fetcher: healthyFetch });
    const epochToSettle = boot.state.currentEpochId;

    const dsl = 'ntz(tanh(-0.6 * zscore(12)), 0.14)';
    const salt = `0x${'ab'.repeat(32)}` as const;
    await repo.addUserStrategy({
      id: `USR-E${epochToSettle}-NVDA`,
      epochId: epochToSettle,
      wallet: '0x1111111111111111111111111111111111111111',
      dsl,
      asset: 'NVDA',
      stopLossBps: 200,
      cooldownBars: 4,
      salt,
      commitmentHash: computeCommitmentHash({
        canonicalDSL: dsl,
        asset: 'NVDA',
        stopLossBps: 200,
        cooldownBars: 4,
        salt,
      }),
      committedAtMs: t0 + 1_000,
    });

    const nvdaOutageFetch = createSelectiveHyperliquidFetch({
      failCoins: ['xyz:NVDA'],
    });

    const res = await runEngineTick({
      repo,
      nowMs: boot.state.epochEndMs + 60_000,
      fetcher: nvdaOutageFetch,
    });

    expect(res.settledEpochId).toBeNull();
    expect(res.state.marketStatus).toBe('STALE');
    expect(res.state.marketError).toContain('NVDA(missing)');
    expect(await repo.getEpochProof(epochToSettle)).toBeNull();
  });

  it('includes cross-asset beta_spread / lead_ret refAssets of committed strategies in the strict coverage gate', async () => {
    const committedAssets = collectCommittedSettlementAssets([
      {
        asset: 'NVDA',
        dsl: 'ntz(tanh(-22 * beta_spread(SP500, 24) + 0.4 * lead_ret(OIL, 6)), 0.14)',
      },
    ]);
    expect(committedAssets.has('NVDA')).toBe(true);
    expect(committedAssets.has('SP500')).toBe(true);
    expect(committedAssets.has('OIL')).toBe(true);

    const bundle = makeBundle({
      coverageByAsset: {
        SP500: { matchedEvalBars: 12, hasFinalEvalBar: false },
      },
    });
    const coverage = evaluateSettlementCoverage({
      bundle,
      settleBars: 30,
      committedAssets,
    });
    expect(coverage.blockingAssets.some((b) => b.startsWith('SP500('))).toBe(true);

    // End-to-end: committed NVDA strategy referencing beta_spread(SP500, 24) aborts when xyz:SP500 is degraded
    const t0 = Date.UTC(2026, 5, 1, 1, 0, 0);
    const healthyFetch = createSelectiveHyperliquidFetch();
    const boot = await runEngineTick({ repo, nowMs: t0, fetcher: healthyFetch });
    const epochToSettle = boot.state.currentEpochId;

    const dsl = 'ntz(tanh(-22 * beta_spread(SP500, 24)), 0.14)';
    const salt = `0x${'cd'.repeat(32)}` as const;
    await repo.addUserStrategy({
      id: `USR-E${epochToSettle}-NVDA-REF`,
      epochId: epochToSettle,
      wallet: '0x2222222222222222222222222222222222222222',
      dsl,
      asset: 'NVDA',
      stopLossBps: 200,
      cooldownBars: 4,
      salt,
      commitmentHash: computeCommitmentHash({
        canonicalDSL: dsl,
        asset: 'NVDA',
        stopLossBps: 200,
        cooldownBars: 4,
        salt,
      }),
      committedAtMs: t0 + 1_000,
    });

    const sp500OutageFetch = createSelectiveHyperliquidFetch({
      failCoins: ['xyz:SP500'],
    });
    const res = await runEngineTick({
      repo,
      nowMs: boot.state.epochEndMs + 60_000,
      fetcher: sp500OutageFetch,
    });

    expect(res.settledEpochId).toBeNull();
    expect(res.state.marketStatus).toBe('STALE');
    expect(res.state.marketError).toContain('SP500(missing)');
    expect(await repo.getEpochProof(epochToSettle)).toBeNull();
  });
});
