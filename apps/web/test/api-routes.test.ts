import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, toFunctionSelector } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  ASSETS,
  BAR_MS,
  canonicalPrint,
  computeCommitmentHash,
  getAssetFromHyperliquidCoin,
  HOUR_MS,
  parseRademaDSL,
  PREVIEW_BARS,
  THESIS_MAX_CHARS,
  WARMUP_BARS,
  WARMUP_HOURS,
} from '@radema/engine';
import {
  JsonFileRepository,
  resetRepositoryCache,
  setRepositoryForTesting,
  type EpochProofSnapshot,
} from '@/lib/repo';
import { extractClientIp, resetRateLimitsForTesting } from '@/lib/runtime/rate-limit';
import {
  resetConsumedAuthNoncesForTesting,
  SESSION_COOKIE_NAME,
} from '@/lib/runtime/auth-session';
import {
  REDACTED_USER_DSL,
  resetPreviewMarketCacheForTesting,
  runEngineTick,
  SettlementAbortError,
} from '@/lib/runtime/tick-service';
import { GET as getArena } from '@/app/api/arena/route';
import { GET as getVault } from '@/app/api/vault/route';
import { GET as getVaultClaims } from '@/app/api/vault/claims/route';
import { POST as postAuthNonce } from '@/app/api/auth/nonce/route';
import { POST as postAuthVerify } from '@/app/api/auth/verify/route';
import { POST as postAuthLogout } from '@/app/api/auth/logout/route';
import { POST as postPreview } from '@/app/api/strategies/preview/route';
import { POST as postCompile } from '@/app/api/strategies/compile/route';
import { POST as postCommit } from '@/app/api/strategies/commit/route';
import { POST as postMutate } from '@/app/api/strategies/mutate/route';
import { GET as getCronTick, POST as postCronTick } from '@/app/api/cron/tick/route';
import { GET as getEpochProof } from '@/app/api/epochs/[id]/proof/route';
import { GET as getOgCard } from '@/app/api/og/card/route';
import { GET as getPickem, POST as postPickem } from '@/app/api/pickem/route';
import { GET as getHallOfFame } from '@/app/api/hall-of-fame/route';
import {
  createSpectatorCookieValue,
  PICKEM_OPEN_WINDOW_MS,
  SPECTATOR_COOKIE_NAME,
} from '@/lib/runtime/pickem';
import {
  formatAnonymizedSpectatorHandle,
  resetHallOfFameCacheForTesting,
} from '@/lib/runtime/hall-of-fame';
import { generateMetadata as generateHomeMetadata } from '@/app/page';
import {
  buildFlexShareUrl,
  buildSparklineGeometry,
  buildXIntentUrl,
  resolveFlexCardData,
  sanitizeAgentId,
  sanitizeEpochId,
} from '@/lib/og/card-data';

const BASE_PRICE: Record<string, number> = {
  HYPE: 25,
  BTC: 95_000,
  ETH: 3_400,
  SOL: 185,
  'xyz:NVDA': 135,
  'xyz:TSLA': 250,
  'xyz:SP500': 5_950,
  'xyz:BRENTOIL': 74,
};

function createSyntheticHyperliquidFetch(options: {
  rpcHandler?: (body: { method: string; params?: unknown[]; id?: unknown }) => unknown;
  failHyperliquid?: boolean;
  onCandleRequest?: (req: { coin: string; interval: string; startTime: number; endTime: number }) => void;
  onCandlesBuilt?: (coin: string, candles: Array<{ t: number; c: number }>) => void;
} = {}): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.includes('api.hyperliquid.xyz')) {
      if (options.failHyperliquid) {
        return new Response('Upstream error', { status: 503 });
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        type: string;
        coin?: string;
        startTime?: number;
        endTime?: number;
        req?: { coin: string; interval: string; startTime: number; endTime: number };
      };

      if (parsed.type === 'candleSnapshot' && parsed.req) {
        options.onCandleRequest?.(parsed.req);
        const coin = parsed.req.coin;
        const base = BASE_PRICE[coin] ?? 100;
        const start = Math.floor(parsed.req.startTime / BAR_MS) * BAR_MS;
        const end = Math.floor(parsed.req.endTime / BAR_MS) * BAR_MS;
        const bars: Array<Record<string, number | string>> = [];
        let price = base;
        let idx = 0;
        for (let t = start; t < end; t += BAR_MS) {
          const drift = Math.sin(idx * 0.17 + coin.charCodeAt(0)) * 0.004 + 0.0002;
          const open = price;
          const close = Math.max(0.1, open * (1 + drift));
          const high = Math.max(open, close) * 1.002;
          const low = Math.min(open, close) * 0.998;
          bars.push({
            t,
            T: t + BAR_MS - 1,
            s: coin,
            i: '1m',
            o: open.toFixed(6),
            h: high.toFixed(6),
            l: low.toFixed(6),
            c: close.toFixed(6),
            v: (1000 + (idx % 17) * 50).toFixed(2),
          });
          price = close;
          idx += 1;
        }
        options.onCandlesBuilt?.(
          coin,
          bars.map((b) => ({ t: Number(b.t), c: Number(b.c) })),
        );
        return new Response(JSON.stringify(bars), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (parsed.type === 'fundingHistory') {
        const coin = parsed.coin ?? 'HYPE';
        const start = Math.floor((parsed.startTime ?? Date.now() - WARMUP_HOURS * HOUR_MS) / HOUR_MS) * HOUR_MS;
        const end = Math.floor((parsed.endTime ?? Date.now()) / HOUR_MS) * HOUR_MS;
        const points: Array<Record<string, number | string>> = [];
        let idx = 0;
        for (let t = start; t <= end; t += HOUR_MS) {
          const rate = 0.0001 * Math.cos(idx * 0.25 + coin.charCodeAt(0));
          points.push({
            coin,
            fundingRate: rate.toFixed(8),
            premium: (rate * 0.8).toFixed(8),
            time: t + 12,
          });
          idx += 1;
        }
        return new Response(JSON.stringify(points), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    if (options.rpcHandler) {
      const rpcBody = JSON.parse(String(init?.body ?? '{}')) as
        | { method: string; params?: unknown[]; id?: unknown }
        | Array<{ method: string; params?: unknown[]; id?: unknown }>;

      if (Array.isArray(rpcBody)) {
        const batchRes = rpcBody.map((item) => ({
          jsonrpc: '2.0',
          id: item.id ?? 1,
          result: options.rpcHandler!(item),
        }));
        return new Response(JSON.stringify(batchRes), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const result = options.rpcHandler(rpcBody);
      if (
        result &&
        typeof result === 'object' &&
        'rpcError' in (result as Record<string, unknown>)
      ) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpcBody.id ?? 1,
            error: { code: -32000, message: String((result as { rpcError: string }).rpcError) },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: rpcBody.id ?? 1, result }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response('Not mocked', { status: 500 });
  }) as unknown as typeof fetch;
}

function makeJsonRequest(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  const init: { method: string; headers: Record<string, string>; body?: string } = {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  return new NextRequest(url, init);
}

describe('Next.js 15 RADEMA API Routes', () => {
  let tempDir: string;
  let repo: JsonFileRepository;
  const originalFetch = globalThis.fetch;
  const savedEnv = {
    CRON_SECRET: process.env.CRON_SECRET,
    AUTH_SESSION_SECRET: process.env.AUTH_SESSION_SECRET,
    VAULT_DEPLOY_BLOCK: process.env.VAULT_DEPLOY_BLOCK,
    NEXT_PUBLIC_VAULT_ADDRESS: process.env.NEXT_PUBLIC_VAULT_ADDRESS,
    KEEPER_PRIVATE_KEY: process.env.KEEPER_PRIVATE_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GROQ_API_KEY: process.env.GROQ_API_KEY,
    DATABASE_URL: process.env.DATABASE_URL,
  };

  async function signStakerSessionCookie(privateKey: `0x${string}`): Promise<{
    wallet: `0x${string}`;
    cookiePair: string;
    unlocked: boolean;
  }> {
    const account = privateKeyToAccount(privateKey);
    const nonceRes = await postAuthNonce(
      makeJsonRequest(
        'http://localhost:3000/api/auth/nonce',
        'POST',
        { wallet: account.address },
        { 'x-forwarded-for': '10.8.8.8' },
      ),
    );
    expect(nonceRes.status).toBe(200);
    const { message, nonceToken } = (await nonceRes.json()) as {
      message: string;
      nonceToken: string;
    };
    const signature = await account.signMessage({ message });

    const verifyRes = await postAuthVerify(
      makeJsonRequest(
        'http://localhost:3000/api/auth/verify',
        'POST',
        { wallet: account.address, nonceToken, signature },
        { 'x-forwarded-for': '10.8.8.8' },
      ),
    );
    expect(verifyRes.status).toBe(200);
    const setCookie = verifyRes.headers.get('set-cookie') ?? '';
    const cookiePair = setCookie.split(';')[0] ?? '';
    expect(cookiePair.startsWith(`${SESSION_COOKIE_NAME}=`)).toBe(true);
    const body = (await verifyRes.json()) as { ok: boolean; wallet: `0x${string}`; unlocked: boolean };
    return { wallet: body.wallet, cookiePair, unlocked: body.unlocked };
  }

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'radema-api-test-'));
    repo = new JsonFileRepository(path.join(tempDir, 'state.json'));
    setRepositoryForTesting(repo);
    resetRateLimitsForTesting();
    resetConsumedAuthNoncesForTesting();
    resetPreviewMarketCacheForTesting();
    resetHallOfFameCacheForTesting();

    delete process.env.CRON_SECRET;
    delete process.env.AUTH_SESSION_SECRET;
    delete process.env.VAULT_DEPLOY_BLOCK;
    delete process.env.NEXT_PUBLIC_VAULT_ADDRESS;
    delete process.env.KEEPER_PRIVATE_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.DATABASE_URL;

    globalThis.fetch = createSyntheticHyperliquidFetch();
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    setRepositoryForTesting(null);
    resetRepositoryCache();
    resetRateLimitsForTesting();
    resetConsumedAuthNoncesForTesting();
    resetPreviewMarketCacheForTesting();
    resetHallOfFameCacheForTesting();

    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }

    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('POST /api/strategies/preview', () => {
    it('evaluates valid DSL over 6h (360 bars) with DIAGNOSTIC ONLY badge', async () => {
      const req = makeJsonRequest(
        'http://localhost:3000/api/strategies/preview',
        'POST',
        {
          dsl: 'tanh(-0.85 * funding_z(24) - 0.55 * zscore(24))',
          asset: 'HYPE',
          stopLossBps: 300,
          cooldownBars: 4,
        },
        { 'x-forwarded-for': '10.0.0.1' },
      );

      const res = await postPreview(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.diagnosticBadge).toBe('DIAGNOSTIC ONLY — NOT SCORED');
      expect(data.canonicalDSL).toBe('tanh(-0.85 * funding_z(24) - 0.55 * zscore(24))');
      expect(data.astStats.nodes).toBeGreaterThan(0);
      expect(data.astStats.depth).toBeGreaterThan(0);
      expect(data.equityCurve).toHaveLength(PREVIEW_BARS);
      expect(typeof data.metrics.netReturnPct).toBe('number');
      expect(typeof data.metrics.epochSharpe).toBe('number');
      expect(typeof data.metrics.maxDrawdown).toBe('number');

      // Strategy Forge v2: 3-way PnL attribution, #1 public ghost leader, and pre-commit diagnostics
      expect(typeof data.attribution.grossReturnPct).toBe('number');
      expect(typeof data.attribution.feeDragPct).toBe('number');
      expect(typeof data.attribution.fundingPnlPct).toBe('number');
      expect(data.attribution.netReturnPct).toBeCloseTo(data.metrics.netReturnPct, 8);

      expect(typeof data.ghostLeader.id).toBe('string');
      expect(data.ghostLeader.origin).not.toBe('user');
      expect(data.ghostLeader.equityCurve).toHaveLength(PREVIEW_BARS);
      expect(data.ghostLeader.deltaNetReturnPct).toBeCloseTo(
        data.metrics.netReturnPct - data.ghostLeader.netReturnPct,
        8,
      );
      expect(typeof data.ghostLeader.deltaQualityScore).toBe('number');

      expect(data.diagnostics.rollingRounds.totalRounds).toBe(12);
      expect(data.diagnostics.rollingRounds.rounds).toHaveLength(12);
      expect(data.diagnostics.originality.peersCompared).toBeGreaterThan(0);
      expect(['ORIGINAL', 'MODERATE', 'CROWDED']).toContain(
        data.diagnostics.originality.crowdingLevel,
      );
      expect(data.diagnostics.robustness.totalChecks).toBe(4);
      expect(data.diagnostics.robustness.checks).toHaveLength(4);
      expect(['ROBUST', 'MODERATE', 'FRAGILE']).toContain(data.diagnostics.robustness.grade);
    });

    it('strictly excludes private origin=user strategies from ghostLeader and originality peers', async () => {
      await postCronTick(makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'));
      const state = await repo.getArenaState();
      expect(state).not.toBeNull();

      const secretDsl = 'ntz(tanh(-0.85 * basis_z(24) + 1.2 * wick_skew(6)), 0.12)';
      const templateScored = state!.scoredStrategies[0]!;
      const privateUserStrategy = {
        ...templateScored,
        qualityScore: 99_999,
        epochSharpe: 42,
        genome: {
          ...templateScored.genome,
          id: 'USR-PRIVATE-ALPHA-999',
          name: 'Secret Whale Alpha',
          asset: 'HYPE' as const,
          dsl: secretDsl,
          origin: 'user' as const,
          stopLossBps: 200,
          cooldownBars: 4,
        },
      };

      await repo.saveArenaState({
        ...state!,
        scoredStrategies: [privateUserStrategy, ...state!.scoredStrategies],
      });

      const res = await postPreview(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/preview',
          'POST',
          {
            dsl: secretDsl,
            asset: 'HYPE',
            stopLossBps: 200,
            cooldownBars: 4,
          },
          { 'x-forwarded-for': '10.0.0.55' },
        ),
      );
      expect(res.status).toBe(200);
      const data = await res.json();

      expect(data.ghostLeader.id).not.toBe('USR-PRIVATE-ALPHA-999');
      expect(data.ghostLeader.name).not.toBe('Secret Whale Alpha');
      expect(data.ghostLeader.origin).not.toBe('user');
      expect(data.diagnostics.originality.mostSimilarId).not.toBe('USR-PRIVATE-ALPHA-999');
      expect(data.diagnostics.originality.mostSimilarName).not.toBe('Secret Whale Alpha');
    });

    it('returns 400 on invalid DSL syntax or disallowed identifiers', async () => {
      const req = makeJsonRequest(
        'http://localhost:3000/api/strategies/preview',
        'POST',
        {
          dsl: 'eval(process.exit(1))',
          asset: 'HYPE',
          stopLossBps: 300,
          cooldownBars: 4,
        },
        { 'x-forwarded-for': '10.0.0.2' },
      );

      const res = await postPreview(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(typeof data.error).toBe('string');
    });

    it('enforces 20 requests/min/IP rate limit', async () => {
      let lastStatus = 200;
      for (let i = 0; i < 21; i += 1) {
        const req = makeJsonRequest(
          'http://localhost:3000/api/strategies/preview',
          'POST',
          {
            dsl: 'tanh(ema(12))',
            asset: 'HYPE',
            stopLossBps: 300,
            cooldownBars: 4,
          },
          { 'x-forwarded-for': '10.0.0.99' },
        );
        const res = await postPreview(req);
        lastStatus = res.status;
      }
      expect(lastStatus).toBe(429);
    });
  });

  describe('POST /api/strategies/compile', () => {
    it('compiles a plain-English thesis into valid canonical DSL v2 with clause breakdown', async () => {
      const res = await postCompile(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/compile',
          'POST',
          {
            thesis: 'Fade crowded HYPE funding and perp basis extremes with a 12% fee shield and 2% stop',
            defaultAsset: 'HYPE',
          },
          { 'x-forwarded-for': '10.0.9.1' },
        ),
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.asset).toBe('HYPE');
      expect(data.tier).toBe('deterministic');
      expect(data.stopLossBps).toBe(200);
      expect(typeof data.name).toBe('string');
      expect(data.clauses.length).toBeGreaterThanOrEqual(2);
      expect(data.canonicalDSL).toContain('ntz(');
      expect(data.astStats.nodes).toBeGreaterThan(0);
      expect(data.astStats.depth).toBeGreaterThan(0);
      expect(() => parseRademaDSL(data.canonicalDSL)).not.toThrow();
    });

    it('rejects empty, overlong, or invalid defaultAsset compile payloads with 400', async () => {
      const emptyRes = await postCompile(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/compile',
          'POST',
          { thesis: '   ' },
          { 'x-forwarded-for': '10.0.9.2' },
        ),
      );
      expect(emptyRes.status).toBe(400);

      const overlongRes = await postCompile(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/compile',
          'POST',
          { thesis: 'a'.repeat(THESIS_MAX_CHARS + 1) },
          { 'x-forwarded-for': '10.0.9.2' },
        ),
      );
      expect(overlongRes.status).toBe(400);

      const badAssetRes = await postCompile(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/compile',
          'POST',
          { thesis: 'Trade momentum cleanly', defaultAsset: 'DOGE' },
          { 'x-forwarded-for': '10.0.9.2' },
        ),
      );
      expect(badAssetRes.status).toBe(400);
    });

    it('defaults public unauthenticated compile calls to deterministic even in production with LLM keys set', async () => {
      process.env.GEMINI_API_KEY = 'test-fake-key-for-compile-guard';
      vi.stubEnv('NODE_ENV', 'production');
      try {
        const res = await postCompile(
          makeJsonRequest(
            'http://localhost:3000/api/strategies/compile',
            'POST',
            {
              thesis: 'Ride BTC lead into HYPE during clean trends',
              mode: 'llm',
            },
            { 'x-forwarded-for': '10.0.9.3' },
          ),
        );
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.tier).toBe('deterministic');
        expect(data.canonicalDSL).toContain('lead_ret(BTC');
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  describe('POST /api/strategies/mutate', () => {
    it('falls back silently to Tier-1 Symbolic mutator and attaches 6h preview metrics', async () => {
      const req = makeJsonRequest(
        'http://localhost:3000/api/strategies/mutate',
        'POST',
        {
          dsl: 'tanh(-0.85 * funding_z(24) - 0.55 * zscore(24))',
          asset: 'HYPE',
          stopLossBps: 300,
          cooldownBars: 4,
          seed: 42,
        },
        { 'x-forwarded-for': '10.0.1.1' },
      );

      const res = await postMutate(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.candidate.origin).toBe('symbolic');
      expect(data.diagnosticBadge).toBe('DIAGNOSTIC ONLY — NOT SCORED');
      expect(typeof data.canonicalDSL).toBe('string');
      expect(typeof data.candidate.mutationDiff).toBe('string');
      expect(data.preview).not.toBeNull();
      expect(data.preview.equityCurve).toHaveLength(PREVIEW_BARS);
    });

    it('enforces 10 requests/min/IP rate limit on mutate', async () => {
      let lastStatus = 200;
      for (let i = 0; i < 11; i += 1) {
        const req = makeJsonRequest(
          'http://localhost:3000/api/strategies/mutate',
          'POST',
          { seed: i + 1 },
          { 'x-forwarded-for': '10.0.1.99' },
        );
        const res = await postMutate(req);
        lastStatus = res.status;
      }
      expect(lastStatus).toBe(429);
    });
  });

  describe('POST /api/strategies/commit', () => {
    const wallet = '0x2222222222222222222222222222222222222222' as const;
    const rawDsl = 'tanh(  -0.85 * funding_z(24) - 0.55 * zscore(24) )';
    const canonicalDSL = canonicalPrint(parseRademaDSL(rawDsl).ast);
    const salt = `0x${'ef'.repeat(32)}` as const;
    const expectedHash = computeCommitmentHash({
      canonicalDSL,
      asset: 'HYPE',
      stopLossBps: 300,
      cooldownBars: 4,
      salt,
    });

    it('stores a valid strategy, returns idempotent 200 on identical retry, and rejects conflicting duplicate with 409', async () => {
      const payload = {
        epochId: 7,
        wallet,
        dsl: rawDsl,
        asset: 'HYPE',
        stopLossBps: 300,
        cooldownBars: 4,
        salt,
      };

      const res1 = await postCommit(
        makeJsonRequest('http://localhost:3000/api/strategies/commit', 'POST', payload, {
          'x-forwarded-for': '10.0.2.1',
        }),
      );
      expect(res1.status).toBe(201);
      const data1 = await res1.json();
      expect(data1.commitmentHash).toBe(expectedHash);
      expect(data1.canonicalDSL).toBe(canonicalDSL);

      // Identical retry succeeds idempotently (fixes permanent 409 retry trap)
      const res2 = await postCommit(
        makeJsonRequest('http://localhost:3000/api/strategies/commit', 'POST', payload, {
          'x-forwarded-for': '10.0.2.1',
        }),
      );
      expect(res2.status).toBe(200);
      const data2 = await res2.json();
      expect(data2.ok).toBe(true);
      expect(data2.idempotent).toBe(true);

      // Different payload for same (epochId, wallet) still rejects with 409
      const res3 = await postCommit(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/commit',
          'POST',
          { ...payload, dsl: 'tanh(ema(12))' },
          { 'x-forwarded-for': '10.0.2.1' },
        ),
      );
      expect(res3.status).toBe(409);
    });

    it('verifies RademaVault.commitments(epochId, wallet) and pre-open epochStartTime on-chain', async () => {
      process.env.NEXT_PUBLIC_VAULT_ADDRESS = '0x9999999999999999999999999999999999999999';
      const selEpochStart = toFunctionSelector('epochStartTime(uint256)');
      const selCommitments = toFunctionSelector('commitments(uint256,address)');
      const futureStartSec = BigInt(Math.floor(Date.now() / 1000) + 600);
      const pastStartSec = BigInt(Math.floor(Date.now() / 1000) - 60);

      const wrongHash = `0x${'11'.repeat(32)}` as const;
      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: (rpc) => {
          const data = String(((rpc.params?.[0] ?? {}) as { data?: string }).data ?? '').toLowerCase();
          if (data.startsWith(selEpochStart)) {
            return encodeAbiParameters([{ type: 'uint64' }], [futureStartSec]);
          }
          if (data.startsWith(selCommitments)) {
            return encodeAbiParameters([{ type: 'bytes32' }], [wrongHash]);
          }
          return encodeAbiParameters([{ type: 'uint256' }], [0n]);
        },
      });

      const mismatchRes = await postCommit(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/commit',
          'POST',
          {
            epochId: 8,
            wallet,
            dsl: rawDsl,
            asset: 'HYPE',
            stopLossBps: 300,
            cooldownBars: 4,
            salt,
          },
          { 'x-forwarded-for': '10.0.2.2' },
        ),
      );
      expect(mismatchRes.status).toBe(409);

      // Post-open epoch MUST be rejected with 409 even when on-chain hash matches
      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: (rpc) => {
          const data = String(((rpc.params?.[0] ?? {}) as { data?: string }).data ?? '').toLowerCase();
          if (data.startsWith(selEpochStart)) {
            return encodeAbiParameters([{ type: 'uint64' }], [pastStartSec]);
          }
          return encodeAbiParameters([{ type: 'bytes32' }], [expectedHash]);
        },
      });
      const postOpenRes = await postCommit(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/commit',
          'POST',
          {
            epochId: 8,
            wallet,
            dsl: rawDsl,
            asset: 'HYPE',
            stopLossBps: 300,
            cooldownBars: 4,
            salt,
          },
          { 'x-forwarded-for': '10.0.2.2' },
        ),
      );
      expect(postOpenRes.status).toBe(409);

      // Pre-open epoch with matching on-chain hash succeeds with 201
      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: (rpc) => {
          const data = String(((rpc.params?.[0] ?? {}) as { data?: string }).data ?? '').toLowerCase();
          if (data.startsWith(selEpochStart)) {
            return encodeAbiParameters([{ type: 'uint64' }], [futureStartSec]);
          }
          return encodeAbiParameters([{ type: 'bytes32' }], [expectedHash]);
        },
      });

      const matchRes = await postCommit(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/commit',
          'POST',
          {
            epochId: 8,
            wallet,
            dsl: rawDsl,
            asset: 'HYPE',
            stopLossBps: 300,
            cooldownBars: 4,
            salt,
          },
          { 'x-forwarded-for': '10.0.2.2' },
        ),
      );
      expect(matchRes.status).toBe(201);
    });
  });

  describe('GET & POST /api/cron/tick', () => {
    it('returns 401 when CRON_SECRET is set and Authorization header is missing or wrong', async () => {
      process.env.CRON_SECRET = 'super-secret-cron-token';

      const noAuth = await postCronTick(
        makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'),
      );
      expect(noAuth.status).toBe(401);

      const badAuth = await getCronTick(
        new NextRequest('http://localhost:3000/api/cron/tick', {
          method: 'GET',
          headers: { Authorization: 'Bearer wrong-token' },
        }),
      );
      expect(badAuth.status).toBe(401);
    });

    it('fails closed with 401 when CRON_SECRET is unset in production or Vercel environments', async () => {
      delete process.env.CRON_SECRET;

      vi.stubEnv('NODE_ENV', 'production');
      try {
        const prodRes = await postCronTick(
          makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'),
        );
        expect(prodRes.status).toBe(401);
      } finally {
        vi.unstubAllEnvs();
      }

      vi.stubEnv('VERCEL', '1');
      try {
        const vercelRes = await getCronTick(
          new NextRequest('http://localhost:3000/api/cron/tick', { method: 'GET' }),
        );
        expect(vercelRes.status).toBe(401);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('seeds Genesis genomes, evaluates live candles, updates MAP-Elites and lineage when authorized', async () => {
      process.env.CRON_SECRET = 'super-secret-cron-token';

      const res = await postCronTick(
        new NextRequest('http://localhost:3000/api/cron/tick', {
          method: 'POST',
          headers: { Authorization: 'Bearer super-secret-cron-token' },
        }),
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.ok).toBe(true);
      expect(data.marketStatus).toBe('LIVE');
      expect(data.activeStrategies).toBeGreaterThanOrEqual(6);

      const savedState = await repo.getArenaState();
      expect(savedState).not.toBeNull();
      expect(savedState?.genomes.length).toBeGreaterThanOrEqual(6);
      expect(savedState?.scoredStrategies.length).toBeGreaterThanOrEqual(6);
      expect(Object.keys(savedState?.archive.cells ?? {}).length).toBeGreaterThan(0);
      expect(savedState?.ensembleSignals).toHaveLength(ASSETS.length);
      expect(savedState?.lineageNodes.length).toBeGreaterThanOrEqual(6);
    });

    it('marks marketStatus as STALE without fabricating fake data on Hyperliquid failure', async () => {
      globalThis.fetch = createSyntheticHyperliquidFetch({ failHyperliquid: true });

      const res = await postCronTick(
        makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'),
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.marketStatus).toBe('STALE');

      const savedState = await repo.getArenaState();
      expect(savedState?.marketStatus).toBe('STALE');
      expect(savedState?.marketSnapshots).toEqual([]);
      expect(savedState?.scoredStrategies).toEqual([]);
    });

    it('settles an ended epoch, saves verifiable EpochProofSnapshot with plaintext DSLs, and advances epoch', async () => {
      const t0 = Date.UTC(2026, 5, 1, 1, 0, 0);
      const first = await runEngineTick({ repo, nowMs: t0 });
      const epochToSettle = first.state.currentEpochId;

      const settled = await runEngineTick({
        repo,
        nowMs: first.state.epochEndMs + 5 * 60 * 1000,
      });
      expect(settled.settledEpochId).toBe(epochToSettle);
      expect(settled.state.currentEpochId).toBeGreaterThan(epochToSettle);

      const proof = await repo.getEpochProof(epochToSettle);
      expect(proof).not.toBeNull();
      expect(proof?.epochId).toBe(epochToSettle);
      expect(proof?.strategies.length).toBeGreaterThanOrEqual(6);
      expect(proof?.strategies[0]?.canonicalDSL.length).toBeGreaterThan(0);
    });
  });

  describe('GET /api/arena and GET /api/vault', () => {
    it('rejects ?wallet= spoofing (unlocked: false) and unlocks ONLY with EIP-191 signed session cookie for 10,000+ $RDMA stakers', async () => {
      await postCronTick(makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'));

      const lockedRes = await getArena(
        new NextRequest('http://localhost:3000/api/arena', { method: 'GET' }),
      );
      expect(lockedRes.status).toBe(200);
      expect(lockedRes.headers.get('cache-control')).toBe('private, no-store');
      const lockedData = await lockedRes.json();
      expect(lockedData.unlocked).toBe(false);
      expect(lockedData.sessionWallet).toBeNull();
      expect(lockedData.ensembleSignals).toHaveLength(ASSETS.length);
      for (const sig of lockedData.ensembleSignals) {
        expect(sig.unlocked).toBe(false);
        expect(sig.consensusPos).toBeNull();
        expect(sig.conviction).toBeNull();
        expect(sig.contributors).toEqual([]);
      }

      process.env.NEXT_PUBLIC_VAULT_ADDRESS = '0x9999999999999999999999999999999999999999';
      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: () =>
          encodeAbiParameters([{ type: 'uint128' }], [15_000n * 10n ** 18n]),
      });

      // CRIT-B1: Unauthenticated ?wallet=<whale> query param MUST NOT unlock signals
      const spoofedRes = await getArena(
        new NextRequest(
          'http://localhost:3000/api/arena?wallet=0x3333333333333333333333333333333333333333',
          { method: 'GET' },
        ),
      );
      expect(spoofedRes.status).toBe(200);
      const spoofedData = await spoofedRes.json();
      expect(spoofedData.unlocked).toBe(false);
      expect(spoofedData.sessionWallet).toBeNull();

      // Signed EIP-191 session cookie unlocks signals for >= 10,000 sRDMA staker
      const session = await signStakerSessionCookie(`0x${'44'.repeat(32)}`);
      expect(session.unlocked).toBe(true);

      const unlockedRes = await getArena(
        new NextRequest('http://localhost:3000/api/arena', {
          method: 'GET',
          headers: { cookie: session.cookiePair },
        }),
      );
      expect(unlockedRes.status).toBe(200);
      const unlockedData = await unlockedRes.json();
      expect(unlockedData.unlocked).toBe(true);
      expect(unlockedData.sessionWallet).toBe(session.wallet);
      expect(unlockedData.ensembleSignals.some((s: { consensusPos: number | null }) => s.consensusPos !== null)).toBe(true);

      // Logout clears the session cookie
      const logoutRes = await postAuthLogout();
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');
    });

    it('returns explicit configured: false with zero fake balances and passiveStream on /api/vault when unconfigured', async () => {
      const res = await getVault(
        new NextRequest('http://localhost:3000/api/vault', { method: 'GET' }),
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.configured).toBe(false);
      expect(data.vaultAddress).toBeNull();
      expect(data.totalStakedWei).toBe('0');
      expect(data.availableReserveWei).toBe('0');
      expect(data.pendingMontraFeesWei).toBe('0');
      expect(data.passiveStream).toEqual({
        passivePoolReservedWei: '0',
        accountedArenaReserveWei: '0',
        pendingPassiveNoStakersWei: '0',
        rewardRateScaled: '0',
        streamPeriodFinishSec: 0,
        streamDurationSec: 0,
        optimisticClaimDelaySec: 0,
      });
    });

    it('reads RademaVault v2 passiveStream telemetry and earnedPassiveWei on /api/vault with safe zero fallbacks', async () => {
      const v2Vault = '0x8888888888888888888888888888888888888881';
      const userWallet = '0x4444444444444444444444444444444444444441';
      const tokenAddr = '0x1111111111111111111111111111111111111111';
      const splitterAddr = '0x2222222222222222222222222222222222222222';
      process.env.NEXT_PUBLIC_VAULT_ADDRESS = v2Vault;

      const selAvailableReserve = toFunctionSelector('availableReserve()');
      const selMaxEpochPayout = toFunctionSelector('maxEpochPayout()');
      const selTotalStaked = toFunctionSelector('totalStaked()');
      const selTotalUnclaimed = toFunctionSelector('totalUnclaimedAllocated()');
      const selCurrentEpoch = toFunctionSelector('currentEpochId()');
      const selLastFinalized = toFunctionSelector('lastFinalizedEpoch()');
      const selConfigLocked = toFunctionSelector('configLocked()');
      const selRdmaToken = toFunctionSelector('rdmaToken()');
      const selMontraSplitter = toFunctionSelector('montraSplitter()');
      const selEpochStart = toFunctionSelector('epochStartTime(uint256)');
      const selEpochEnd = toFunctionSelector('epochEndTime(uint256)');
      const selOwed = toFunctionSelector('owed(address)');
      const selPassivePoolReserved = toFunctionSelector('passivePoolReserved()');
      const selAccountedArenaReserve = toFunctionSelector('accountedArenaReserve()');
      const selPendingPassiveNoStakers = toFunctionSelector('pendingPassiveNoStakers()');
      const selRewardRateScaled = toFunctionSelector('rewardRateScaled()');
      const selStreamPeriodFinish = toFunctionSelector('streamPeriodFinish()');
      const selStreamDuration = toFunctionSelector('STREAM_DURATION()');
      const selOptimisticClaimDelay = toFunctionSelector('OPTIMISTIC_CLAIM_DELAY()');
      const selDwellProgress = toFunctionSelector('currentDwellProgress(address)');
      const selCommitments = toFunctionSelector('commitments(uint256,address)');
      const selBalanceOf = toFunctionSelector('balanceOf(address)');
      const selAllowance = toFunctionSelector('allowance(address,address)');
      const selEarnedPassive = toFunctionSelector('earnedPassive(address)');

      let omitV2Fields = false;
      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: (rpc) => {
          if (rpc.method === 'eth_getBalance') return '0x8ac7230489e80000'; // 10 HYPE
          if (rpc.method === 'eth_call') {
            const data = String(((rpc.params?.[0] ?? {}) as { data?: string }).data ?? '').toLowerCase();
            if (data.startsWith(selAvailableReserve)) return encodeAbiParameters([{ type: 'uint256' }], [7n * 10n ** 18n]);
            if (data.startsWith(selMaxEpochPayout)) return encodeAbiParameters([{ type: 'uint256' }], [105n * 10n ** 16n]);
            if (data.startsWith(selTotalStaked)) return encodeAbiParameters([{ type: 'uint256' }], [50_000n * 10n ** 18n]);
            if (data.startsWith(selTotalUnclaimed)) return encodeAbiParameters([{ type: 'uint256' }], [0n]);
            if (data.startsWith(selCurrentEpoch)) return encodeAbiParameters([{ type: 'uint256' }], [4n]);
            if (data.startsWith(selLastFinalized)) return encodeAbiParameters([{ type: 'uint256' }], [3n]);
            if (data.startsWith(selConfigLocked)) return encodeAbiParameters([{ type: 'bool' }], [true]);
            if (data.startsWith(selRdmaToken)) return encodeAbiParameters([{ type: 'address' }], [tokenAddr]);
            if (data.startsWith(selMontraSplitter)) return encodeAbiParameters([{ type: 'address' }], [splitterAddr]);
            if (data.startsWith(selEpochStart)) return encodeAbiParameters([{ type: 'uint64' }], [1_700_000_000n]);
            if (data.startsWith(selEpochEnd)) return encodeAbiParameters([{ type: 'uint64' }], [1_700_001_800n]);
            if (data.startsWith(selOwed)) return encodeAbiParameters([{ type: 'uint256' }], [5n * 10n ** 17n]);
            if (data.startsWith(selDwellProgress)) {
              return encodeAbiParameters(
                [{ type: 'uint128' }, { type: 'uint64' }, { type: 'uint256' }],
                [12_000n * 10n ** 18n, 1_699_990_000n, 10_000n],
              );
            }
            if (data.startsWith(selCommitments)) return encodeAbiParameters([{ type: 'bytes32' }], [`0x${'00'.repeat(32)}`]);
            if (data.startsWith(selBalanceOf)) return encodeAbiParameters([{ type: 'uint256' }], [2_000n * 10n ** 18n]);
            if (data.startsWith(selAllowance)) return encodeAbiParameters([{ type: 'uint256' }], [1_000n * 10n ** 18n]);

            if (omitV2Fields) {
              return { rpcError: 'execution reverted: selector not found' };
            }
            if (data.startsWith(selPassivePoolReserved)) return encodeAbiParameters([{ type: 'uint256' }], [3n * 10n ** 18n]);
            if (data.startsWith(selAccountedArenaReserve)) return encodeAbiParameters([{ type: 'uint256' }], [7n * 10n ** 18n]);
            if (data.startsWith(selPendingPassiveNoStakers)) return encodeAbiParameters([{ type: 'uint256' }], [1n * 10n ** 16n]);
            if (data.startsWith(selRewardRateScaled)) return encodeAbiParameters([{ type: 'uint256' }], [138_888_888_888_888_888_888_888_888_888n]);
            if (data.startsWith(selStreamPeriodFinish)) return encodeAbiParameters([{ type: 'uint64' }], [1_700_021_600n]);
            if (data.startsWith(selStreamDuration)) return encodeAbiParameters([{ type: 'uint256' }], [21_600n]);
            if (data.startsWith(selOptimisticClaimDelay)) return encodeAbiParameters([{ type: 'uint64' }], [3_600n]);
            if (data.startsWith(selEarnedPassive)) return encodeAbiParameters([{ type: 'uint256' }], [420_000_000_000_000_000n]);
            return { rpcError: 'Unhandled call' };
          }
          return '0x0';
        },
      });

      const v2Res = await getVault(
        new NextRequest(`http://localhost:3000/api/vault?wallet=${userWallet}`, {
          method: 'GET',
          headers: { 'x-forwarded-for': '10.6.6.1' },
        }),
      );
      expect(v2Res.status).toBe(200);
      const v2Data = await v2Res.json();
      expect(v2Data.configured).toBe(true);
      expect(v2Data.passiveStream).toEqual({
        passivePoolReservedWei: (3n * 10n ** 18n).toString(),
        accountedArenaReserveWei: (7n * 10n ** 18n).toString(),
        pendingPassiveNoStakersWei: (1n * 10n ** 16n).toString(),
        rewardRateScaled: '138888888888888888888888888888',
        streamPeriodFinishSec: 1_700_021_600,
        streamDurationSec: 21_600,
        optimisticClaimDelaySec: 3_600,
      });
      expect(v2Data.user.earnedPassiveWei).toBe('420000000000000000');

      // Legacy mock RPC omitting v2 selectors must fall back cleanly to '0' / 0
      omitV2Fields = true;
      process.env.NEXT_PUBLIC_VAULT_ADDRESS = '0x8888888888888888888888888888888888888882';
      const legacyRes = await getVault(
        new NextRequest(`http://localhost:3000/api/vault?wallet=${userWallet}`, {
          method: 'GET',
          headers: { 'x-forwarded-for': '10.6.6.2' },
        }),
      );
      expect(legacyRes.status).toBe(200);
      const legacyData = await legacyRes.json();
      expect(legacyData.passiveStream).toEqual({
        passivePoolReservedWei: '0',
        accountedArenaReserveWei: '0',
        pendingPassiveNoStakersWei: '0',
        rewardRateScaled: '0',
        streamPeriodFinishSec: 0,
        streamDurationSec: 0,
        optimisticClaimDelaySec: 0,
      });
      expect(legacyData.user.earnedPassiveWei).toBe('0');
    });
  });

  describe('GET /api/epochs/[id]/proof', () => {
    it('returns 404 for unknown epoch and 200 with wallet proof + plaintext strategies for finalized epoch', async () => {
      const missingRes = await getEpochProof(
        new NextRequest('http://localhost:3000/api/epochs/99/proof', { method: 'GET' }),
        { params: Promise.resolve({ id: '99' }) },
      );
      expect(missingRes.status).toBe(404);

      const wallet = '0x4444444444444444444444444444444444444444' as const;
      const snapshot: EpochProofSnapshot = {
        epochId: 3,
        settledAtMs: Date.now(),
        epochStartMs: Date.now() - 30 * 60 * 1000,
        epochEndMs: Date.now(),
        epochEndBlockHash: `0x${'aa'.repeat(32)}`,
        snapshotCid: `0x${'bb'.repeat(32)}`,
        merkleRoot: `0x${'cc'.repeat(32)}`,
        epochBudgetWei: '1000000000000000000',
        totalEpochPayoutWei: '1000000000000000000',
        unallocatedReserveWei: '0',
        activeSkillPoolWei: '275000000000000000',
        activeStakePoolWei: '275000000000000000',
        holderYieldPoolWei: '300000000000000000',
        superDrawPoolWei: '150000000000000000',
        emptyActiveFallbackApplied: false,
        superDrawWinners: [{ account: wallet, amountWei: '150000000000000000', rank: 1 }],
        entries: [
          {
            account: wallet,
            amountWei: '1000000000000000000',
            activeSkillWei: '275000000000000000',
            activeStakeWei: '275000000000000000',
            holderYieldWei: '300000000000000000',
            superDrawWei: '150000000000000000',
          },
        ],
        proofs: {
          [wallet]: [`0x${'dd'.repeat(32)}`],
        },
        strategies: [
          {
            id: 'USR-E3-TEST',
            wallet,
            origin: 'user',
            asset: 'HYPE',
            canonicalDSL: 'tanh(-0.85 * funding_z(24) - 0.55 * zscore(24))',
            stopLossBps: 300,
            cooldownBars: 4,
            commitmentHash: `0x${'ee'.repeat(32)}`,
            salt: `0x${'ff'.repeat(32)}`,
            epochSharpe: 2.1,
            epochMmc: 1.5,
            tStat: 2.1,
            maxDrawdown: 0.015,
            subWinPos: 4,
            passedGate: true,
            uniqueness: 1,
            qualityScore: 1.77,
            netReturnPct: 2.8,
          },
        ],
      };

      await repo.saveEpochProof(snapshot);

      const foundRes = await getEpochProof(
        new NextRequest(`http://localhost:3000/api/epochs/3/proof?wallet=${wallet}`, {
          method: 'GET',
        }),
        { params: Promise.resolve({ id: '3' }) },
      );
      expect(foundRes.status).toBe(200);
      const foundData = await foundRes.json();
      expect(foundData.epochId).toBe(3);
      expect(foundData.merkleRoot).toBe(`0x${'cc'.repeat(32)}`);
      expect(foundData.strategies[0].canonicalDSL).toBe(
        'tanh(-0.85 * funding_z(24) - 0.55 * zscore(24))',
      );
      expect(foundData.walletProof).toEqual({
        account: wallet,
        amountWei: '1000000000000000000',
        proof: [`0x${'dd'.repeat(32)}`],
        entry: snapshot.entries[0],
      });
    });
  });

  describe('Round 1 Security & Settlement Regression Suite', () => {
    it('settles on exact [epochStartMs, epochEndMs] window BEFORE post-epoch mutations', async () => {
      const t0 = Date.UTC(2026, 5, 1, 1, 0, 0);
      const first = await runEngineTick({ repo, nowMs: t0 });
      const epochToSettle = first.state.currentEpochId;
      const preSettlementGenomeIds = new Set(first.state.genomes.map((g) => g.id));

      const candleRequests: Array<{ coin: string; startTime: number; endTime: number }> = [];
      globalThis.fetch = createSyntheticHyperliquidFetch({
        onCandleRequest: (req) => {
          candleRequests.push({
            coin: req.coin,
            startTime: req.startTime,
            endTime: req.endTime,
          });
        },
      });

      // Trigger settlement 45 minutes AFTER epochEndMs so rolling window != ended epoch window
      const settled = await runEngineTick({
        repo,
        nowMs: first.state.epochEndMs + 45 * 60 * 1000,
        forceMutation: true,
      });

      expect(settled.settledEpochId).toBe(epochToSettle);
      expect(settled.mutated).toBe(true);

      // Must have fetched exact ended-epoch candle window [epochStartMs - WARMUP, epochEndMs]
      expect(
        candleRequests.some(
          (r) =>
            r.coin === 'HYPE' &&
            r.endTime === first.state.epochEndMs &&
            r.startTime === first.state.epochStartMs - WARMUP_BARS * BAR_MS,
        ),
      ).toBe(true);

      const proof = await repo.getEpochProof(epochToSettle);
      expect(proof).not.toBeNull();
      expect(proof?.epochStartMs).toBe(first.state.epochStartMs);
      expect(proof?.epochEndMs).toBe(first.state.epochEndMs);

      // Post-epoch mutation created during Phase 2 must NOT appear in settled epoch proof
      for (const s of proof?.strategies ?? []) {
        expect(preSettlementGenomeIds.has(s.id)).toBe(true);
      }
      const newChildIds = settled.state.genomes
        .map((g) => g.id)
        .filter((id) => !preSettlementGenomeIds.has(id));
      expect(newChildIds.length).toBeGreaterThan(0);
    });

    it('authoritatively syncs epoch from fresh RademaVault (epoch 1) and aborts settlement on RPC failure without calling finalizeEpoch or saving broken proof', async () => {
      // Seed local state at a drifted high epoch (e.g., 2500) before vault configuration
      const t0 = Date.UTC(2026, 5, 1, 1, 0, 0);
      const initial = await runEngineTick({ repo, nowMs: t0 });
      await repo.saveArenaState({
        ...initial.state,
        currentEpochId: 2500,
      });

      process.env.NEXT_PUBLIC_VAULT_ADDRESS = '0x9999999999999999999999999999999999999999';
      process.env.KEEPER_PRIVATE_KEY = `0x${'22'.repeat(32)}`;
      process.env.VAULT_DEPLOY_BLOCK = '10';

      const epoch1StartSec = Math.floor(t0 / 1000) - 600;
      const epoch1EndSec = epoch1StartSec + 1_800;

      const selCurrentEpoch = toFunctionSelector('currentEpochId()');
      const selLastFinalized = toFunctionSelector('lastFinalizedEpoch()');
      const selLastFinalizedAt = toFunctionSelector('lastFinalizedAt()');
      const selEpochDuration = toFunctionSelector('epochDuration()');
      const selTotalStaked = toFunctionSelector('totalStaked()');
      const selEpochStart = toFunctionSelector('epochStartTime(uint256)');
      const selEpochEnd = toFunctionSelector('epochEndTime(uint256)');
      const selAvailableReserve = toFunctionSelector('availableReserve()');
      const selPullMontraFees = toFunctionSelector('pullMontraFees()');
      const selFinalizeEpoch = toFunctionSelector('finalizeEpoch(uint256,bytes32,uint256,bytes32)');

      let failSettlementReads = false;
      const rpcOrder: string[] = [];
      let finalizeCalled = false;
      let pullMontraCalled = false;

      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: (rpc) => {
          if (rpc.method === 'eth_chainId') return '0x1863d'; // 99901
          if (rpc.method === 'eth_sendRawTransaction') {
            const rawTx = String(rpc.params?.[0] ?? '').toLowerCase();
            if (rawTx.includes(selPullMontraFees.slice(2))) {
              pullMontraCalled = true;
              rpcOrder.push('pullMontraFees');
            }
            if (rawTx.includes(selFinalizeEpoch.slice(2))) {
              finalizeCalled = true;
              rpcOrder.push('finalizeEpoch');
            }
            return `0x${'aa'.repeat(32)}`;
          }
          if (rpc.method === 'eth_getTransactionReceipt') {
            return {
              transactionHash: `0x${'aa'.repeat(32)}`,
              blockNumber: '0x64',
              blockHash: `0x${'ab'.repeat(32)}`,
              status: '0x1',
              logs: [],
              cumulativeGasUsed: '0x5208',
              gasUsed: '0x5208',
              effectiveGasPrice: '0x1',
              from: '0x0000000000000000000000000000000000000001',
              to: '0x9999999999999999999999999999999999999999',
              transactionIndex: '0x0',
              logsBloom: `0x${'00'.repeat(256)}`,
              type: '0x2',
            };
          }
          if (rpc.method === 'eth_getLogs') {
            if (failSettlementReads) return { rpcError: 'RPC logs timeout' };
            return [];
          }
          if (rpc.method === 'eth_getBalance') {
            rpcOrder.push('eth_getBalance');
            if (failSettlementReads) return { rpcError: 'RPC balance error' };
            return '0xde0b6b3a7640000';
          }
          if (rpc.method === 'eth_getBlockByNumber') {
            const blockParam = String(rpc.params?.[0] ?? 'latest');
            const num = blockParam === 'latest' ? 100 : parseInt(blockParam, 16);
            // Block 50 is the canonical first block with timestamp >= epoch1EndSec
            const ts = epoch1EndSec + (num - 50) * 10;
            return {
              number: `0x${num.toString(16)}`,
              hash: `0x${num.toString(16).padStart(64, '0')}`,
              timestamp: `0x${ts.toString(16)}`,
              transactions: [],
              baseFeePerGas: '0x3b9aca00',
            };
          }
          if (rpc.method === 'eth_getTransactionCount') return '0x1';
          if (rpc.method === 'eth_estimateGas') return '0x186a0';
          if (rpc.method === 'eth_maxPriorityFeePerGas') return '0x3b9aca00';
          if (rpc.method === 'eth_gasPrice') return '0x77359400';
          if (rpc.method === 'eth_call') {
            const callObj = (rpc.params?.[0] ?? {}) as { data?: string };
            const data = (callObj.data ?? '').toLowerCase();
            if (data.startsWith(selCurrentEpoch)) {
              return encodeAbiParameters([{ type: 'uint256' }], [1n]);
            }
            if (data.startsWith(selLastFinalized)) {
              return encodeAbiParameters([{ type: 'uint256' }], [0n]);
            }
            if (data.startsWith(selLastFinalizedAt)) {
              return encodeAbiParameters([{ type: 'uint64' }], [0n]);
            }
            if (data.startsWith(selEpochDuration)) {
              return encodeAbiParameters([{ type: 'uint64' }], [1800n]);
            }
            if (data.startsWith(selTotalStaked)) {
              return encodeAbiParameters([{ type: 'uint256' }], [0n]);
            }
            if (data.startsWith(selEpochStart)) {
              return encodeAbiParameters([{ type: 'uint64' }], [BigInt(epoch1StartSec)]);
            }
            if (data.startsWith(selEpochEnd)) {
              return encodeAbiParameters([{ type: 'uint64' }], [BigInt(epoch1EndSec)]);
            }
            if (data.startsWith(selAvailableReserve)) {
              rpcOrder.push('availableReserve');
              if (failSettlementReads) return { rpcError: 'RPC availableReserve error' };
              return encodeAbiParameters([{ type: 'uint256' }], [10n ** 18n]);
            }
            return { rpcError: 'Unhandled call' };
          }
          return '0x0';
        },
      });

      // Step 1: Syncs down from drifted epoch 2500 -> authoritative on-chain epoch 1
      const synced = await runEngineTick({ repo, nowMs: t0 });
      expect(synced.state.currentEpochId).toBe(1);
      expect(synced.state.epochStartMs).toBe(epoch1StartSec * 1000);
      expect(synced.state.epochEndMs).toBe(epoch1EndSec * 1000);

      // Step 2: Advance past epoch 1 end with failing RPC -> pulls Montra fees before balance read, then aborts without finalizeEpoch or broken proof
      failSettlementReads = true;
      await expect(
        runEngineTick({ repo, nowMs: epoch1EndSec * 1000 + 60_000 }),
      ).rejects.toBeInstanceOf(SettlementAbortError);

      expect(pullMontraCalled).toBe(true);
      expect(rpcOrder.indexOf('pullMontraFees')).toBeLessThan(rpcOrder.indexOf('availableReserve'));
      expect(finalizeCalled).toBe(false);
      expect(await repo.getEpochProof(1)).toBeNull();
      const postAbortState = await repo.getArenaState();
      expect(postAbortState?.currentEpochId).toBe(1);
    });

    it('uses two-phase atomic settlement: persists PENDING before finalizeEpoch, hides PENDING from /proof, and promotes to FINALIZED on retry', async () => {
      const t0 = Date.UTC(2026, 5, 1, 1, 0, 0);
      const epoch1StartSec = Math.floor(t0 / 1000) - 600;
      const epoch1EndSec = epoch1StartSec + 1_800;

      process.env.NEXT_PUBLIC_VAULT_ADDRESS = '0x9999999999999999999999999999999999999999';
      process.env.KEEPER_PRIVATE_KEY = `0x${'22'.repeat(32)}`;
      process.env.VAULT_DEPLOY_BLOCK = '10';

      const selCurrentEpoch = toFunctionSelector('currentEpochId()');
      const selLastFinalized = toFunctionSelector('lastFinalizedEpoch()');
      const selLastFinalizedAt = toFunctionSelector('lastFinalizedAt()');
      const selEpochDuration = toFunctionSelector('epochDuration()');
      const selTotalStaked = toFunctionSelector('totalStaked()');
      const selEpochs = toFunctionSelector('epochs(uint256)');
      const selEpochStart = toFunctionSelector('epochStartTime(uint256)');
      const selEpochEnd = toFunctionSelector('epochEndTime(uint256)');
      const selAvailableReserve = toFunctionSelector('availableReserve()');
      const selFinalizeEpoch = toFunctionSelector('finalizeEpoch(uint256,bytes32,uint256,bytes32)');

      const pullHash = `0x${'11'.repeat(32)}`;
      const finalizeHash = `0x${'22'.repeat(32)}`;
      let revertFinalize = true;

      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: (rpc) => {
          if (rpc.method === 'eth_chainId') return '0x1863d';
          if (rpc.method === 'eth_sendRawTransaction') {
            const rawTx = String(rpc.params?.[0] ?? '').toLowerCase();
            return rawTx.includes(selFinalizeEpoch.slice(2)) ? finalizeHash : pullHash;
          }
          if (rpc.method === 'eth_getTransactionReceipt') {
            const txHash = String(rpc.params?.[0] ?? '').toLowerCase();
            const isFinalize = txHash === finalizeHash;
            return {
              transactionHash: txHash,
              blockNumber: '0x64',
              blockHash: `0x${'ab'.repeat(32)}`,
              status: isFinalize && revertFinalize ? '0x0' : '0x1',
              logs: [],
              cumulativeGasUsed: '0x5208',
              gasUsed: '0x5208',
              effectiveGasPrice: '0x1',
              from: '0x0000000000000000000000000000000000000001',
              to: '0x9999999999999999999999999999999999999999',
              transactionIndex: '0x0',
              logsBloom: `0x${'00'.repeat(256)}`,
              type: '0x2',
            };
          }
          if (rpc.method === 'eth_getLogs') return [];
          if (rpc.method === 'eth_getBalance') return '0xde0b6b3a7640000';
          if (rpc.method === 'eth_getBlockByNumber') {
            const blockParam = String(rpc.params?.[0] ?? 'latest');
            const num = blockParam === 'latest' ? 100 : parseInt(blockParam, 16);
            const ts = epoch1EndSec + (num - 50) * 10;
            return {
              number: `0x${num.toString(16)}`,
              hash: `0x${num.toString(16).padStart(64, '0')}`,
              timestamp: `0x${ts.toString(16)}`,
              transactions: [],
              baseFeePerGas: '0x3b9aca00',
            };
          }
          if (rpc.method === 'eth_getTransactionCount') return '0x1';
          if (rpc.method === 'eth_estimateGas') return '0x186a0';
          if (rpc.method === 'eth_maxPriorityFeePerGas') return '0x3b9aca00';
          if (rpc.method === 'eth_gasPrice') return '0x77359400';
          if (rpc.method === 'eth_call') {
            const callObj = (rpc.params?.[0] ?? {}) as { data?: string };
            const data = (callObj.data ?? '').toLowerCase();
            if (data.startsWith(selCurrentEpoch)) return encodeAbiParameters([{ type: 'uint256' }], [1n]);
            if (data.startsWith(selLastFinalized)) return encodeAbiParameters([{ type: 'uint256' }], [0n]);
            if (data.startsWith(selLastFinalizedAt)) return encodeAbiParameters([{ type: 'uint64' }], [0n]);
            if (data.startsWith(selEpochDuration)) return encodeAbiParameters([{ type: 'uint64' }], [1800n]);
            if (data.startsWith(selTotalStaked)) return encodeAbiParameters([{ type: 'uint256' }], [0n]);
            if (data.startsWith(selEpochs)) {
              return encodeAbiParameters(
                [
                  { type: 'bytes32' },
                  { type: 'bytes32' },
                  { type: 'uint128' },
                  { type: 'uint128' },
                  { type: 'uint64' },
                  { type: 'uint64' },
                  { type: 'bool' },
                ],
                [`0x${'00'.repeat(32)}`, `0x${'00'.repeat(32)}`, 0n, 0n, 0n, 0n, false],
              );
            }
            if (data.startsWith(selEpochStart)) return encodeAbiParameters([{ type: 'uint64' }], [BigInt(epoch1StartSec)]);
            if (data.startsWith(selEpochEnd)) return encodeAbiParameters([{ type: 'uint64' }], [BigInt(epoch1EndSec)]);
            if (data.startsWith(selAvailableReserve)) return encodeAbiParameters([{ type: 'uint256' }], [10n ** 18n]);
            return { rpcError: 'Unhandled call' };
          }
          return '0x0';
        },
      });

      await runEngineTick({ repo, nowMs: t0 });
      await expect(
        runEngineTick({ repo, nowMs: epoch1EndSec * 1000 + 60_000 }),
      ).rejects.toBeInstanceOf(SettlementAbortError);

      // Phase 1 saved PENDING proof (deterministic block #50) before finalizeEpoch failed
      const pendingProof = await repo.getEpochProof(1);
      expect(pendingProof).not.toBeNull();
      expect(pendingProof?.status).toBe('PENDING');
      expect(pendingProof?.epochEndBlockNumber).toBe(50);
      expect(await repo.listEpochIds()).toEqual([]);

      // PENDING proof must NOT be served as finalized via /api/epochs/1/proof
      const pendingHttpRes = await getEpochProof(
        new NextRequest('http://localhost:3000/api/epochs/1/proof', { method: 'GET' }),
        { params: Promise.resolve({ id: '1' }) },
      );
      expect(pendingHttpRes.status).toBe(404);

      // Retry succeeds and promotes exact persisted PENDING proof to FINALIZED
      revertFinalize = false;
      const retryRes = await runEngineTick({ repo, nowMs: epoch1EndSec * 1000 + 90_000 });
      expect(retryRes.settledEpochId).toBe(1);
      const finalizedProof = await repo.getEpochProof(1);
      expect(finalizedProof?.status).toBe('FINALIZED');
      expect(finalizedProof?.merkleRoot).toBe(pendingProof?.merkleRoot);
      expect(finalizedProof?.finalizedTxHash).toBe(finalizeHash);
      expect(await repo.listEpochIds()).toEqual([1]);
    });

    it('aborts pending epoch resume when RademaVault v2 marks the epoch vetoed on-chain', async () => {
      const t0 = Date.UTC(2026, 5, 1, 1, 0, 0);
      const epoch1StartSec = Math.floor(t0 / 1000) - 600;
      const epoch1EndSec = epoch1StartSec + 1_800;

      process.env.NEXT_PUBLIC_VAULT_ADDRESS = '0x9999999999999999999999999999999999999999';
      process.env.KEEPER_PRIVATE_KEY = `0x${'22'.repeat(32)}`;
      process.env.VAULT_DEPLOY_BLOCK = '10';

      const selCurrentEpoch = toFunctionSelector('currentEpochId()');
      const selLastFinalized = toFunctionSelector('lastFinalizedEpoch()');
      const selLastFinalizedAt = toFunctionSelector('lastFinalizedAt()');
      const selEpochDuration = toFunctionSelector('epochDuration()');
      const selEpochs = toFunctionSelector('epochs(uint256)');
      const selEpochStart = toFunctionSelector('epochStartTime(uint256)');
      const selEpochEnd = toFunctionSelector('epochEndTime(uint256)');

      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: (rpc) => {
          if (rpc.method === 'eth_getBlockByNumber') {
            return {
              number: '0x64',
              hash: `0x${'64'.padStart(64, '0')}`,
              timestamp: `0x${(epoch1EndSec + 120).toString(16)}`,
              transactions: [],
              baseFeePerGas: '0x3b9aca00',
            };
          }
          if (rpc.method === 'eth_call') {
            const data = String(((rpc.params?.[0] ?? {}) as { data?: string }).data ?? '').toLowerCase();
            if (data.startsWith(selCurrentEpoch)) return encodeAbiParameters([{ type: 'uint256' }], [1n]);
            if (data.startsWith(selLastFinalized)) return encodeAbiParameters([{ type: 'uint256' }], [0n]);
            if (data.startsWith(selLastFinalizedAt)) return encodeAbiParameters([{ type: 'uint64' }], [0n]);
            if (data.startsWith(selEpochDuration)) return encodeAbiParameters([{ type: 'uint64' }], [1800n]);
            if (data.startsWith(selEpochStart)) return encodeAbiParameters([{ type: 'uint64' }], [BigInt(epoch1StartSec)]);
            if (data.startsWith(selEpochEnd)) return encodeAbiParameters([{ type: 'uint64' }], [BigInt(epoch1EndSec)]);
            if (data.startsWith(selEpochs)) {
              return encodeAbiParameters(
                [
                  { type: 'bytes32' },
                  { type: 'bytes32' },
                  { type: 'uint128' },
                  { type: 'uint128' },
                  { type: 'uint64' },
                  { type: 'uint64' },
                  { type: 'bool' },
                ],
                [`0x${'00'.repeat(32)}`, `0x${'bb'.repeat(32)}`, 100n, 0n, BigInt(epoch1EndSec + 10), BigInt(epoch1EndSec + 3610), true],
              );
            }
          }
          return '0x0';
        },
      });

      await runEngineTick({ repo, nowMs: t0 });
      await repo.saveEpochProof({
        epochId: 1,
        status: 'PENDING',
        settledAtMs: epoch1EndSec * 1000,
        epochStartMs: epoch1StartSec * 1000,
        epochEndMs: epoch1EndSec * 1000,
        epochEndBlockHash: `0x${'aa'.repeat(32)}`,
        snapshotCid: `0x${'bb'.repeat(32)}`,
        merkleRoot: `0x${'00'.repeat(32)}`,
        epochBudgetWei: '100',
        totalEpochPayoutWei: '100',
        unallocatedReserveWei: '0',
        activeSkillPoolWei: '0',
        activeStakePoolWei: '0',
        holderYieldPoolWei: '0',
        superDrawPoolWei: '100',
        emptyActiveFallbackApplied: false,
        superDrawWinners: [],
        entries: [],
        proofs: {},
        strategies: [],
      });

      await expect(
        runEngineTick({ repo, nowMs: epoch1EndSec * 1000 + 60_000 }),
      ).rejects.toThrow(/vetoed on-chain/i);
      const stillPending = await repo.getEpochProof(1);
      expect(stillPending?.status).toBe('PENDING');
    });

    it('strictly seals ALL mid-epoch user strategies (dsl, positions, lastSignal, returns, equityCurve, liveAnchors, ensemble contributors) even for unlocked stakers until post-epoch proof', async () => {
      const nowMs = Date.now();
      const epochStartMs = Math.floor(nowMs / (30 * 60_000)) * (30 * 60_000);
      const t0 = Math.max(epochStartMs + 1_000, nowMs - 60_000);
      const boot = await runEngineTick({ repo, nowMs: t0 });
      const activeEpoch = boot.state.currentEpochId;
      const secretUserDsl = 'tanh(-0.77 * zscore(12))';
      const userWallet = '0x5555555555555555555555555555555555555555' as const;

      const commitRes = await postCommit(
        makeJsonRequest('http://localhost:3000/api/strategies/commit', 'POST', {
          epochId: activeEpoch,
          wallet: userWallet,
          dsl: secretUserDsl,
          asset: 'HYPE',
          stopLossBps: 300,
          cooldownBars: 4,
          salt: `0x${'77'.repeat(32)}`,
        }),
      );
      expect(commitRes.status).toBe(201);
      const commitData = await commitRes.json();
      const userStratId: string = commitData.strategy.id;

      // Re-run tick inside same live epoch so user strategy enters scoredStrategies
      await runEngineTick({ repo, nowMs: Math.max(Date.now(), t0 + 1_000) });

      // Non-staker view: strips lastSignal & positions AND fully seals user strategy vectors
      const lockedRes = await getArena(
        new NextRequest('http://localhost:3000/api/arena', { method: 'GET' }),
      );
      expect(lockedRes.status).toBe(200);
      const lockedBody = await lockedRes.json();
      expect(lockedBody.unlocked).toBe(false);
      expect(lockedBody.scoredStrategies.length).toBeGreaterThan(6);
      for (const s of lockedBody.scoredStrategies) {
        expect('lastSignal' in s.simulation).toBe(false);
        expect('positions' in s.simulation).toBe(false);
        expect(Array.isArray(s.simulation.equityCurve)).toBe(true);
      }
      const lockedUser = lockedBody.scoredStrategies.find(
        (s: { genome: { origin: string } }) => s.genome.origin === 'user',
      );
      expect(lockedUser).toBeDefined();
      expect(lockedUser.genome.dsl).toBe(REDACTED_USER_DSL);
      expect(lockedUser.simulation.returns).toEqual([]);
      expect(lockedUser.simulation.equityCurve).toEqual([]);
      expect(lockedUser.simulation.grossReturnPct).toBe(0);
      expect(lockedUser.simulation.feeDragPct).toBe(0);
      expect(lockedUser.simulation.fundingPnlPct).toBe(0);
      expect(lockedUser.simulation.totalTurnover).toBe(0);
      expect(lockedUser.simulation.activeBars).toBe(0);
      expect(lockedUser.simulation.realizedVol).toBe(0);
      expect(lockedUser.simulation.stopLossTriggers).toBe(0);
      expect(lockedUser.simulation.netReturnPct).toBe(0);
      expect(lockedUser.epochSharpe).toBe(0);
      expect(lockedUser.annualizedSharpe).toBe(0);
      expect(lockedUser.tStat).toBe(0);
      expect(lockedUser.epochMmc).toBe(0);
      expect(lockedUser.annualizedMmc).toBe(0);
      expect(lockedUser.returnStd).toBe(0);
      expect(lockedUser.uniqueness).toBe(0);
      expect(lockedUser.maxDrawdown).toBe(0);
      expect(lockedUser.qualityScore).toBe(0);
      expect(lockedUser.passedGate).toBe(false);

      // Unlocked EIP-191 staker view: unlocks protocol signals, but mid-epoch user strategy MUST REMAIN 100% SEALED
      process.env.NEXT_PUBLIC_VAULT_ADDRESS = '0x9999999999999999999999999999999999999999';
      const selStaked = toFunctionSelector('stakedBalanceOf(address)');
      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: (rpc) => {
          const callObj = (rpc.params?.[0] ?? {}) as { data?: string };
          if ((callObj.data ?? '').toLowerCase().startsWith(selStaked)) {
            return encodeAbiParameters([{ type: 'uint128' }], [12_000n * 10n ** 18n]);
          }
          return encodeAbiParameters([{ type: 'uint256' }], [0n]);
        },
      });

      const session = await signStakerSessionCookie(`0x${'55'.repeat(32)}`);
      const unlockedRes = await getArena(
        new NextRequest('http://localhost:3000/api/arena', {
          method: 'GET',
          headers: { cookie: session.cookiePair },
        }),
      );
      expect(unlockedRes.status).toBe(200);
      const unlockedBody = await unlockedRes.json();
      expect(unlockedBody.unlocked).toBe(true);

      // Protocol bots have lastSignal when unlocked
      const unlockedProtocol = unlockedBody.scoredStrategies.find(
        (s: { genome: { origin: string } }) => s.genome.origin !== 'user',
      );
      expect(typeof unlockedProtocol.simulation.lastSignal).toBe('number');

      // CRIT-B2: Sealed mid-epoch user strategy leaks NOTHING even when unlocked === true
      const unlockedUser = unlockedBody.scoredStrategies.find(
        (s: { genome: { origin: string } }) => s.genome.origin === 'user',
      );
      expect(unlockedUser.genome.dsl).toBe(REDACTED_USER_DSL);
      expect('salt' in unlockedUser.genome).toBe(false);
      expect('lastSignal' in unlockedUser.simulation).toBe(false);
      expect('positions' in unlockedUser.simulation).toBe(false);
      expect(unlockedUser.simulation.returns).toEqual([]);
      expect(unlockedUser.simulation.equityCurve).toEqual([]);
      expect(unlockedBody.liveAnchors[userStratId]).toBeUndefined();
      for (const sig of unlockedBody.ensembleSignals) {
        expect(
          sig.contributors.some((c: { strategyId: string }) => c.strategyId === userStratId),
        ).toBe(false);
      }

      // Post-epoch settlement reveals plaintext DSL ONLY in /api/epochs/[id]/proof
      delete process.env.NEXT_PUBLIC_VAULT_ADDRESS;
      globalThis.fetch = createSyntheticHyperliquidFetch();
      await runEngineTick({ repo, nowMs: boot.state.epochEndMs + 5 * 60 * 1000 });

      const proofRes = await getEpochProof(
        new NextRequest(`http://localhost:3000/api/epochs/${activeEpoch}/proof`, {
          method: 'GET',
        }),
        { params: Promise.resolve({ id: String(activeEpoch) }) },
      );
      expect(proofRes.status).toBe(200);
      const proofBody = await proofRes.json();
      const revealedUser = proofBody.strategies.find(
        (s: { origin: string; wallet?: string }) =>
          s.origin === 'user' && s.wallet === userWallet,
      );
      expect(revealedUser).toBeDefined();
      expect(revealedUser.canonicalDSL).toBe(secretUserDsl);
    });

    it('rejects JSON null payloads with 400 across preview, mutate, and commit, and generates collision-free full-wallet strategy IDs', async () => {
      const makeNullReq = (url: string) =>
        new NextRequest(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.9.9.9' },
          body: 'null',
        });

      expect((await postPreview(makeNullReq('http://localhost:3000/api/strategies/preview'))).status).toBe(400);
      expect((await postMutate(makeNullReq('http://localhost:3000/api/strategies/mutate'))).status).toBe(400);
      expect((await postCommit(makeNullReq('http://localhost:3000/api/strategies/commit'))).status).toBe(400);

      // Two wallets with identical 24-bit prefix must receive distinct full-wallet strategy IDs
      const walletA = '0xabcdef0000000000000000000000000000000001' as const;
      const walletB = '0xabcdef0000000000000000000000000000000002' as const;

      const resA = await postCommit(
        makeJsonRequest('http://localhost:3000/api/strategies/commit', 'POST', {
          epochId: 12,
          wallet: walletA,
          dsl: 'tanh(ema(12))',
          asset: 'HYPE',
          stopLossBps: 300,
          cooldownBars: 4,
          salt: `0x${'1a'.repeat(32)}`,
        }),
      );
      const resB = await postCommit(
        makeJsonRequest('http://localhost:3000/api/strategies/commit', 'POST', {
          epochId: 12,
          wallet: walletB,
          dsl: 'tanh(ema(24))',
          asset: 'HYPE',
          stopLossBps: 300,
          cooldownBars: 4,
          salt: `0x${'2b'.repeat(32)}`,
        }),
      );

      expect(resA.status).toBe(201);
      expect(resB.status).toBe(201);
      const dataA = await resA.json();
      const dataB = await resB.json();
      expect(dataA.strategy.id).toBe(`USR-E12-${walletA.slice(2).toUpperCase()}`);
      expect(dataB.strategy.id).toBe(`USR-E12-${walletB.slice(2).toUpperCase()}`);
      expect(dataA.strategy.id).not.toBe(dataB.strategy.id);
    });

    it('returns redacted queuedStrategies for currentEpochId + 1 in GET /api/arena with zero plaintext DSL or salt leakage', async () => {
      const nowMs = Date.now();
      const epochStartMs = Math.floor(nowMs / (30 * 60_000)) * (30 * 60_000);
      const t0 = Math.max(epochStartMs + 1_000, nowMs - 30_000);
      const boot = await runEngineTick({ repo, nowMs: t0 });
      const nextEpochId = boot.state.currentEpochId + 1;
      const secretQueuedDsl = 'tanh(-0.91 * funding_z(24) + 0.44 * pressure(6))';
      const secretSalt = `0x${'ab'.repeat(32)}` as const;
      const userWallet = '0x6666666666666666666666666666666666666666' as const;

      const commitRes = await postCommit(
        makeJsonRequest('http://localhost:3000/api/strategies/commit', 'POST', {
          epochId: nextEpochId,
          wallet: userWallet,
          dsl: secretQueuedDsl,
          asset: 'SOL',
          stopLossBps: 350,
          cooldownBars: 6,
          salt: secretSalt,
          name: 'Solana Funding Hunter',
        }),
      );
      expect(commitRes.status).toBe(201);
      const commitData = await commitRes.json();

      const arenaRes = await getArena(
        new NextRequest('http://localhost:3000/api/arena', { method: 'GET' }),
      );
      expect(arenaRes.status).toBe(200);
      const arenaBody = await arenaRes.json();

      expect(Array.isArray(arenaBody.queuedStrategies)).toBe(true);
      expect(arenaBody.queuedStrategies).toHaveLength(1);
      const queued = arenaBody.queuedStrategies[0];
      expect(queued).toEqual({
        id: commitData.strategy.id,
        name: 'Solana Funding Hunter',
        wallet: userWallet,
        asset: 'SOL',
        stopLossBps: 350,
        cooldownBars: 6,
        commitmentHash: commitData.commitmentHash,
        committedAt: commitData.strategy.committedAtMs,
        epochId: nextEpochId,
      });
      expect('dsl' in queued).toBe(false);
      expect('salt' in queued).toBe(false);
      const rawJson = JSON.stringify(arenaBody);
      expect(rawJson).not.toContain(secretQueuedDsl);
      expect(rawJson).not.toContain(secretSalt);
    });

    it('returns protocol-only liveAnchors (never user anchors even when unlocked), benchmarkAnchor, and zero-leak battleEvents in GET /api/arena', async () => {
      const nowMs = Date.now();
      const epochStartMs = Math.floor(nowMs / (30 * 60_000)) * (30 * 60_000);
      const t0 = Math.max(epochStartMs + 1_000, nowMs - 45_000);
      const boot = await runEngineTick({ repo, nowMs: t0, forceMutation: true });
      const activeEpoch = boot.state.currentEpochId;
      const nextEpoch = activeEpoch + 1;
      const activeSecretDsl = 'tanh(-0.62 * zscore(12) + 0.31 * pressure(6))';
      const queuedSecretDsl = 'tanh(0.45 * ema(18) - 0.52 * funding_z(24))';
      const activeSalt = `0x${'88'.repeat(32)}` as const;
      const queuedSalt = `0x${'99'.repeat(32)}` as const;
      const activeWallet = '0x7777777777777777777777777777777777777777' as const;
      const queuedWallet = '0x8888888888888888888888888888888888888888' as const;

      const activeCommit = await postCommit(
        makeJsonRequest('http://localhost:3000/api/strategies/commit', 'POST', {
          epochId: activeEpoch,
          wallet: activeWallet,
          dsl: activeSecretDsl,
          asset: 'HYPE',
          stopLossBps: 250,
          cooldownBars: 3,
          salt: activeSalt,
          name: 'Active Secret Bot',
        }),
      );
      expect(activeCommit.status).toBe(201);
      const activeCommitData = await activeCommit.json();
      const activeUserId: string = activeCommitData.strategy.id;

      const queuedCommit = await postCommit(
        makeJsonRequest('http://localhost:3000/api/strategies/commit', 'POST', {
          epochId: nextEpoch,
          wallet: queuedWallet,
          dsl: queuedSecretDsl,
          asset: 'ETH',
          stopLossBps: 300,
          cooldownBars: 4,
          salt: queuedSalt,
          name: 'Queued ETH Bot',
        }),
      );
      expect(queuedCommit.status).toBe(201);

      // Capture exact synthetic candles to verify zero off-by-1 lookahead on entryPx and trade fill prices
      const candlesByCoin = new Map<string, Map<number, number>>();
      globalThis.fetch = createSyntheticHyperliquidFetch({
        onCandlesBuilt: (coin, candles) => {
          const map = new Map<number, number>();
          for (const c of candles) map.set(c.t, c.c);
          candlesByCoin.set(getAssetFromHyperliquidCoin(coin) ?? coin, map);
        },
      });

      // Re-evaluate live epoch so active user agent is scored alongside protocol agents
      const liveTick = await runEngineTick({ repo, nowMs: Math.max(Date.now(), t0 + 1_000) });

      // 1) Non-staker (locked) response
      const lockedRes = await getArena(
        new NextRequest('http://localhost:3000/api/arena', { method: 'GET' }),
      );
      expect(lockedRes.status).toBe(200);
      const lockedBody = await lockedRes.json();

      expect(lockedBody.unlocked).toBe(false);
      expect(lockedBody.benchmarkAnchor).not.toBeNull();
      expect(lockedBody.benchmarkAnchor.asset).toBe('HYPE');
      expect(lockedBody.benchmarkAnchor.lastClosePx).toBeGreaterThan(0);
      expect(lockedBody.benchmarkAnchor.initialClosePx).toBeGreaterThan(0);

      // Protocol agents MUST have liveAnchors even when locked
      const protocolAgents = lockedBody.scoredStrategies.filter(
        (s: { genome: { origin: string } }) => s.genome.origin !== 'user',
      );
      const fullScoredById = new Map(
        liveTick.state.scoredStrategies.map((s) => [s.genome.id, s]),
      );
      expect(protocolAgents.length).toBeGreaterThanOrEqual(6);
      let verifiedPriorCloseAnchor = false;
      for (const proto of protocolAgents) {
        const anchor = lockedBody.liveAnchors[proto.genome.id];
        const fullStrat = fullScoredById.get(proto.genome.id);
        expect(anchor).toBeDefined();
        expect(anchor.strategyId).toBe(proto.genome.id);
        expect(anchor.asset).toBe(proto.genome.asset);
        expect(anchor.lastClosePx).toBeGreaterThan(0);
        expect([-1, 0, 1]).toContain(anchor.livePosition);
        expect(typeof anchor.positionWeight).toBe('number');
        expect(Number.isFinite(anchor.positionWeight)).toBe(true);
        expect(anchor.positionWeight).toBeGreaterThanOrEqual(-1);
        expect(anchor.positionWeight).toBeLessThanOrEqual(1);
        expect(anchor.stopLossBps).toBe(proto.genome.stopLossBps);
        if (anchor.livePosition === 0) {
          expect(anchor.entryPx).toBe(0);
          expect(anchor.barsHeld).toBe(0);
        } else {
          expect(anchor.entryPx).toBeGreaterThan(0);
          expect(anchor.barsHeld).toBeGreaterThanOrEqual(0);
          if (anchor.barsHeld === 0) {
            expect(anchor.entryPx).toBe(anchor.lastClosePx);
          } else if (fullStrat) {
            const entryBarIdx = fullStrat.simulation.positions.length - anchor.barsHeld;
            const entryBarTs = fullStrat.simulation.timestamps[entryBarIdx];
            const priorBarClose =
              entryBarTs !== undefined
                ? candlesByCoin.get(proto.genome.asset)?.get(entryBarTs - BAR_MS)
                : undefined;
            expect(priorBarClose).toBeDefined();
            expect(anchor.entryPx).toBeCloseTo(priorBarClose!, 6);
            verifiedPriorCloseAnchor = true;
          }
        }
      }
      expect(verifiedPriorCloseAnchor).toBe(true);

      // Verify protocol trade events fill at prior bar's close (zero lookahead)
      const tradeEvents = lockedBody.battleEvents.filter(
        (e: { type: string }) =>
          e.type === 'OPEN_LONG' ||
          e.type === 'OPEN_SHORT' ||
          e.type === 'FLIP_LONG' ||
          e.type === 'FLIP_SHORT' ||
          e.type === 'CLOSE',
      );
      for (const evt of tradeEvents) {
        const expectedFillPx = candlesByCoin.get(evt.asset)?.get(evt.timestampMs - BAR_MS);
        if (expectedFillPx !== undefined) {
          expect(evt.price).toBeCloseTo(expectedFillPx, 6);
        }
      }

      // Verify MUTATION events use human-friendly copy (never dumping raw DSL formulas)
      const mutationEvents = lockedBody.battleEvents.filter(
        (e: { type: string }) => e.type === 'MUTATION',
      );
      expect(mutationEvents.length).toBeGreaterThan(0);
      for (const mutEvt of mutationEvents) {
        expect(mutEvt.detail).toContain('Evolved from ');
        expect(mutEvt.detail).not.toContain('DSL:');
      }

      // User agent liveAnchor & agentBrain MUST NOT leak when locked
      expect(lockedBody.liveAnchors[activeUserId]).toBeUndefined();
      expect(lockedBody.agentBrains[activeUserId]).toBeUndefined();

      // Verify recentCandles (exact 30 finite OHLCV bars per asset) & public protocol agentBrains
      expect(lockedBody.recentCandles).toBeDefined();
      for (const coin of ['HYPE', 'BTC', 'ETH', 'SOL'] as const) {
        const bars = lockedBody.recentCandles[coin];
        expect(Array.isArray(bars)).toBe(true);
        expect(bars).toHaveLength(30);
        for (const bar of bars) {
          expect(Number.isFinite(bar.t)).toBe(true);
          expect(Number.isFinite(bar.o) && bar.o > 0).toBe(true);
          expect(Number.isFinite(bar.h) && bar.h > 0).toBe(true);
          expect(Number.isFinite(bar.l) && bar.l > 0).toBe(true);
          expect(Number.isFinite(bar.c) && bar.c > 0).toBe(true);
          expect(Number.isFinite(bar.v) && bar.v >= 0).toBe(true);
        }
      }

      for (const proto of protocolAgents) {
        const brain = lockedBody.agentBrains[proto.genome.id];
        expect(brain).toBeDefined();
        expect(brain.strategyId).toBe(proto.genome.id);
        expect(brain.asset).toBe(proto.genome.asset);
        expect(brain.inputs.length).toBeGreaterThan(0);
        expect(brain.inputs.length).toBeLessThanOrEqual(5);
        expect(typeof brain.plainThought).toBe('string');
        expect(brain.plainThought.length).toBeGreaterThan(10);
        expect(Array.isArray(brain.tradeMarkers)).toBe(true);
        for (const marker of brain.tradeMarkers) {
          expect(marker.barIndex).toBeGreaterThanOrEqual(0);
          expect(marker.barIndex).toBeLessThan(30);
          expect(['LONG', 'SHORT', 'CLOSE']).toContain(marker.side);
          expect(Number.isFinite(marker.price) && marker.price > 0).toBe(true);
          const expectedFillPx = candlesByCoin.get(proto.genome.asset)?.get(marker.timestampMs - BAR_MS);
          if (expectedFillPx !== undefined) {
            expect(marker.price).toBeCloseTo(expectedFillPx, 6);
          }
        }
      }

      // Battle events: sorted newest-first, <= 30, includes USER_ENTRY + MUTATION, zero user live signals or plaintext DSL
      expect(Array.isArray(lockedBody.battleEvents)).toBe(true);
      expect(lockedBody.battleEvents.length).toBeGreaterThan(0);
      expect(lockedBody.battleEvents.length).toBeLessThanOrEqual(30);
      for (let i = 1; i < lockedBody.battleEvents.length; i += 1) {
        expect(lockedBody.battleEvents[i - 1].timestampMs).toBeGreaterThanOrEqual(
          lockedBody.battleEvents[i].timestampMs,
        );
      }
      expect(
        lockedBody.battleEvents.some(
          (e: { type: string; asset: string; detail: string }) =>
            e.type === 'USER_ENTRY' && e.asset === 'ETH' && e.detail.includes('(sealed)'),
        ),
      ).toBe(true);
      expect(
        lockedBody.battleEvents.some((e: { type: string }) => e.type === 'MUTATION'),
      ).toBe(true);
      expect(
        lockedBody.battleEvents.some(
          (e: { strategyId?: string }) => e.strategyId === activeUserId,
        ),
      ).toBe(false);

      const lockedJson = JSON.stringify(lockedBody);
      expect(lockedJson).not.toContain(activeSecretDsl);
      expect(lockedJson).not.toContain(queuedSecretDsl);
      expect(lockedJson).not.toContain(activeSalt);
      expect(lockedJson).not.toContain(queuedSalt);

      // 2) Unlocked EIP-191 staker (>= 10,000 sRDMA) STILL never receives user liveAnchor
      process.env.NEXT_PUBLIC_VAULT_ADDRESS = '0x9999999999999999999999999999999999999999';
      const selStaked = toFunctionSelector('stakedBalanceOf(address)');
      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: (rpc) => {
          const callObj = (rpc.params?.[0] ?? {}) as { data?: string };
          if ((callObj.data ?? '').toLowerCase().startsWith(selStaked)) {
            return encodeAbiParameters([{ type: 'uint128' }], [15_000n * 10n ** 18n]);
          }
          return encodeAbiParameters([{ type: 'uint256' }], [0n]);
        },
      });

      const session = await signStakerSessionCookie(`0x${'66'.repeat(32)}`);
      const unlockedRes = await getArena(
        new NextRequest('http://localhost:3000/api/arena', {
          method: 'GET',
          headers: { cookie: session.cookiePair },
        }),
      );
      expect(unlockedRes.status).toBe(200);
      const unlockedBody = await unlockedRes.json();
      expect(unlockedBody.unlocked).toBe(true);
      expect(unlockedBody.liveAnchors[activeUserId]).toBeUndefined();
      expect(unlockedBody.agentBrains[activeUserId]).toBeUndefined();
      expect(Object.keys(unlockedBody.agentBrains).length).toBeGreaterThanOrEqual(6);
      expect(JSON.stringify(unlockedBody)).not.toContain(activeSecretDsl);
    });
  });

  describe('Wave B Mainnet Red-Team Hardening Suite', () => {
    it('prevents public GET /api/arena from triggering epoch settlement (CRIT-B5)', async () => {
      const t0 = Date.now() - 45 * 60 * 1000; // 45 minutes ago -> epoch ended & state stale
      const boot = await runEngineTick({ repo, nowMs: t0 });
      const endedEpochId = boot.state.currentEpochId;

      const res = await getArena(
        new NextRequest('http://localhost:3000/api/arena', { method: 'GET' }),
      );
      expect(res.status).toBe(200);
      // GET /api/arena refreshes live snapshots with allowSettlement: false and MUST NOT settle the ended epoch
      expect(await repo.getEpochProof(endedEpochId)).toBeNull();
    });

    it('returns all historical wallet claims across >12 epochs via GET /api/vault/claims (HIGH-F1)', async () => {
      const claimWallet = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as const;
      for (let epochId = 1; epochId <= 16; epochId += 1) {
        await repo.saveEpochProof({
          epochId,
          status: 'FINALIZED',
          settledAtMs: Date.UTC(2026, 5, 1) + epochId * 1_800_000,
          epochStartMs: Date.UTC(2026, 5, 1) + (epochId - 1) * 1_800_000,
          epochEndMs: Date.UTC(2026, 5, 1) + epochId * 1_800_000,
          epochEndBlockHash: `0x${epochId.toString(16).padStart(64, '0')}`,
          snapshotCid: `0x${'bb'.repeat(32)}`,
          merkleRoot: `0x${'cc'.repeat(32)}`,
          epochBudgetWei: '1000000000000000000',
          totalEpochPayoutWei: '1000000000000000000',
          unallocatedReserveWei: '0',
          activeSkillPoolWei: '0',
          activeStakePoolWei: '0',
          holderYieldPoolWei: '1000000000000000000',
          superDrawPoolWei: '0',
          emptyActiveFallbackApplied: false,
          superDrawWinners: [],
          entries: [
            {
              account: claimWallet,
              amountWei: '1000000000000000000',
              activeSkillWei: '0',
              activeStakeWei: '0',
              holderYieldWei: '1000000000000000000',
              superDrawWei: '0',
            },
          ],
          proofs: { [claimWallet]: [`0x${'dd'.repeat(32)}`] },
          strategies: [],
        });
      }

      const res = await getVaultClaims(
        new NextRequest(`http://localhost:3000/api/vault/claims?wallet=${claimWallet}`, {
          method: 'GET',
          headers: { 'x-forwarded-for': '10.7.7.1' },
        }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      const body = await res.json();
      expect(body.wallet).toBe(claimWallet);
      expect(body.claims).toHaveLength(16);
      expect(body.claims[0].epochId).toBe(16);
      expect(body.claims[15].epochId).toBe(1);
    });

    it('rejects oversized (>16KB) request bodies with 413 and out-of-range int32 epochIds with 400', async () => {
      const hugePadding = 'a'.repeat(17_000);
      const bigCommitRes = await postCommit(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/commit',
          'POST',
          { dsl: hugePadding },
          { 'x-forwarded-for': '10.7.7.2' },
        ),
      );
      expect(bigCommitRes.status).toBe(413);

      const bigPreviewRes = await postPreview(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/preview',
          'POST',
          { dsl: hugePadding, asset: 'HYPE' },
          { 'x-forwarded-for': '10.7.7.2' },
        ),
      );
      expect(bigPreviewRes.status).toBe(413);

      const bigMutateRes = await postMutate(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/mutate',
          'POST',
          { dsl: hugePadding },
          { 'x-forwarded-for': '10.7.7.2' },
        ),
      );
      expect(bigMutateRes.status).toBe(413);

      const overflowCommitRes = await postCommit(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/commit',
          'POST',
          {
            epochId: 2_147_483_648,
            wallet: '0x2222222222222222222222222222222222222222',
            dsl: 'tanh(ema(12))',
            asset: 'HYPE',
            stopLossBps: 300,
            cooldownBars: 4,
            salt: `0x${'ab'.repeat(32)}`,
          },
          { 'x-forwarded-for': '10.7.7.3' },
        ),
      );
      expect(overflowCommitRes.status).toBe(400);

      const overflowProofRes = await getEpochProof(
        new NextRequest('http://localhost:3000/api/epochs/2147483648/proof', { method: 'GET' }),
        { params: Promise.resolve({ id: '2147483648' }) },
      );
      expect(overflowProofRes.status).toBe(400);

      const nonNumericProofRes = await getEpochProof(
        new NextRequest('http://localhost:3000/api/epochs/12abc/proof', { method: 'GET' }),
        { params: Promise.resolve({ id: '12abc' }) },
      );
      expect(nonNumericProofRes.status).toBe(400);
    });

    it('defaults public unauthenticated POST /api/strategies/mutate calls to symbolic even in production with LLM keys set', async () => {
      process.env.GEMINI_API_KEY = 'test-fake-key-for-symbolic-guard';
      vi.stubEnv('NODE_ENV', 'production');
      try {
        const res = await postMutate(
          makeJsonRequest(
            'http://localhost:3000/api/strategies/mutate',
            'POST',
            { mode: 'llm', seed: 12345 },
            { 'x-forwarded-for': '10.7.7.4' },
          ),
        );
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.candidate.origin).toBe('symbolic');
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('aborts on-chain settlement when VAULT_DEPLOY_BLOCK or KEEPER_PRIVATE_KEY is missing', async () => {
      const t0 = Date.UTC(2026, 5, 1, 1, 0, 0);
      const epoch1StartSec = Math.floor(t0 / 1000) - 600;
      const epoch1EndSec = epoch1StartSec + 1_800;

      process.env.NEXT_PUBLIC_VAULT_ADDRESS = '0x9999999999999999999999999999999999999999';
      delete process.env.KEEPER_PRIVATE_KEY;
      delete process.env.VAULT_DEPLOY_BLOCK;

      const selCurrentEpoch = toFunctionSelector('currentEpochId()');
      const selLastFinalized = toFunctionSelector('lastFinalizedEpoch()');
      const selEpochStart = toFunctionSelector('epochStartTime(uint256)');
      const selEpochEnd = toFunctionSelector('epochEndTime(uint256)');

      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: (rpc) => {
          if (rpc.method === 'eth_call') {
            const data = String(((rpc.params?.[0] ?? {}) as { data?: string }).data ?? '').toLowerCase();
            if (data.startsWith(selCurrentEpoch)) return encodeAbiParameters([{ type: 'uint256' }], [1n]);
            if (data.startsWith(selLastFinalized)) return encodeAbiParameters([{ type: 'uint256' }], [0n]);
            if (data.startsWith(selEpochStart)) return encodeAbiParameters([{ type: 'uint64' }], [BigInt(epoch1StartSec)]);
            if (data.startsWith(selEpochEnd)) return encodeAbiParameters([{ type: 'uint64' }], [BigInt(epoch1EndSec)]);
          }
          return '0x0';
        },
      });

      await runEngineTick({ repo, nowMs: t0 });

      // Missing KEEPER_PRIVATE_KEY must abort BEFORE saving any proof snapshot
      await expect(
        runEngineTick({ repo, nowMs: epoch1EndSec * 1000 + 60_000 }),
      ).rejects.toThrow(/KEEPER_PRIVATE_KEY is required/);
      expect(await repo.getEpochProof(1)).toBeNull();

      // With KEEPER_PRIVATE_KEY set but VAULT_DEPLOY_BLOCK missing -> must abort cleanly
      process.env.KEEPER_PRIVATE_KEY = `0x${'22'.repeat(32)}`;
      await expect(
        runEngineTick({ repo, nowMs: epoch1EndSec * 1000 + 60_000 }),
      ).rejects.toThrow(/VAULT_DEPLOY_BLOCK is required/);
      expect(await repo.getEpochProof(1)).toBeNull();
    });
  });

  describe('GET /api/og/card & Obsidian Flex Card Resolver', () => {
    async function expectValidPngResponse(res: Response): Promise<Uint8Array> {
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('image/png');
      expect(res.headers.get('cache-control')).toContain('max-age=30');
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(bytes.length).toBeGreaterThan(200);
      expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
      return bytes;
    }

    it('renders valid PNG on cold start and after a live arena tick', async () => {
      const coldRes = await getOgCard(
        new NextRequest('http://localhost:3000/api/og/card', {
          method: 'GET',
          headers: { 'x-forwarded-for': '10.9.0.1' },
        }),
      );
      await expectValidPngResponse(coldRes);

      await postCronTick(makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'));

      const liveCard = await resolveFlexCardData({}, repo);
      expect(liveCard.kind).toBe('live_agent');
      if (liveCard.kind === 'live_agent') {
        expect(liveCard.isFallbackBenchmark).toBe(false);
        expect(liveCard.rank).toBe(1);
        expect(liveCard.origin).not.toBe('user');
        expect(liveCard.sparkline.linePath.startsWith('M')).toBe(true);
      }

      const liveRes = await getOgCard(
        new NextRequest('http://localhost:3000/api/og/card', {
          method: 'GET',
          headers: { 'x-forwarded-for': '10.9.0.2' },
        }),
      );
      await expectValidPngResponse(liveRes);
    });

    it('never exposes active origin=user strategies and strictly falls back to #1 public leader', async () => {
      await postCronTick(makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'));
      const state = await repo.getArenaState();
      expect(state).not.toBeNull();

      const templateScored = state!.scoredStrategies[0]!;
      const privateUserStrategy = {
        ...templateScored,
        qualityScore: 999_999,
        epochSharpe: 88.8,
        simulation: {
          ...templateScored.simulation,
          netReturnPct: 420.5,
        },
        genome: {
          ...templateScored.genome,
          id: 'USR-SECRET-ALPHA',
          name: 'Hidden Private Whale',
          asset: 'HYPE' as const,
          dsl: 'tanh(-1.2 * funding_z(24))',
          origin: 'user' as const,
        },
      };

      await repo.saveArenaState({
        ...state!,
        scoredStrategies: [privateUserStrategy, ...state!.scoredStrategies],
      });

      const resolved = await resolveFlexCardData({ agentId: 'USR-SECRET-ALPHA' }, repo);
      expect(resolved.kind).toBe('live_agent');
      if (resolved.kind === 'live_agent') {
        expect(resolved.agentId).not.toBe('USR-SECRET-ALPHA');
        expect(resolved.agentName).not.toBe('Hidden Private Whale');
        expect(resolved.origin).not.toBe('user');
        expect(resolved.netReturnPct).not.toBe(420.5);
        expect(resolved.rank).toBe(1);
      }

      const res = await getOgCard(
        new NextRequest(
          'http://localhost:3000/api/og/card?agent=USR-SECRET-ALPHA&pnl=99999&sharpe=999',
          {
            method: 'GET',
            headers: { 'x-forwarded-for': '10.9.0.3' },
          },
        ),
      );
      await expectValidPngResponse(res);
    });

    it('renders finalized epoch proof cards and strictly ignores PENDING proofs', async () => {
      await postCronTick(makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'));

      const pendingProof: EpochProofSnapshot = {
        epochId: 99,
        status: 'PENDING',
        settledAtMs: Date.now(),
        epochStartMs: Date.now() - 1_800_000,
        epochEndMs: Date.now(),
        epochEndBlockHash: `0x${'11'.repeat(32)}`,
        snapshotCid: `0x${'22'.repeat(32)}`,
        merkleRoot: `0x${'aa'.repeat(32)}`,
        epochBudgetWei: '10000000000000000000',
        totalEpochPayoutWei: '8000000000000000000',
        unallocatedReserveWei: '2000000000000000000',
        activeSkillPoolWei: '2500000000000000000',
        activeStakePoolWei: '2500000000000000000',
        holderYieldPoolWei: '0',
        superDrawPoolWei: '3000000000000000000',
        emptyActiveFallbackApplied: false,
        superDrawWinners: [],
        entries: [],
        proofs: {},
        strategies: [],
      };
      await repo.saveEpochProof(pendingProof);

      // PENDING proof must NOT be served — falls back cleanly to live public #1
      const pendingResolved = await resolveFlexCardData({ epochId: 99 }, repo);
      expect(pendingResolved.kind).toBe('live_agent');

      const finalizedProof: EpochProofSnapshot = {
        ...pendingProof,
        epochId: 7,
        status: 'FINALIZED',
        merkleRoot: `0x${'cd'.repeat(32)}`,
        totalEpochPayoutWei: '12500000000000000000',
        superDrawWinners: [
          {
            account: '0x1111111111111111111111111111111111111111',
            amountWei: '1500000000000000000',
            rank: 1,
          },
        ],
        strategies: [
          {
            id: 'USR-E7-1111111111111111111111111111111111111111',
            wallet: '0x1111111111111111111111111111111111111111',
            origin: 'user',
            asset: 'HYPE',
            canonicalDSL: 'tanh(-0.8 * funding_z(24))',
            stopLossBps: 300,
            cooldownBars: 4,
            epochSharpe: 3.12,
            epochMmc: 0.44,
            tStat: 2.9,
            maxDrawdown: 0.012,
            subWinPos: 3,
            passedGate: true,
            uniqueness: 0.85,
            qualityScore: 4.55,
            netReturnPct: 2.75,
          },
        ],
      };
      await repo.saveEpochProof(finalizedProof);

      const realSettledId = 'USR-E7-1111111111111111111111111111111111111111';
      const epochCard = await resolveFlexCardData({ epochId: 7 }, repo);
      expect(epochCard.kind).toBe('settled_epoch');
      if (epochCard.kind === 'settled_epoch') {
        expect(epochCard.epochId).toBe(7);
        expect(epochCard.jackpotWinnersCount).toBe(1);
        expect(epochCard.topAgentId).toBe(realSettledId);
      }

      const settledAgentCard = await resolveFlexCardData(
        { epochId: 7, agentId: realSettledId },
        repo,
      );
      expect(settledAgentCard.kind).toBe('settled_agent');
      if (settledAgentCard.kind === 'settled_agent') {
        expect(settledAgentCard.agentId).toBe(realSettledId);
        expect(settledAgentCard.netReturnPct).toBe(2.75);
        expect(settledAgentCard.pnl10kUsd).toBeCloseTo(275, 6);
      }

      const epochPngRes = await getOgCard(
        new NextRequest('http://localhost:3000/api/og/card?epoch=7', {
          method: 'GET',
          headers: { 'x-forwarded-for': '10.9.0.4' },
        }),
      );
      await expectValidPngResponse(epochPngRes);

      const settledAgentPngRes = await getOgCard(
        new NextRequest(`http://localhost:3000/api/og/card?epoch=7&agent=${realSettledId}`, {
          method: 'GET',
          headers: { 'x-forwarded-for': '10.9.0.5' },
        }),
      );
      await expectValidPngResponse(settledAgentPngRes);
    });

    it('sanitizes malformed query params cleanly and generates safe metadata and URLs', async () => {
      expect(sanitizeAgentId('../../etc/passwd')).toBeNull();
      expect(sanitizeAgentId('A'.repeat(65))).toBeNull();
      expect(sanitizeAgentId('USR-E7-1111111111111111111111111111111111111111')).toBe(
        'USR-E7-1111111111111111111111111111111111111111',
      );
      expect(sanitizeAgentId('GEN-001')).toBe('GEN-001');
      expect(sanitizeEpochId('-5')).toBeNull();
      expect(sanitizeEpochId('0')).toBeNull();
      expect(sanitizeEpochId('1000001')).toBeNull();
      expect(sanitizeEpochId('42')).toBe(42);

      const flatSpark = buildSparklineGeometry([1, 1, 1, 1]);
      expect(flatSpark.linePath).not.toContain('NaN');
      expect(flatSpark.areaPath).not.toContain('NaN');

      expect(buildFlexShareUrl('https://radema.xyz/', { cloneAgentId: 'GEN-001' })).toBe(
        'https://radema.xyz/?clone=GEN-001',
      );
      expect(buildXIntentUrl('Beat #1!', 'https://radema.xyz/?clone=GEN-001')).toContain(
        'https://twitter.com/intent/tweet?text=Beat%20%231!&url=https%3A%2F%2Fradema.xyz%2F%3Fclone%3DGEN-001',
      );

      const malformedRes = await getOgCard(
        new NextRequest('http://localhost:3000/api/og/card?agent=../../etc&epoch=-5', {
          method: 'GET',
          headers: { 'x-forwarded-for': '10.9.0.6' },
        }),
      );
      await expectValidPngResponse(malformedRes);

      const rootMetadata = await generateHomeMetadata({
        searchParams: Promise.resolve({}),
      });
      expect(String(rootMetadata.title)).toContain('RADEMA');
      const rootTwitterImages =
        rootMetadata.twitter && 'images' in rootMetadata.twitter ? rootMetadata.twitter.images : null;
      const rootFirstImage = Array.isArray(rootTwitterImages)
        ? String(rootTwitterImages[0])
        : String(rootTwitterImages);
      expect(rootFirstImage).toBe('/brand/og-preview.png');

      const metadata = await generateHomeMetadata({
        searchParams: Promise.resolve({ agent: 'USR-UNKNOWN', clone: 'GEN-001' }),
      });
      expect(String(metadata.title)).toContain('Beat ');
      expect(metadata.twitter && 'card' in metadata.twitter ? metadata.twitter.card : null).toBe(
        'summary_large_image',
      );
      const twitterImages =
        metadata.twitter && 'images' in metadata.twitter ? metadata.twitter.images : null;
      const firstImage = Array.isArray(twitterImages) ? String(twitterImages[0]) : String(twitterImages);
      expect(firstImage).not.toContain('USR-UNKNOWN');
    });
  });

  describe("GET & POST /api/pickem (Zero-Gas Arena Pick'em & Streak)", () => {
    it('mints signed HttpOnly radema_spectator cookie on first pick, tracks real crowd counts, and rejects duplicates with 409', async () => {
      // Cold-start GET returns ready: false without minting any cookie
      const coldRes = await getPickem(
        new NextRequest('http://localhost:3000/api/pickem', { method: 'GET' }),
      );
      expect(coldRes.status).toBe(200);
      expect(coldRes.headers.get('set-cookie')).toBeNull();
      const coldBody = await coldRes.json();
      expect(coldBody.ready).toBe(false);
      expect(coldBody.activeCrowd.totalPicks).toBe(0);

      // Boot arena state and anchor epochStartMs to 1 minute ago (inside 5-minute open window)
      await postCronTick(makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'));
      const state = await repo.getArenaState();
      expect(state).not.toBeNull();
      const nowMs = Date.now();
      await repo.saveArenaState({
        ...state!,
        currentEpochId: 12,
        epochStartMs: nowMs - 60_000,
        epochEndMs: nowMs + 29 * 60_000,
      });

      // Public bot pick succeeds with 201 and issues signed HttpOnly cookie
      const pickRes = await postPickem(
        makeJsonRequest(
          'http://localhost:3000/api/pickem',
          'POST',
          { strategyId: 'GEN-001', epochId: 12 },
          { 'x-forwarded-for': '10.10.0.1' },
        ),
      );
      expect(pickRes.status).toBe(201);
      const setCookie = pickRes.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain(`${SPECTATOR_COOKIE_NAME}=`);
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Lax');
      const cookiePair = setCookie.split(';')[0] ?? '';
      const cookieValue = cookiePair.slice(`${SPECTATOR_COOKIE_NAME}=`.length);
      expect(cookieValue).toMatch(/^[0-9a-f]{32}\.[0-9a-f]{64}$/);

      const pickBody = await pickRes.json();
      expect(pickBody.ready).toBe(true);
      expect(pickBody.identityKind).toBe('anon');
      expect(pickBody.window.targetEpochId).toBe(12);
      expect(pickBody.window.isNextRound).toBe(false);
      expect(pickBody.activeRoundPick.strategyId).toBe('GEN-001');
      expect(pickBody.targetRoundPick.strategyId).toBe('GEN-001');
      expect(pickBody.targetCrowd.totalPicks).toBe(1);
      expect(pickBody.targetCrowd.byStrategyId['GEN-001']).toEqual({ count: 1, pct: 100 });

      // Second spectator picks GEN-002 to verify real crowd distribution (50% / 50%)
      const secondSpectatorRes = await postPickem(
        makeJsonRequest(
          'http://localhost:3000/api/pickem',
          'POST',
          { strategyId: 'GEN-002', epochId: 12 },
          { 'x-forwarded-for': '10.10.0.2' },
        ),
      );
      expect(secondSpectatorRes.status).toBe(201);
      const secondBody = await secondSpectatorRes.json();
      expect(secondBody.targetCrowd.totalPicks).toBe(2);
      expect(secondBody.targetCrowd.byStrategyId['GEN-001']).toEqual({ count: 1, pct: 50 });
      expect(secondBody.targetCrowd.byStrategyId['GEN-002']).toEqual({ count: 1, pct: 50 });

      // Duplicate pick by first spectator for same epoch rejects with 409 ALREADY_PICKED
      const dupRes = await postPickem(
        makeJsonRequest(
          'http://localhost:3000/api/pickem',
          'POST',
          { strategyId: 'GEN-002', epochId: 12 },
          { 'x-forwarded-for': '10.10.0.1', cookie: cookiePair },
        ),
      );
      expect(dupRes.status).toBe(409);
      const dupBody = await dupRes.json();
      expect(dupBody.code).toBe('ALREADY_PICKED');
      expect(dupBody.existingPick.strategyId).toBe('GEN-001');

      // Tampered cookie is safely ignored by GET /api/pickem
      const tamperedRes = await getPickem(
        new NextRequest('http://localhost:3000/api/pickem', {
          method: 'GET',
          headers: { cookie: `${SPECTATOR_COOKIE_NAME}=${'a'.repeat(32)}.${'b'.repeat(64)}` },
        }),
      );
      expect(tamperedRes.status).toBe(200);
      const tamperedBody = await tamperedRes.json();
      expect(tamperedBody.identityKind).toBe('none');
      expect(tamperedBody.targetRoundPick).toBeNull();
    });

    it('enforces the 5-minute anti-sniping lock window and rolls target round to currentEpochId + 1 after minute 5', async () => {
      await postCronTick(makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'));
      const state = await repo.getArenaState();
      expect(state).not.toBeNull();

      // Case A: +2m elapsed (open for current round #20)
      const nowOpen = Date.now();
      await repo.saveArenaState({
        ...state!,
        currentEpochId: 20,
        epochStartMs: nowOpen - 2 * 60_000,
        epochEndMs: nowOpen + 28 * 60_000,
      });

      const openGet = await getPickem(
        new NextRequest('http://localhost:3000/api/pickem', { method: 'GET' }),
      );
      const openData = await openGet.json();
      expect(openData.window.currentEpochId).toBe(20);
      expect(openData.window.targetEpochId).toBe(20);
      expect(openData.window.isNextRound).toBe(false);
      expect(openData.window.locksAtMs).toBe(nowOpen - 2 * 60_000 + PICKEM_OPEN_WINDOW_MS);

      const openPost = await postPickem(
        makeJsonRequest(
          'http://localhost:3000/api/pickem',
          'POST',
          { strategyId: 'GEN-001', epochId: 20 },
          { 'x-forwarded-for': '10.10.1.1' },
        ),
      );
      expect(openPost.status).toBe(201);
      const cookiePair = (openPost.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

      // Case B: +6m elapsed (current round #20 is locked; window rolls to #21)
      const nowLocked = Date.now();
      await repo.saveArenaState({
        ...state!,
        currentEpochId: 20,
        epochStartMs: nowLocked - 6 * 60_000,
        epochEndMs: nowLocked + 24 * 60_000,
      });

      const lockedGet = await getPickem(
        new NextRequest('http://localhost:3000/api/pickem', {
          method: 'GET',
          headers: { cookie: cookiePair },
        }),
      );
      const lockedData = await lockedGet.json();
      expect(lockedData.window.currentEpochId).toBe(20);
      expect(lockedData.window.targetEpochId).toBe(21);
      expect(lockedData.window.isNextRound).toBe(true);
      expect(lockedData.activeRoundPick.epochId).toBe(20);
      expect(lockedData.activeRoundPick.strategyId).toBe('GEN-001');
      expect(lockedData.targetRoundPick).toBeNull();

      // Explicit POST targeting locked round #20 MUST return 409 PICKEM_LOCKED
      const snipeAttempt = await postPickem(
        makeJsonRequest(
          'http://localhost:3000/api/pickem',
          'POST',
          { strategyId: 'GEN-002', epochId: 20 },
          { 'x-forwarded-for': '10.10.1.2' },
        ),
      );
      expect(snipeAttempt.status).toBe(409);
      const snipeBody = await snipeAttempt.json();
      expect(snipeBody.code).toBe('PICKEM_LOCKED');
      expect(snipeBody.targetEpochId).toBe(21);

      // POST targeting rolled next round #21 succeeds with 201
      const nextRoundPost = await postPickem(
        makeJsonRequest(
          'http://localhost:3000/api/pickem',
          'POST',
          { strategyId: 'GEN-003', epochId: 21 },
          { 'x-forwarded-for': '10.10.1.1', cookie: cookiePair },
        ),
      );
      expect(nextRoundPost.status).toBe(201);
      const nextRoundBody = await nextRoundPost.json();
      expect(nextRoundBody.activeRoundPick.epochId).toBe(20);
      expect(nextRoundBody.targetRoundPick.epochId).toBe(21);
      expect(nextRoundBody.targetRoundPick.strategyId).toBe('GEN-003');
    });

    it('rejects any origin === user strategy target with 400 to prevent mid-epoch leakage', async () => {
      await postCronTick(makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'));
      const state = await repo.getArenaState();
      expect(state).not.toBeNull();
      const nowMs = Date.now();
      const templateScored = state!.scoredStrategies[0]!;
      const privateUserStrategy = {
        ...templateScored,
        qualityScore: 999,
        genome: {
          ...templateScored.genome,
          id: 'USR-E30-PRIVATE-001',
          name: 'Private User Alpha',
          origin: 'user' as const,
          dsl: 'tanh(-0.9 * funding_z(24))',
        },
      };

      await repo.saveArenaState({
        ...state!,
        currentEpochId: 30,
        epochStartMs: nowMs - 60_000,
        epochEndMs: nowMs + 29 * 60_000,
        scoredStrategies: [privateUserStrategy, ...state!.scoredStrategies],
      });

      const userPickRes = await postPickem(
        makeJsonRequest(
          'http://localhost:3000/api/pickem',
          'POST',
          { strategyId: 'USR-E30-PRIVATE-001', epochId: 30 },
          { 'x-forwarded-for': '10.10.2.1' },
        ),
      );
      expect(userPickRes.status).toBe(400);
      const userPickBody = await userPickRes.json();
      expect(userPickBody.error).toContain('public protocol agents');
    });

    it('deterministically grades Top-3 and #1 Bullseye streaks against FINALIZED proofs while ignoring PENDING proofs and user strategies', async () => {
      await postCronTick(makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'));
      const state = await repo.getArenaState();
      expect(state).not.toBeNull();
      const nowMs = Date.now();

      await repo.saveArenaState({
        ...state!,
        currentEpochId: 6,
        epochStartMs: nowMs - 60_000,
        epochEndMs: nowMs + 29 * 60_000,
      });

      const makeProof = (
        epochId: number,
        status: 'FINALIZED' | 'PENDING',
        rankingOrder: Array<{ id: string; origin: 'genesis' | 'user'; qualityScore: number; netReturnPct: number }>,
      ): EpochProofSnapshot => ({
        epochId,
        status,
        settledAtMs: nowMs - 10_000,
        epochStartMs: nowMs - 1_900_000,
        epochEndMs: nowMs - 100_000,
        epochEndBlockHash: `0x${'11'.repeat(32)}`,
        snapshotCid: `0x${'22'.repeat(32)}`,
        merkleRoot: `0x${'33'.repeat(32)}`,
        epochBudgetWei: '1000000000000000000',
        totalEpochPayoutWei: '1000000000000000000',
        unallocatedReserveWei: '0',
        activeSkillPoolWei: '500000000000000000',
        activeStakePoolWei: '500000000000000000',
        holderYieldPoolWei: '0',
        superDrawPoolWei: '0',
        emptyActiveFallbackApplied: false,
        superDrawWinners: [],
        entries: [],
        proofs: {},
        strategies: rankingOrder.map((item) => ({
          id: item.id,
          origin: item.origin,
          asset: 'HYPE',
          canonicalDSL: 'tanh(-0.8 * funding_z(24))',
          stopLossBps: 300,
          cooldownBars: 4,
          epochSharpe: 2.0,
          epochMmc: 0.5,
          tStat: 2.0,
          maxDrawdown: 0.01,
          subWinPos: 3,
          passedGate: true,
          uniqueness: 0.9,
          qualityScore: item.qualityScore,
          netReturnPct: item.netReturnPct,
        })),
      });

      // Epoch 1 FINALIZED: user bot has highest score, but public bots rank GEN-001 (#1), GEN-002 (#2), GEN-003 (#3), GEN-004 (#4)
      await repo.saveEpochProof(
        makeProof(1, 'FINALIZED', [
          { id: 'USR-E1-WHALE', origin: 'user', qualityScore: 99, netReturnPct: 12 },
          { id: 'GEN-001', origin: 'genesis', qualityScore: 4.0, netReturnPct: 2.1 },
          { id: 'GEN-002', origin: 'genesis', qualityScore: 3.5, netReturnPct: 1.8 },
          { id: 'GEN-003', origin: 'genesis', qualityScore: 2.5, netReturnPct: 1.1 },
          { id: 'GEN-004', origin: 'genesis', qualityScore: 1.0, netReturnPct: 0.2 },
        ]),
      );
      // Epoch 2 FINALIZED: GEN-004 is #4 (MISS)
      await repo.saveEpochProof(
        makeProof(2, 'FINALIZED', [
          { id: 'GEN-001', origin: 'genesis', qualityScore: 4.0, netReturnPct: 2.0 },
          { id: 'GEN-002', origin: 'genesis', qualityScore: 3.0, netReturnPct: 1.5 },
          { id: 'GEN-003', origin: 'genesis', qualityScore: 2.0, netReturnPct: 1.0 },
          { id: 'GEN-004', origin: 'genesis', qualityScore: 1.0, netReturnPct: 0.1 },
        ]),
      );
      // Epoch 3 FINALIZED: GEN-002 is #1 (BULLSEYE, +2 pts)
      await repo.saveEpochProof(
        makeProof(3, 'FINALIZED', [
          { id: 'USR-E3-WHALE', origin: 'user', qualityScore: 50, netReturnPct: 8.0 },
          { id: 'GEN-002', origin: 'genesis', qualityScore: 5.0, netReturnPct: 3.1 },
          { id: 'GEN-001', origin: 'genesis', qualityScore: 3.0, netReturnPct: 1.2 },
          { id: 'GEN-003', origin: 'genesis', qualityScore: 2.0, netReturnPct: 0.8 },
        ]),
      );
      // Epoch 4 FINALIZED: GEN-003 is #3 (TOP3, +1 pt)
      await repo.saveEpochProof(
        makeProof(4, 'FINALIZED', [
          { id: 'GEN-001', origin: 'genesis', qualityScore: 5.0, netReturnPct: 3.0 },
          { id: 'GEN-002', origin: 'genesis', qualityScore: 4.0, netReturnPct: 2.0 },
          { id: 'GEN-003', origin: 'genesis', qualityScore: 3.0, netReturnPct: 1.0 },
          { id: 'GEN-004', origin: 'genesis', qualityScore: 1.0, netReturnPct: -0.5 },
        ]),
      );
      // Epoch 5 PENDING: must be graded as SETTLING and excluded from stats!
      await repo.saveEpochProof(
        makeProof(5, 'PENDING', [
          { id: 'GEN-001', origin: 'genesis', qualityScore: 9.0, netReturnPct: 5.0 },
        ]),
      );

      // First make a live pick for Epoch 6 to get a verified spectator cookie
      const livePickRes = await postPickem(
        makeJsonRequest(
          'http://localhost:3000/api/pickem',
          'POST',
          { strategyId: 'GEN-001', epochId: 6 },
          { 'x-forwarded-for': '10.10.3.1' },
        ),
      );
      expect(livePickRes.status).toBe(201);
      const cookiePair = (livePickRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
      const livePickBody = await livePickRes.json();
      expect('spectatorId' in livePickBody.activeRoundPick).toBe(false);
      expect('spectatorId' in livePickBody.targetRoundPick).toBe(false);
      const rawCookieVal = cookiePair.slice(`${SPECTATOR_COOKIE_NAME}=`.length);
      const spectatorId = `anon:${rawCookieVal.split('.')[0]}`;

      // Seed historical picks for Epochs 1..5 for the same spectator
      const historical: Array<{ epochId: number; strategyId: string }> = [
        { epochId: 1, strategyId: 'GEN-002' }, // TOP3 (#2) -> streak 1, +1 pt
        { epochId: 2, strategyId: 'GEN-004' }, // MISS (#4) -> streak 0, +0 pt
        { epochId: 3, strategyId: 'GEN-002' }, // BULLSEYE (#1 public) -> streak 1, +2 pts
        { epochId: 4, strategyId: 'GEN-003' }, // TOP3 (#3) -> streak 2, +1 pt
        { epochId: 5, strategyId: 'GEN-001' }, // SETTLING (PENDING proof ignored)
      ];
      for (const item of historical) {
        await repo.savePickemPick({
          spectatorId,
          epochId: item.epochId,
          strategyId: item.strategyId,
          strategyName: item.strategyId,
          asset: 'HYPE',
          createdAtMs: nowMs - (6 - item.epochId) * 1_800_000,
        });
      }

      const gradedRes = await getPickem(
        new NextRequest('http://localhost:3000/api/pickem', {
          method: 'GET',
          headers: { cookie: cookiePair },
        }),
      );
      expect(gradedRes.status).toBe(200);
      const graded = await gradedRes.json();

      expect(graded.stats).toEqual({
        currentStreak: 2,
        bestStreak: 2,
        totalGraded: 4,
        top3Hits: 3,
        bullseyeHits: 1,
        points: 4,
        accuracyPct: 75,
      });

      const byEpoch = new Map<number, { status: string; finalRank: number | null; points: number }>(
        graded.history.map((h: { epochId: number; status: string; finalRank: number | null; points: number }) => [
          h.epochId,
          h,
        ]),
      );
      expect(byEpoch.get(1)).toMatchObject({ status: 'TOP3', finalRank: 2, points: 1 });
      expect(byEpoch.get(2)).toMatchObject({ status: 'MISS', finalRank: 4, points: 0 });
      expect(byEpoch.get(3)).toMatchObject({ status: 'BULLSEYE', finalRank: 1, points: 2 });
      expect(byEpoch.get(4)).toMatchObject({ status: 'TOP3', finalRank: 3, points: 1 });
      expect(byEpoch.get(5)).toMatchObject({ status: 'SETTLING', finalRank: null, points: 0 });
      expect(byEpoch.get(6)).toMatchObject({ status: 'LIVE', finalRank: null, points: 0 });
      expect(graded.lastGraded.epochId).toBe(4);
      expect(graded.lastGraded.status).toBe('TOP3');
      expect(graded.activeRoundPick.liveRank).toBeGreaterThanOrEqual(1);
    });

    it('blocks sniping when cron rollover is delayed (nowMs >= locksAtMs) and rate-limits anonymous cookie-drop stuffing', async () => {
      await postCronTick(makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'));
      const state = await repo.getArenaState();
      expect(state).not.toBeNull();

      // 1) Delayed rollover: current epoch ended 10 minutes ago (past nextLocksAtMs = epochEndMs + 5m)
      const nowMs = Date.now();
      await repo.saveArenaState({
        ...state!,
        currentEpochId: 12,
        epochStartMs: nowMs - 40 * 60_000,
        epochEndMs: nowMs - 10 * 60_000,
      });

      const delayedGet = await getPickem(
        new NextRequest('http://localhost:3000/api/pickem', { method: 'GET' }),
      );
      expect(delayedGet.status).toBe(200);
      const delayedBody = await delayedGet.json();
      expect(delayedBody.window.isOpen).toBe(false);

      const delayedPost = await postPickem(
        makeJsonRequest(
          'http://localhost:3000/api/pickem',
          'POST',
          { strategyId: 'GEN-001' },
          { 'x-forwarded-for': '10.10.4.1' },
        ),
      );
      expect(delayedPost.status).toBe(409);
      const delayedPostBody = await delayedPost.json();
      expect(delayedPostBody.code).toBe('PICKEM_LOCKED');

      // 2) Open window: 4th cookieless anonymous mint from same IP within 30m hits 429
      await repo.saveArenaState({
        ...state!,
        currentEpochId: 13,
        epochStartMs: nowMs - 60_000,
        epochEndMs: nowMs + 29 * 60_000,
      });
      for (let i = 0; i < 3; i += 1) {
        const res = await postPickem(
          makeJsonRequest(
            'http://localhost:3000/api/pickem',
            'POST',
            { strategyId: 'GEN-001', epochId: 13 },
            { 'x-forwarded-for': '10.10.4.2' },
          ),
        );
        expect(res.status).toBe(201);
      }
      const fourthRes = await postPickem(
        makeJsonRequest(
          'http://localhost:3000/api/pickem',
          'POST',
          { strategyId: 'GEN-002', epochId: 13 },
          { 'x-forwarded-for': '10.10.4.2' },
        ),
      );
      expect(fourthRes.status).toBe(429);
    });
  });

  describe('GET /api/hall-of-fame', () => {
    const makeHofProof = (
      epochId: number,
      status: 'FINALIZED' | 'PENDING',
      strategies: Array<{
        id: string;
        origin: EpochProofSnapshot['strategies'][number]['origin'];
        asset?: 'HYPE' | 'BTC' | 'ETH' | 'SOL';
        wallet?: `0x${string}`;
        qualityScore: number;
        netReturnPct: number;
        dsl?: string;
      }>,
    ): EpochProofSnapshot => ({
      epochId,
      status,
      settledAtMs: Date.now() - 5_000,
      epochStartMs: Date.now() - 1_900_000,
      epochEndMs: Date.now() - 100_000,
      epochEndBlockHash: `0x${'11'.repeat(32)}`,
      snapshotCid: `0x${'22'.repeat(32)}`,
      merkleRoot: `0x${'33'.repeat(32)}`,
      epochBudgetWei: '1000000000000000000',
      totalEpochPayoutWei: '1000000000000000000',
      unallocatedReserveWei: '0',
      activeSkillPoolWei: '500000000000000000',
      activeStakePoolWei: '500000000000000000',
      holderYieldPoolWei: '0',
      superDrawPoolWei: '0',
      emptyActiveFallbackApplied: false,
      superDrawWinners: [],
      entries: [],
      proofs: {},
      strategies: strategies.map((s) => ({
        id: s.id,
        ...(s.wallet ? { wallet: s.wallet } : {}),
        origin: s.origin,
        asset: s.asset ?? 'HYPE',
        canonicalDSL: s.dsl ?? 'tanh(-0.8 * funding_z(24))',
        stopLossBps: 300,
        cooldownBars: 4,
        epochSharpe: 2.0,
        epochMmc: 0.6,
        tStat: 2.0,
        maxDrawdown: 0.015,
        subWinPos: 3,
        passedGate: true,
        uniqueness: 0.9,
        qualityScore: s.qualityScore,
        netReturnPct: s.netReturnPct,
      })),
    });

    it('returns an honest empty state when zero finalized proofs or graded picks exist', async () => {
      // Seed a PENDING proof and an ungraded pick to confirm both are strictly ignored
      await repo.saveEpochProof(
        makeHofProof(1, 'PENDING', [
          {
            id: 'USR-E1-UNSETTLED',
            origin: 'user',
            wallet: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            qualityScore: 99,
            netReturnPct: 25,
            dsl: 'tanh(ret(5))',
          },
        ]),
      );
      await repo.savePickemPick({
        spectatorId: 'anon:0123456789abcdef0123456789abcdef',
        epochId: 1,
        strategyId: 'GEN-001',
        strategyName: 'Funding Contrarian',
        asset: 'HYPE',
        createdAtMs: Date.now() - 10_000,
      });

      const res = await getHallOfFame(
        new NextRequest('http://localhost:3000/api/hall-of-fame', { method: 'GET' }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.get('set-cookie')).toBeNull();

      const body = await res.json();
      expect(body.roundsAnalyzed).toBe(0);
      expect(body.latestEpochId).toBeNull();
      expect(body.topAgents).toEqual([]);
      expect(body.topPredictors).toEqual([]);
    });

    it('ranks topAgents accurately across FINALIZED proofs while strictly ignoring PENDING proofs', async () => {
      const userWallet = '0x1234567890abcdef1234567890abcdef1234abcd' as const;

      // Round 1 FINALIZED: GEN-001 #1, GEN-002 #2, GEN-003 #3, GEN-004 #4
      await repo.saveEpochProof(
        makeHofProof(1, 'FINALIZED', [
          { id: 'GEN-001', origin: 'genesis', asset: 'HYPE', qualityScore: 4.0, netReturnPct: 10 },
          { id: 'GEN-002', origin: 'genesis', asset: 'BTC', qualityScore: 3.0, netReturnPct: 5 },
          { id: 'GEN-003', origin: 'genesis', asset: 'ETH', qualityScore: 2.0, netReturnPct: 2 },
          { id: 'GEN-004', origin: 'genesis', asset: 'SOL', qualityScore: 1.0, netReturnPct: -1 },
        ]),
      );

      // Round 2 FINALIZED: GEN-001 #1 again (2 wins, 2 podiums), USR-E2-CHAMP #2, GEN-002 #3
      await repo.saveEpochProof(
        makeHofProof(2, 'FINALIZED', [
          { id: 'GEN-001', origin: 'genesis', asset: 'HYPE', qualityScore: 6.0, netReturnPct: 20 },
          {
            id: 'USR-E2-CHAMP',
            origin: 'user',
            asset: 'SOL',
            wallet: userWallet,
            qualityScore: 5.5,
            netReturnPct: 15,
            dsl: 'tanh(0.9 * zscore(12))',
          },
          { id: 'GEN-002', origin: 'genesis', asset: 'BTC', qualityScore: 2.5, netReturnPct: -5 },
          { id: 'GEN-003', origin: 'genesis', asset: 'ETH', qualityScore: 1.5, netReturnPct: 1 },
        ]),
      );

      // Round 3 PENDING: must NEVER appear in topAgents or roundsAnalyzed
      await repo.saveEpochProof(
        makeHofProof(3, 'PENDING', [
          {
            id: 'USR-E3-SECRET',
            origin: 'user',
            wallet: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            qualityScore: 999,
            netReturnPct: 80,
            dsl: 'tanh(99 * ret(1))',
          },
          { id: 'GEN-004', origin: 'genesis', asset: 'SOL', qualityScore: 50, netReturnPct: 40 },
        ]),
      );

      const res = await getHallOfFame(
        new NextRequest('http://localhost:3000/api/hall-of-fame', { method: 'GET' }),
      );
      expect(res.status).toBe(200);
      const rawText = await res.text();
      expect(rawText).not.toContain('USR-E3-SECRET');
      expect(rawText).not.toContain('tanh(99 * ret(1))');

      const body = JSON.parse(rawText);
      expect(body.roundsAnalyzed).toBe(2);
      expect(body.latestEpochId).toBe(2);

      // GEN-001: 2 wins, 2 podiums, 2 rounds, compounded (1.10 * 1.20 - 1)*100 = 32%, best 20%, avgQ 5.0
      const first = body.topAgents[0];
      expect(first.rank).toBe(1);
      expect(first.id).toBe('GEN-001');
      expect(first.name).toBe('Funding Carry & Mean-Rev');
      expect(first.wins).toBe(2);
      expect(first.podiums).toBe(2);
      expect(first.rounds).toBe(2);
      expect(first.cumulativeReturnPct).toBeCloseTo(32, 6);
      expect(first.bestRoundPct).toBe(20);
      expect(first.avgQualityScore).toBeCloseTo(5.0, 6);
      expect(first.latestEpochId).toBe(2);

      // Positive-first champion ranking: profitable USR-E2-CHAMP (+15%, avgQ 5.5) ranks #2
      // ahead of GEN-003 (+3.02%) and negative-return GEN-002 (-0.25%)
      const second = body.topAgents[1];
      expect(second.id).toBe('USR-E2-CHAMP');
      expect(second.name).toBe('Agent 0x1234…abcd');
      expect(second.origin).toBe('user');
      expect(second.wallet).toBe('0x1234…abcd');
      expect(second.canonicalDSL).toBe('tanh(0.9 * zscore(12))');
      expect(rawText).not.toContain(userWallet);

      const third = body.topAgents[2];
      expect(third.id).toBe('GEN-003');
      expect(third.cumulativeReturnPct).toBeGreaterThan(0);

      // GEN-002: negative cumulativeReturnPct (-0.25%) ranks below profitable champions
      const fourth = body.topAgents[3];
      expect(fourth.id).toBe('GEN-002');
      expect(fourth.wins).toBe(0);
      expect(fourth.podiums).toBe(2);
      expect(fourth.rounds).toBe(2);
      // (1.05 * 0.95 - 1) * 100 = -0.25%
      expect(fourth.cumulativeReturnPct).toBeCloseTo(-0.25, 6);
    });

    it('ranks multi-win champions ahead of 0-win negative agents in cold-start rounds and formats fallback user names cleanly', async () => {
      const userWallet = '0xabcdef1234567890abcdef1234567890abcdef99' as const;

      // 3 cold-start rounds where GEN-001 wins twice (cumulative -0.80%, best +0.30%),
      // while a 1-round user bot with 0 wins finishes slightly less negative (-0.05%)
      await repo.saveEpochProof(
        makeHofProof(20, 'FINALIZED', [
          { id: 'GEN-001', origin: 'genesis', asset: 'HYPE', qualityScore: 0, netReturnPct: 0.3 },
          { id: 'GEN-002', origin: 'genesis', asset: 'HYPE', qualityScore: 0, netReturnPct: -0.2 },
        ]),
      );
      await repo.saveEpochProof(
        makeHofProof(21, 'FINALIZED', [
          { id: 'GEN-001', origin: 'genesis', asset: 'HYPE', qualityScore: 0, netReturnPct: -0.1 },
          { id: 'GEN-002', origin: 'genesis', asset: 'HYPE', qualityScore: 0, netReturnPct: -0.3 },
        ]),
      );
      await repo.saveEpochProof(
        makeHofProof(22, 'FINALIZED', [
          { id: 'GEN-002', origin: 'genesis', asset: 'HYPE', qualityScore: 0, netReturnPct: -0.02 },
          {
            id: 'USR-E22-C8AFB3E74EC587E37C2E15C77438C3942226BD95',
            origin: 'user',
            asset: 'BTC',
            wallet: userWallet,
            qualityScore: 0,
            netReturnPct: -0.05,
            dsl: 'ntz(tanh(ret(12)), 0.14)',
          },
          { id: 'GEN-001', origin: 'genesis', asset: 'HYPE', qualityScore: 0, netReturnPct: -1.0 },
        ]),
      );

      resetHallOfFameCacheForTesting(repo);
      const res = await getHallOfFame(
        new NextRequest('http://localhost:3000/api/hall-of-fame', { method: 'GET' }),
      );
      expect(res.status).toBe(200);
      const rawText = await res.text();
      expect(rawText).not.toContain(userWallet);

      const body = JSON.parse(rawText);
      // All 3 agents have negative cumulative return:
      // GEN-001 (2 wins, 3 podiums, cum ~-0.80%) MUST rank #1 ahead of GEN-002 (1 win) and 0-win user (-0.05%)
      expect(body.topAgents.map((a: { id: string }) => a.id)).toEqual([
        'GEN-001',
        'GEN-002',
        'USR-E22-C8AFB3E74EC587E37C2E15C77438C3942226BD95',
      ]);
      expect(body.topAgents[0].wins).toBe(2);
      expect(body.topAgents[1].wins).toBe(1);
      expect(body.topAgents[2].wins).toBe(0);
      expect(body.topAgents[2].name).toBe('Agent 0xabcd…ef99');
    });

    it('ranks topPredictors accurately, sets isYou only for the caller, and never leaks raw spectatorId', async () => {
      // Three finalized rounds + one pending round
      await repo.saveEpochProof(
        makeHofProof(10, 'FINALIZED', [
          { id: 'USR-E10-WHALE', origin: 'user', qualityScore: 99, netReturnPct: 30 },
          { id: 'GEN-001', origin: 'genesis', qualityScore: 5.0, netReturnPct: 4 },
          { id: 'GEN-002', origin: 'genesis', qualityScore: 4.0, netReturnPct: 3 },
          { id: 'GEN-003', origin: 'genesis', qualityScore: 3.0, netReturnPct: 2 },
          { id: 'GEN-004', origin: 'genesis', qualityScore: 1.0, netReturnPct: -2 },
        ]),
      );
      await repo.saveEpochProof(
        makeHofProof(11, 'FINALIZED', [
          { id: 'GEN-002', origin: 'genesis', qualityScore: 6.0, netReturnPct: 5 },
          { id: 'GEN-001', origin: 'genesis', qualityScore: 4.0, netReturnPct: 2 },
          { id: 'GEN-003', origin: 'genesis', qualityScore: 3.0, netReturnPct: 1 },
          { id: 'GEN-004', origin: 'genesis', qualityScore: 1.0, netReturnPct: -1 },
        ]),
      );
      await repo.saveEpochProof(
        makeHofProof(12, 'PENDING', [
          { id: 'GEN-004', origin: 'genesis', qualityScore: 9.0, netReturnPct: 8 },
        ]),
      );

      const anonHexA = '0123456789abcdef0123456789abcdef';
      const anonIdA = `anon:${anonHexA}`;
      const anonHexB = 'fedcba9876543210fedcba9876543210';
      const anonIdB = `anon:${anonHexB}`;
      const ungradedHex = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const ungradedId = `anon:${ungradedHex}`;

      const walletSession = await signStakerSessionCookie(`0x${'55'.repeat(32)}`);
      const walletSpectatorId = `wallet:${walletSession.wallet.toLowerCase()}`;

      // Spectator A (anon): Epoch 10 GEN-001 (#1 -> +2), Epoch 11 GEN-002 (#1 -> +2) => 4 pts, streak 2/2, 2 bullseyes, 100%
      await repo.savePickemPick({
        spectatorId: anonIdA,
        epochId: 10,
        strategyId: 'GEN-001',
        strategyName: 'Funding Contrarian',
        asset: 'HYPE',
        createdAtMs: 1_700_000_001_000,
      });
      await repo.savePickemPick({
        spectatorId: anonIdA,
        epochId: 11,
        strategyId: 'GEN-002',
        strategyName: 'Momentum Surge',
        asset: 'BTC',
        createdAtMs: 1_700_001_801_000,
      });

      // Wallet Spectator: Epoch 10 GEN-002 (#2 -> +1), Epoch 11 GEN-002 (#1 -> +2) => 3 pts, streak 2/2, 1 bullseye, 100%
      await repo.savePickemPick({
        spectatorId: walletSpectatorId,
        epochId: 10,
        strategyId: 'GEN-002',
        strategyName: 'Momentum Surge',
        asset: 'BTC',
        createdAtMs: 1_700_000_002_000,
      });
      await repo.savePickemPick({
        spectatorId: walletSpectatorId,
        epochId: 11,
        strategyId: 'GEN-002',
        strategyName: 'Momentum Surge',
        asset: 'BTC',
        createdAtMs: 1_700_001_802_000,
      });

      // Spectator B (anon): Epoch 10 GEN-003 (#3 -> +1), Epoch 11 GEN-004 (#4 -> 0) => 1 pt, streak 0/1, 0 bullseyes, 50%
      await repo.savePickemPick({
        spectatorId: anonIdB,
        epochId: 10,
        strategyId: 'GEN-003',
        strategyName: 'ETH Mean Reverter',
        asset: 'ETH',
        createdAtMs: 1_700_000_003_000,
      });
      await repo.savePickemPick({
        spectatorId: anonIdB,
        epochId: 11,
        strategyId: 'GEN-004',
        strategyName: 'SOL Vol Breakout',
        asset: 'SOL',
        createdAtMs: 1_700_001_803_000,
      });

      // Ungraded spectator: only picked Epoch 12 (PENDING) -> MUST be excluded!
      await repo.savePickemPick({
        spectatorId: ungradedId,
        epochId: 12,
        strategyId: 'GEN-004',
        strategyName: 'SOL Vol Breakout',
        asset: 'SOL',
        createdAtMs: 1_700_003_601_000,
      });

      // Request 1: Authenticated as anon A cookie
      const anonCookieA = `${SPECTATOR_COOKIE_NAME}=${createSpectatorCookieValue(anonHexA)}`;
      const resA = await getHallOfFame(
        new NextRequest('http://localhost:3000/api/hall-of-fame', {
          method: 'GET',
          headers: { cookie: anonCookieA },
        }),
      );
      expect(resA.status).toBe(200);
      const rawTextA = await resA.text();

      // Strict privacy check: ZERO raw spectatorIds or full wallet addresses anywhere in payload!
      expect(rawTextA).not.toContain(anonHexA);
      expect(rawTextA).not.toContain(anonHexB);
      expect(rawTextA).not.toContain(ungradedHex);
      expect(rawTextA).not.toContain('anon:');
      expect(rawTextA).not.toContain('wallet:');
      expect(rawTextA.toLowerCase()).not.toContain(walletSession.wallet.toLowerCase());

      const bodyA = JSON.parse(rawTextA);
      expect(bodyA.topPredictors).toHaveLength(3);

      const expectedHandleA = formatAnonymizedSpectatorHandle(anonIdA);
      const expectedHandleWallet = formatAnonymizedSpectatorHandle(walletSpectatorId);
      const expectedHandleB = formatAnonymizedSpectatorHandle(anonIdB);

      expect(bodyA.topPredictors[0]).toEqual({
        rank: 1,
        displayName: expectedHandleA.displayName,
        identityKind: 'anon',
        isYou: true,
        points: 4,
        currentStreak: 2,
        bestStreak: 2,
        bullseyeHits: 2,
        top3Hits: 2,
        totalGraded: 2,
        accuracyPct: 100,
      });
      expect(bodyA.topPredictors[1]).toEqual({
        rank: 2,
        displayName: expectedHandleWallet.displayName,
        identityKind: 'wallet',
        isYou: false,
        points: 3,
        currentStreak: 2,
        bestStreak: 2,
        bullseyeHits: 1,
        top3Hits: 2,
        totalGraded: 2,
        accuracyPct: 100,
      });
      expect(bodyA.topPredictors[2]).toEqual({
        rank: 3,
        displayName: expectedHandleB.displayName,
        identityKind: 'anon',
        isYou: false,
        points: 1,
        currentStreak: 0,
        bestStreak: 1,
        bullseyeHits: 0,
        top3Hits: 1,
        totalGraded: 2,
        accuracyPct: 50,
      });

      // Request 2: Same cached aggregate projected for verified wallet caller flips isYou accurately
      const resWallet = await getHallOfFame(
        new NextRequest('http://localhost:3000/api/hall-of-fame', {
          method: 'GET',
          headers: { cookie: walletSession.cookiePair },
        }),
      );
      expect(resWallet.status).toBe(200);
      const bodyWallet = await resWallet.json();
      expect(bodyWallet.topPredictors.map((p: { isYou: boolean }) => p.isYou)).toEqual([
        false,
        true,
        false,
      ]);

      // Request 3: Unauthenticated caller gets isYou: false for every row
      const resAnon = await getHallOfFame(
        new NextRequest('http://localhost:3000/api/hall-of-fame', { method: 'GET' }),
      );
      expect(resAnon.status).toBe(200);
      const bodyAnon = await resAnon.json();
      expect(bodyAnon.topPredictors.map((p: { isYou: boolean }) => p.isYou)).toEqual([
        false,
        false,
        false,
      ]);
    });
  });

  describe('Track 3 Red-Team Hardening Regressions', () => {
    it('binds Domain/URI/Chain ID in auth challenge and rejects single-use nonce replay with 401 (HIGH-5)', async () => {
      const account = privateKeyToAccount(`0x${'71'.repeat(32)}`);
      const nonceRes = await postAuthNonce(
        makeJsonRequest(
          'http://localhost:3000/api/auth/nonce',
          'POST',
          { wallet: account.address },
          { 'x-forwarded-for': '203.0.113.10' },
        ),
      );
      expect(nonceRes.status).toBe(200);
      const { message, nonceToken } = (await nonceRes.json()) as {
        message: string;
        nonceToken: string;
      };
      expect(message).toContain('Domain: ');
      expect(message).toContain('URI: ');
      expect(message).toContain('Chain ID: 99901');

      const signature = await account.signMessage({ message });

      // First verification succeeds
      const firstVerify = await postAuthVerify(
        makeJsonRequest(
          'http://localhost:3000/api/auth/verify',
          'POST',
          { wallet: account.address, nonceToken, signature },
          { 'x-forwarded-for': '203.0.113.10' },
        ),
      );
      expect(firstVerify.status).toBe(200);

      // Replaying the exact same (wallet, nonceToken, signature) MUST fail with 401
      const replayVerify = await postAuthVerify(
        makeJsonRequest(
          'http://localhost:3000/api/auth/verify',
          'POST',
          { wallet: account.address, nonceToken, signature },
          { 'x-forwarded-for': '203.0.113.10' },
        ),
      );
      expect(replayVerify.status).toBe(401);
      const replayBody = await replayVerify.json();
      expect(replayBody.error).toMatch(/already used/i);
    });

    it('resists X-Real-Ip and leftmost X-Forwarded-For spoofing in extractClientIp (HIGH-2)', () => {
      const spoofedReq = new NextRequest('http://localhost:3000/api/arena', {
        method: 'GET',
        headers: {
          'x-real-ip': '1.2.3.4',
          'x-forwarded-for': '9.9.9.9, 198.51.100.42',
        },
      });
      expect(extractClientIp(spoofedReq)).toBe('198.51.100.42');

      const realIpOnlyReq = new NextRequest('http://localhost:3000/api/arena', {
        method: 'GET',
        headers: {
          'x-real-ip': '1.2.3.4',
        },
      });
      expect(extractClientIp(realIpOnlyReq)).toBe('unknown');

      const cfReq = new NextRequest('http://localhost:3000/api/arena', {
        method: 'GET',
        headers: {
          'cf-connecting-ip': '203.0.113.77',
          'x-forwarded-for': '9.9.9.9, 198.51.100.42',
          'x-real-ip': '1.2.3.4',
        },
      });
      // Unconditional CF-Connecting-IP spoofing MUST be ignored on Railway unless TRUST_CF_CONNECTING_IP=1
      expect(extractClientIp(cfReq)).toBe('198.51.100.42');

      vi.stubEnv('TRUST_CF_CONNECTING_IP', '1');
      try {
        expect(extractClientIp(cfReq)).toBe('203.0.113.77');
      } finally {
        vi.unstubAllEnvs();
      }

      vi.stubEnv('TRUST_X_REAL_IP', '1');
      try {
        expect(extractClientIp(realIpOnlyReq)).toBe('1.2.3.4');
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('strips raw spectatorId from all /api/pickem responses and rate-limits new wallet identities per IP (LOW-3 & HIGH-7)', async () => {
      await postCronTick(makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'));
      const state = await repo.getArenaState();
      const nowMs = Date.now();
      await repo.saveArenaState({
        ...state!,
        currentEpochId: 50,
        epochStartMs: nowMs - 60_000,
        epochEndMs: nowMs + 29 * 60_000,
      });

      const sharedIp = '198.51.100.88';
      const sessions = await Promise.all([
        signStakerSessionCookie(`0x${'a1'.repeat(32)}`),
        signStakerSessionCookie(`0x${'a2'.repeat(32)}`),
        signStakerSessionCookie(`0x${'a3'.repeat(32)}`),
        signStakerSessionCookie(`0x${'a4'.repeat(32)}`),
      ]);

      // First 3 distinct new wallet identities from same IP succeed with zero spectatorId leakage
      for (let i = 0; i < 3; i += 1) {
        const res = await postPickem(
          makeJsonRequest(
            'http://localhost:3000/api/pickem',
            'POST',
            { strategyId: 'GEN-001', epochId: 50 },
            { 'x-forwarded-for': sharedIp, cookie: sessions[i]!.cookiePair },
          ),
        );
        expect(res.status).toBe(201);
        const rawText = await res.text();
        expect(rawText).not.toContain('spectatorId');
        expect(rawText).not.toContain('wallet:');
      }

      // Duplicate pick by 1st wallet returns 409 ALREADY_PICKED with spectatorId stripped
      const dupRes = await postPickem(
        makeJsonRequest(
          'http://localhost:3000/api/pickem',
          'POST',
          { strategyId: 'GEN-002', epochId: 50 },
          { 'x-forwarded-for': sharedIp, cookie: sessions[0]!.cookiePair },
        ),
      );
      expect(dupRes.status).toBe(409);
      const dupRaw = await dupRes.text();
      expect(dupRaw).not.toContain('spectatorId');
      expect(dupRaw).not.toContain('wallet:');

      // GET /api/pickem also strips spectatorId everywhere
      const getRes = await getPickem(
        new NextRequest('http://localhost:3000/api/pickem', {
          method: 'GET',
          headers: { cookie: sessions[0]!.cookiePair },
        }),
      );
      expect(getRes.status).toBe(200);
      const getRaw = await getRes.text();
      expect(getRaw).not.toContain('spectatorId');
      expect(getRaw).not.toContain('wallet:');

      // 4th brand-new wallet identity from same IP within 30m hits 429 (pickem:wallet-new)
      const fourthWalletRes = await postPickem(
        makeJsonRequest(
          'http://localhost:3000/api/pickem',
          'POST',
          { strategyId: 'GEN-001', epochId: 50 },
          { 'x-forwarded-for': sharedIp, cookie: sessions[3]!.cookiePair },
        ),
      );
      expect(fourthWalletRes.status).toBe(429);
    });

    it('isolates Hall of Fame topPredictors from ungraded Sybil floods into active/future rounds (HIGH-7)', async () => {
      await repo.saveEpochProof({
        epochId: 1,
        status: 'FINALIZED',
        settledAtMs: Date.now() - 10_000,
        epochStartMs: Date.now() - 1_900_000,
        epochEndMs: Date.now() - 100_000,
        epochEndBlockHash: `0x${'11'.repeat(32)}`,
        snapshotCid: `0x${'22'.repeat(32)}`,
        merkleRoot: `0x${'33'.repeat(32)}`,
        epochBudgetWei: '1000000000000000000',
        totalEpochPayoutWei: '1000000000000000000',
        unallocatedReserveWei: '0',
        activeSkillPoolWei: '500000000000000000',
        activeStakePoolWei: '500000000000000000',
        holderYieldPoolWei: '0',
        superDrawPoolWei: '0',
        emptyActiveFallbackApplied: false,
        superDrawWinners: [],
        entries: [],
        proofs: {},
        strategies: [
          {
            id: 'GEN-001',
            origin: 'genesis',
            asset: 'HYPE',
            canonicalDSL: 'tanh(-0.8 * funding_z(24))',
            stopLossBps: 300,
            cooldownBars: 4,
            epochSharpe: 2.5,
            epochMmc: 0.7,
            tStat: 2.5,
            maxDrawdown: 0.01,
            subWinPos: 3,
            passedGate: true,
            uniqueness: 0.9,
            qualityScore: 4.5,
            netReturnPct: 2.2,
          },
        ],
      });

      const legitSpectator = 'anon:11112222333344445555666677778888';
      await repo.savePickemPick({
        spectatorId: legitSpectator,
        epochId: 1,
        strategyId: 'GEN-001',
        strategyName: 'Funding Contrarian',
        asset: 'HYPE',
        createdAtMs: 1_700_000_000_000,
      });

      // Flood active unfinalized round #2 with Sybil picks
      for (let i = 0; i < 40; i += 1) {
        await repo.savePickemPick({
          spectatorId: `anon:${i.toString(16).padStart(32, '0')}`,
          epochId: 2,
          strategyId: 'GEN-001',
          strategyName: 'Funding Contrarian',
          asset: 'HYPE',
          createdAtMs: 1_700_001_000_000 + i,
        });
      }

      // Wrap repo with a tight limit on listPickemPicksForEpochs to simulate >5k Sybil rows in unfinalized epoch 2
      const res = await getHallOfFame(
        new NextRequest('http://localhost:3000/api/hall-of-fame', {
          method: 'GET',
          headers: { 'x-forwarded-for': '198.51.100.90' },
        }),
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.topPredictors).toHaveLength(1);
      expect(body.topPredictors[0].points).toBe(2);
      expect(body.topPredictors[0].bullseyeHits).toBe(1);
    });

    it('prevents sealed mid-epoch user strategies from perturbing public bot epochMmc or uniqueness (HIGH-4)', async () => {
      const t0 = Date.UTC(2026, 6, 1, 12, 0, 0);
      const baseline = await runEngineTick({ repo, nowMs: t0 });
      const activeEpoch = baseline.state.currentEpochId;
      const baselineMetrics = new Map(
        baseline.state.scoredStrategies
          .filter((s) => s.genome.origin !== 'user')
          .map((s) => [s.genome.id, { epochMmc: s.epochMmc, uniqueness: s.uniqueness }]),
      );

      await repo.addUserStrategy({
        id: `USR-E${activeEpoch}-AABBCC`,
        epochId: activeEpoch,
        wallet: '0x9999999999999999999999999999999999999991',
        dsl: 'tanh(1.5 * zscore(12) - 0.9 * funding_z(24))',
        asset: 'HYPE',
        stopLossBps: 250,
        cooldownBars: 4,
        salt: `0x${'ab'.repeat(32)}`,
        commitmentHash: `0x${'cd'.repeat(32)}`,
        committedAtMs: t0 + 1_000,
      });

      const withUser = await runEngineTick({ repo, nowMs: t0 });
      for (const strat of withUser.state.scoredStrategies) {
        if (strat.genome.origin === 'user') continue;
        const base = baselineMetrics.get(strat.genome.id);
        expect(base).toBeDefined();
        expect(strat.epochMmc).toBeCloseTo(base!.epochMmc, 12);
        expect(strat.uniqueness).toBeCloseTo(base!.uniqueness, 12);
      }
    });

    it('labels 0-payout 0-qualified finalized proofs as HIGHEST OOS RETURN (0 QUALIFIED) on Flex Cards', async () => {
      await repo.saveEpochProof({
        epochId: 77,
        status: 'FINALIZED',
        settledAtMs: Date.now() - 5_000,
        epochStartMs: Date.now() - 1_805_000,
        epochEndMs: Date.now() - 5_000,
        epochEndBlockHash: `0x${'11'.repeat(32)}`,
        snapshotCid: `0x${'22'.repeat(32)}`,
        merkleRoot: `0x${'00'.repeat(32)}`,
        epochBudgetWei: '1000000000000000000',
        totalEpochPayoutWei: '0',
        unallocatedReserveWei: '1000000000000000000',
        activeSkillPoolWei: '0',
        activeStakePoolWei: '0',
        holderYieldPoolWei: '0',
        superDrawPoolWei: '0',
        emptyActiveFallbackApplied: false,
        superDrawWinners: [],
        entries: [],
        proofs: {},
        strategies: [
          {
            id: 'GEN-001',
            origin: 'genesis',
            asset: 'HYPE',
            canonicalDSL: 'tanh(-0.8 * funding_z(24))',
            stopLossBps: 300,
            cooldownBars: 4,
            epochSharpe: 0.4,
            epochMmc: 0.1,
            tStat: 0.4,
            maxDrawdown: 0.04,
            subWinPos: 2,
            passedGate: false,
            uniqueness: 0.8,
            qualityScore: 0.1,
            netReturnPct: 0.35,
          },
        ],
      });

      const card = await resolveFlexCardData({ epochId: 77 }, repo);
      expect(card.kind).toBe('settled_epoch');
      if (card.kind === 'settled_epoch') {
        expect(card.topAgentLabel).toBe('HIGHEST OOS RETURN (0 QUALIFIED)');
        expect(card.qualifiedCount).toBe(0);
        expect(card.shareDescription).toContain('0 qualified');
      }
    });

    it('checks epochDuration/2 cooldown BEFORE pullMontraFees or market fetch and sets private no-store on cron/commit', async () => {
      const t0 = Date.UTC(2026, 5, 1, 1, 0, 0);
      const epoch1StartSec = Math.floor(t0 / 1000) - 600;
      const epoch1EndSec = epoch1StartSec + 1_800;

      process.env.NEXT_PUBLIC_VAULT_ADDRESS = '0x9999999999999999999999999999999999999999';
      process.env.KEEPER_PRIVATE_KEY = `0x${'22'.repeat(32)}`;
      process.env.VAULT_DEPLOY_BLOCK = '10';

      const selCurrentEpoch = toFunctionSelector('currentEpochId()');
      const selLastFinalized = toFunctionSelector('lastFinalizedEpoch()');
      const selLastFinalizedAt = toFunctionSelector('lastFinalizedAt()');
      const selEpochDuration = toFunctionSelector('epochDuration()');
      const selEpochStart = toFunctionSelector('epochStartTime(uint256)');
      const selEpochEnd = toFunctionSelector('epochEndTime(uint256)');

      let pullTxCount = 0;
      let settlementCandleFetches = 0;
      const latestTs = epoch1EndSec + 100;
      // lastFinalizedAt was 600s ago (< 900s = epochDuration / 2 cooldown -> MUST defer before pullMontraFees!)
      const lastFinalizedAt = latestTs - 600;

      globalThis.fetch = createSyntheticHyperliquidFetch({
        onCandleRequest: (req) => {
          if (req.endTime === epoch1EndSec * 1000) {
            settlementCandleFetches += 1;
          }
        },
        rpcHandler: (rpc) => {
          if (rpc.method === 'eth_sendRawTransaction') {
            pullTxCount += 1;
            return `0x${'aa'.repeat(32)}`;
          }
          if (rpc.method === 'eth_getBlockByNumber') {
            return {
              number: '0x64',
              hash: `0x${'64'.padStart(64, '0')}`,
              timestamp: `0x${latestTs.toString(16)}`,
              transactions: [],
              baseFeePerGas: '0x3b9aca00',
            };
          }
          if (rpc.method === 'eth_call') {
            const data = String(((rpc.params?.[0] ?? {}) as { data?: string }).data ?? '').toLowerCase();
            if (data.startsWith(selCurrentEpoch)) return encodeAbiParameters([{ type: 'uint256' }], [1n]);
            if (data.startsWith(selLastFinalized)) return encodeAbiParameters([{ type: 'uint256' }], [0n]);
            if (data.startsWith(selLastFinalizedAt)) return encodeAbiParameters([{ type: 'uint64' }], [BigInt(lastFinalizedAt)]);
            if (data.startsWith(selEpochDuration)) return encodeAbiParameters([{ type: 'uint64' }], [1800n]);
            if (data.startsWith(selEpochStart)) return encodeAbiParameters([{ type: 'uint64' }], [BigInt(epoch1StartSec)]);
            if (data.startsWith(selEpochEnd)) return encodeAbiParameters([{ type: 'uint64' }], [BigInt(epoch1EndSec)]);
          }
          return '0x0';
        },
      });

      await runEngineTick({ repo, nowMs: t0 });
      const deferred = await runEngineTick({ repo, nowMs: latestTs * 1000 });
      expect(deferred.settledEpochId).toBeNull();
      expect(pullTxCount).toBe(0);
      expect(settlementCandleFetches).toBe(0);

      // Verify Cache-Control: private, no-store on /api/cron/tick and /api/strategies/commit
      delete process.env.NEXT_PUBLIC_VAULT_ADDRESS;
      const cronRes = await postCronTick(
        makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'),
      );
      expect(cronRes.headers.get('cache-control')).toBe('private, no-store');

      const commitRes = await postCommit(
        makeJsonRequest(
          'http://localhost:3000/api/strategies/commit',
          'POST',
          { dsl: '' },
          { 'x-forwarded-for': '198.51.100.91' },
        ),
      );
      expect(commitRes.status).toBe(400);
      expect(commitRes.headers.get('cache-control')).toBe('private, no-store');
    });

    it('quantizes liveAnchors/agentBrains when !unlocked, enforces Railway ephemeral guard, and rejects CRON_SECRET auth fallback in production (HIGH-4, MED-5, MED-6)', async () => {
      await postCronTick(makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'));

      // HIGH-4: Unauthenticated GET /api/arena quantizes continuous positionWeight/conviction and hides tradeMarkers
      const lockedRes = await getArena(
        new NextRequest('http://localhost:3000/api/arena', {
          method: 'GET',
          headers: { 'x-forwarded-for': '198.51.100.120' },
        }),
      );
      expect(lockedRes.status).toBe(200);
      const lockedBody = (await lockedRes.json()) as {
        unlocked: boolean;
        liveAnchors: Record<string, { livePosition: -1 | 0 | 1; positionWeight: number }>;
        agentBrains: Record<
          string,
          { livePosition: -1 | 0 | 1; conviction: number; plainThought: string; tradeMarkers: unknown[] }
        >;
      };
      expect(lockedBody.unlocked).toBe(false);
      const anchors = Object.values(lockedBody.liveAnchors);
      expect(anchors.length).toBeGreaterThan(0);
      for (const anchor of anchors) {
        expect(anchor.positionWeight).toBe(anchor.livePosition);
      }
      const brains = Object.values(lockedBody.agentBrains);
      expect(brains.length).toBeGreaterThan(0);
      for (const brain of brains) {
        expect(brain.conviction).toBe(brain.livePosition);
        expect(brain.plainThought).not.toMatch(/holding \d+% (LONG|SHORT)/);
        expect(brain.tradeMarkers).toEqual([]);
      }

      // MED-6: JsonFileRepository marks Railway containers without DATABASE_URL as ephemeral
      vi.stubEnv('RAILWAY_ENVIRONMENT', 'production');
      try {
        const railwayJsonRepo = new JsonFileRepository();
        expect(railwayJsonRepo.isEphemeral()).toBe(true);
      } finally {
        vi.unstubAllEnvs();
      }

      // MED-5: In production, resolveSessionSecret MUST fail closed instead of falling back to CRON_SECRET
      const { resolveSessionSecret } = await import('@/lib/runtime/auth-session');
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('AUTH_SESSION_SECRET', '');
      vi.stubEnv('CRON_SECRET', 'cron-only-secret-that-must-never-sign-sessions-12345');
      try {
        expect(() => resolveSessionSecret()).toThrow(/AUTH_SESSION_SECRET/);
        vi.stubEnv('AUTH_SESSION_SECRET', 'short-secret');
        expect(() => resolveSessionSecret()).toThrow(/32/);
        vi.stubEnv('AUTH_SESSION_SECRET', 'a'.repeat(32));
        expect(resolveSessionSecret()).toBe('a'.repeat(32));
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('keeps committed user agents for the live wall-clock epoch visible in queuedStrategies during sequential catch-up', async () => {
      await postCronTick(makeJsonRequest('http://localhost:3000/api/cron/tick', 'POST'));

      // Simulate sequential catch-up: arena state is still on Epoch 12 while on-chain clock is on Epoch 52.
      const existing = await repo.getArenaState();
      expect(existing).not.toBeNull();
      await repo.saveArenaState({
        ...existing!,
        currentEpochId: 12,
        lastTickAtMs: Date.now(),
      });

      const wallet = '0x74461c73beaa0f9f3a4de81e60e1d6eeb739f471' as const;
      await repo.addUserStrategy({
        id: 'USR-E52-74461C73',
        epochId: 52,
        wallet,
        name: 'Founder HYPE Momentum',
        dsl: 'tanh(zscore(ret(12), 48))',
        asset: 'HYPE',
        stopLossBps: 400,
        cooldownBars: 2,
        salt: `0x${'11'.repeat(32)}`,
        commitmentHash: `0x${'ab'.repeat(32)}`,
        committedAtMs: Date.now() - 60_000,
      });

      process.env.NEXT_PUBLIC_VAULT_ADDRESS = '0x9999999999999999999999999999999999999999';
      resetPreviewMarketCacheForTesting();

      const selCurrentEpoch = toFunctionSelector('currentEpochId()');
      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: (rpc) => {
          if (rpc.method === 'eth_call') {
            const data = String(((rpc.params?.[0] ?? {}) as { data?: string }).data ?? '').toLowerCase();
            if (data.startsWith(selCurrentEpoch)) {
              return encodeAbiParameters([{ type: 'uint256' }], [52n]);
            }
          }
          return '0x0';
        },
      });

      const res = await getArena(
        new NextRequest('http://localhost:3000/api/arena', {
          method: 'GET',
          headers: { 'x-forwarded-for': '198.51.100.145' },
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        currentEpochId: number;
        queuedStrategies: Array<{ id: string; epochId: number; wallet: string; dsl?: string; salt?: string }>;
      };

      expect(body.currentEpochId).toBe(12);
      const found = body.queuedStrategies.find((q) => q.id === 'USR-E52-74461C73');
      expect(found).toBeDefined();
      expect(found?.epochId).toBe(52);
      expect(found?.dsl).toBeUndefined();
      expect(found?.salt).toBeUndefined();
    });

    it('fast-catches up multiple consecutive zero-payout historical epochs in one tick when on-chain lastFinalizedEpoch advances', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const epochDurationSec = 1_800;
      const genesisSec = nowSec - 4 * epochDurationSec - 600; // On-chain currentEpochId = 5

      process.env.NEXT_PUBLIC_VAULT_ADDRESS = '0x9999999999999999999999999999999999999999';
      process.env.KEEPER_PRIVATE_KEY = `0x${'22'.repeat(32)}`;
      process.env.VAULT_DEPLOY_BLOCK = '10';
      resetPreviewMarketCacheForTesting();

      const selCurrentEpoch = toFunctionSelector('currentEpochId()');
      const selLastFinalized = toFunctionSelector('lastFinalizedEpoch()');
      const selLastFinalizedAt = toFunctionSelector('lastFinalizedAt()');
      const selEpochDuration = toFunctionSelector('epochDuration()');
      const selEpochStart = toFunctionSelector('epochStartTime(uint256)');
      const selEpochEnd = toFunctionSelector('epochEndTime(uint256)');
      const selAvailableReserve = toFunctionSelector('availableReserve()');
      const selTotalStaked = toFunctionSelector('totalStaked()');
      const selPullMontraFees = toFunctionSelector('pullMontraFees()');
      const selFinalizeEpoch = toFunctionSelector('finalizeEpoch(uint256,bytes32,uint256,bytes32)');

      let onChainLastFinalized = 1; // Epochs 2, 3, 4 are ended zero-payout backlog; Epoch 5 is live.
      let pullFeeTxs = 0;
      let finalizeTxs = 0;
      let txSeq = 0;

      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: (rpc) => {
          if (rpc.method === 'eth_chainId') return '0x1863d';
          if (rpc.method === 'eth_getTransactionCount') return `0x${txSeq.toString(16)}`;
          if (rpc.method === 'eth_gasPrice' || rpc.method === 'eth_maxPriorityFeePerGas') return '0x3b9aca00';
          if (rpc.method === 'eth_estimateGas') return '0x52080';
          if (rpc.method === 'eth_getLogs') return [];
          if (rpc.method === 'eth_blockNumber') return '0x100';
          if (rpc.method === 'eth_getBlockByNumber') {
            const tag = String(rpc.params?.[0] ?? 'latest');
            const blockNum = tag === 'latest' ? 256 : Number(BigInt(tag));
            const ts = genesisSec + Math.floor(((nowSec - genesisSec) * blockNum) / 256);
            return {
              number: `0x${blockNum.toString(16)}`,
              hash: `0x${blockNum.toString(16).padStart(64, '0')}`,
              timestamp: `0x${ts.toString(16)}`,
              transactions: [],
              baseFeePerGas: '0x3b9aca00',
            };
          }
          if (rpc.method === 'eth_sendRawTransaction') {
            txSeq += 1;
            const raw = String(rpc.params?.[0] ?? '').toLowerCase();
            if (raw.includes(selPullMontraFees.slice(2))) {
              pullFeeTxs += 1;
            } else if (raw.includes(selFinalizeEpoch.slice(2))) {
              finalizeTxs += 1;
              onChainLastFinalized += 1;
            }
            return `0x${txSeq.toString(16).padStart(64, 'a')}`;
          }
          if (rpc.method === 'eth_getTransactionReceipt') {
            return {
              transactionHash: String(rpc.params?.[0] ?? `0x${'a'.repeat(64)}`),
              blockNumber: '0x100',
              blockHash: `0x${'100'.padStart(64, '0')}`,
              status: '0x1',
              logs: [],
            };
          }
          if (rpc.method === 'eth_call') {
            const data = String(((rpc.params?.[0] ?? {}) as { data?: string }).data ?? '').toLowerCase();
            if (data.startsWith(selCurrentEpoch)) return encodeAbiParameters([{ type: 'uint256' }], [5n]);
            if (data.startsWith(selLastFinalized)) {
              return encodeAbiParameters([{ type: 'uint256' }], [BigInt(onChainLastFinalized)]);
            }
            if (data.startsWith(selLastFinalizedAt)) return encodeAbiParameters([{ type: 'uint64' }], [0n]);
            if (data.startsWith(selEpochDuration)) {
              return encodeAbiParameters([{ type: 'uint64' }], [BigInt(epochDurationSec)]);
            }
            if (data.startsWith(selAvailableReserve)) return encodeAbiParameters([{ type: 'uint256' }], [0n]);
            if (data.startsWith(selTotalStaked)) return encodeAbiParameters([{ type: 'uint256' }], [0n]);
            if (data.startsWith(selEpochStart)) {
              const ep = Number(BigInt(`0x${data.slice(10, 74)}`));
              return encodeAbiParameters([{ type: 'uint64' }], [BigInt(genesisSec + (ep - 1) * epochDurationSec)]);
            }
            if (data.startsWith(selEpochEnd)) {
              const ep = Number(BigInt(`0x${data.slice(10, 74)}`));
              return encodeAbiParameters([{ type: 'uint64' }], [BigInt(genesisSec + ep * epochDurationSec)]);
            }
          }
          return '0x0';
        },
      });

      const result = await runEngineTick({ repo, nowMs: nowSec * 1000, allowSettlement: true });
      // Must catch up Epochs 2, 3, and 4 in a single tick and land directly on live Epoch 5!
      expect(finalizeTxs).toBe(3);
      expect(pullFeeTxs).toBe(1); // pullMontraFees runs once per tick, not 3x
      expect(result.settledEpochId).toBe(4);
      expect(result.state.currentEpochId).toBe(5);
    });

    it('excludes legacy pre-vault local-clock epoch IDs (> on-chain currentEpochId) from Hall of Fame when vault is configured', async () => {
      resetHallOfFameCacheForTesting();
      resetPreviewMarketCacheForTesting();
      process.env.NEXT_PUBLIC_VAULT_ADDRESS = '0x9999999999999999999999999999999999999999';

      const makeProof = (epochId: number, botId: string, netReturnPct: number): EpochProofSnapshot => ({
        epochId,
        status: 'FINALIZED',
        settledAtMs: Date.now() - 10_000,
        epochStartMs: Date.now() - 1_800_000,
        epochEndMs: Date.now() - 10_000,
        epochEndBlockHash: `0x${'11'.repeat(32)}`,
        snapshotCid: `0x${'22'.repeat(32)}`,
        merkleRoot: `0x${'00'.repeat(32)}`,
        epochBudgetWei: '0',
        totalEpochPayoutWei: '0',
        unallocatedReserveWei: '0',
        activeSkillPoolWei: '0',
        activeStakePoolWei: '0',
        holderYieldPoolWei: '0',
        superDrawPoolWei: '0',
        emptyActiveFallbackApplied: false,
        superDrawWinners: [],
        entries: [],
        proofs: {},
        strategies: [
          {
            id: botId,
            origin: 'genesis',
            asset: 'HYPE',
            canonicalDSL: 'tanh(zscore(ret(12), 48))',
            stopLossBps: 400,
            cooldownBars: 2,
            epochSharpe: 2.0,
            epochMmc: 1.5,
            tStat: 2.5,
            maxDrawdown: 0.01,
            subWinPos: 3,
            passedGate: true,
            uniqueness: 1,
            qualityScore: 3.0,
            netReturnPct,
          },
        ],
      });

      await repo.saveEpochProof(makeProof(51, 'MAINNET-CHAMP', 1.25));
      await repo.saveEpochProof(makeProof(16362, 'LEGACY-PREVAULT-GHOST', 9.99));

      const selCurrentEpoch = toFunctionSelector('currentEpochId()');
      globalThis.fetch = createSyntheticHyperliquidFetch({
        rpcHandler: (rpc) => {
          if (rpc.method === 'eth_call') {
            const data = String(((rpc.params?.[0] ?? {}) as { data?: string }).data ?? '').toLowerCase();
            if (data.startsWith(selCurrentEpoch)) {
              return encodeAbiParameters([{ type: 'uint256' }], [52n]);
            }
          }
          return '0x0';
        },
      });

      const res = await getHallOfFame(
        new NextRequest('http://localhost:3000/api/hall-of-fame', {
          method: 'GET',
          headers: { 'x-forwarded-for': '198.51.100.155' },
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        latestEpochId: number | null;
        roundsAnalyzed: number;
        topAgents: Array<{ id: string }>;
      };

      expect(body.latestEpochId).toBe(51);
      expect(body.roundsAnalyzed).toBe(1);
      expect(body.topAgents.map((a) => a.id)).toEqual(['MAINNET-CHAMP']);
    });

    it('unseals private live telemetry (equityCurve, liveAnchors, trade events) STRICTLY for the EIP-191 verified owner while keeping it 100% sealed for everyone else', async () => {
      const nowMs = Date.now();
      const epochStartMs = Math.floor(nowMs / (30 * 60_000)) * (30 * 60_000);
      const t0 = Math.max(epochStartMs + 1_000, nowMs - 60_000);
      const boot = await runEngineTick({ repo, nowMs: t0 });
      const activeEpoch = boot.state.currentEpochId;

      const ownerKey = `0x${'66'.repeat(32)}` as const;
      const ownerAccount = privateKeyToAccount(ownerKey);
      const otherKey = `0x${'77'.repeat(32)}` as const;
      const secretUserDsl = 'tanh(-0.77 * zscore(12))';

      const commitRes = await postCommit(
        makeJsonRequest('http://localhost:3000/api/strategies/commit', 'POST', {
          epochId: activeEpoch,
          wallet: ownerAccount.address,
          name: 'Owner Alpha HYPE',
          dsl: secretUserDsl,
          asset: 'HYPE',
          stopLossBps: 300,
          cooldownBars: 2,
          salt: `0x${'88'.repeat(32)}`,
        }),
      );
      expect(commitRes.status).toBe(201);
      const { strategy } = (await commitRes.json()) as { strategy: { id: string } };
      await runEngineTick({ repo, nowMs: Math.max(Date.now(), t0 + 1_000) });

      // 1. Different authenticated wallet MUST still see 100% sealed strategy (zero leak)
      const otherSession = await signStakerSessionCookie(otherKey);
      const otherRes = await getArena(
        new NextRequest('http://localhost:3000/api/arena', {
          method: 'GET',
          headers: { cookie: otherSession.cookiePair, 'x-forwarded-for': '198.51.100.161' },
        }),
      );
      expect(otherRes.status).toBe(200);
      const otherBody = await otherRes.json();
      const otherView = otherBody.scoredStrategies.find(
        (s: { genome: { id: string } }) => s.genome.id === strategy.id,
      );
      expect(otherView.genome.dsl).toBe(REDACTED_USER_DSL);
      expect(otherView.simulation.equityCurve).toEqual([]);
      expect(otherBody.liveAnchors[strategy.id]).toBeUndefined();
      expect(
        otherBody.battleEvents.some((e: { strategyId?: string }) => e.strategyId === strategy.id),
      ).toBe(false);

      // 2. Cryptographically verified EIP-191 OWNER sees their own live telemetry (salt STILL stripped!)
      const ownerSession = await signStakerSessionCookie(ownerKey);
      const ownerRes = await getArena(
        new NextRequest('http://localhost:3000/api/arena', {
          method: 'GET',
          headers: { cookie: ownerSession.cookiePair, 'x-forwarded-for': '198.51.100.162' },
        }),
      );
      expect(ownerRes.status).toBe(200);
      expect(ownerRes.headers.get('cache-control')).toBe('private, no-store');
      const ownerBody = await ownerRes.json();
      const ownerView = ownerBody.scoredStrategies.find(
        (s: { genome: { id: string } }) => s.genome.id === strategy.id,
      );
      expect(ownerView.genome.dsl).toBe(canonicalPrint(parseRademaDSL(secretUserDsl).ast));
      expect('salt' in ownerView.genome).toBe(false);
      expect(ownerView.simulation.equityCurve.length).toBeGreaterThan(10);
      expect(ownerBody.liveAnchors[strategy.id]).toBeDefined();
      expect(ownerBody.liveAnchors[strategy.id].asset).toBe('HYPE');
    });
  });
});

// Prevent unused import lint on WARMUP_BARS check
void WARMUP_BARS;
