import { NextRequest, NextResponse } from 'next/server';
import {
  ASSETS,
  canonicalPrint,
  DslParseError,
  GENESIS_GENOMES,
  mutateWithOptionalLLM,
  parseRademaDSL,
  type AssetSymbol,
  type StrategyGenome,
} from '@radema/engine';
import { getRepository } from '@/lib/repo';
import { getVerifiedSessionWallet } from '@/lib/runtime/auth-session';
import {
  checkRateLimit,
  extractClientIp,
  MAX_JSON_BODY_BYTES,
  readBoundedJsonBody,
} from '@/lib/runtime/rate-limit';
import {
  checkStakerUnlocked,
  DIAGNOSTIC_PREVIEW_BADGE,
  runPreviewSimulation,
  type PreviewSimulationResult,
} from '@/lib/runtime/tick-service';

export const dynamic = 'force-dynamic';

const ASSET_SET: ReadonlySet<string> = new Set(ASSETS);

interface MutateBody {
  dsl?: unknown;
  asset?: unknown;
  stopLossBps?: unknown;
  cooldownBars?: unknown;
  seed?: unknown;
  mode?: unknown;
}

export async function POST(request: NextRequest) {
  try {
    const ip = extractClientIp(request);
    const limit = checkRateLimit('strategies:mutate', ip, 10, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded (max 10 mutation requests per minute)' },
        {
          status: 429,
          headers: { 'Retry-After': String(limit.retryAfterSec) },
        },
      );
    }

    const parsedBody = await readBoundedJsonBody(request, MAX_JSON_BODY_BYTES, {
      allowEmpty: true,
    });
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }

    const rawBody = parsedBody.data;
    if (rawBody === null || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return NextResponse.json(
        { error: 'Request body must be a JSON object' },
        { status: 400 },
      );
    }
    const body = rawBody as MutateBody;

    const parents: StrategyGenome[] = [];
    if (typeof body.dsl === 'string' && body.dsl.trim().length > 0) {
      try {
        const parsed = parseRademaDSL(body.dsl);
        const canonical = canonicalPrint(parsed.ast);
        const asset: AssetSymbol =
          typeof body.asset === 'string' && ASSET_SET.has(body.asset)
            ? (body.asset as AssetSymbol)
            : 'HYPE';
        const stopLossBps =
          typeof body.stopLossBps === 'number' && Number.isInteger(body.stopLossBps)
            ? Math.max(50, Math.min(1500, body.stopLossBps))
            : 300;
        const cooldownBars =
          typeof body.cooldownBars === 'number' && Number.isInteger(body.cooldownBars)
            ? Math.max(0, Math.min(30, body.cooldownBars))
            : 4;
        parents.push({
          id: 'USER-SEED',
          name: 'User Seed',
          description: 'User-provided parent strategy',
          asset,
          dsl: canonical,
          stopLossBps,
          cooldownBars,
          origin: 'user',
          generation: 0,
          parentIds: [],
        });
      } catch (err) {
        if (err instanceof DslParseError) {
          return NextResponse.json({ error: err.message, pos: err.pos }, { status: 400 });
        }
        return NextResponse.json({ error: 'Invalid parent DSL expression' }, { status: 400 });
      }
    }

    const repo = getRepository();
    const state = await repo.getArenaState().catch(() => null);
    const archiveParents = state
      ? Object.values(state.archive.cells)
          .filter((c) => c.genome.origin !== 'user')
          .sort((a, b) => b.fitness - a.fitness)
          .slice(0, 4)
          .map((c) => c.genome)
      : [];

    const fullParents: StrategyGenome[] =
      parents.length > 0
        ? [...parents, ...archiveParents, ...GENESIS_GENOMES]
        : archiveParents.length > 0
          ? [...archiveParents, ...GENESIS_GENOMES]
          : [...GENESIS_GENOMES];

    const seed =
      typeof body.seed === 'number' && Number.isFinite(body.seed)
        ? Math.trunc(body.seed) >>> 0
        : (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;

    // Default public unauthenticated calls to Tier-1 symbolic evolution to prevent LLM quota drain.
    const sessionWallet = getVerifiedSessionWallet(request);
    const isProduction = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
    const isAuthenticatedStaker = sessionWallet
      ? await checkStakerUnlocked(sessionWallet)
      : false;
    const requestedMode =
      body.mode === 'symbolic' || body.mode === 'llm' || body.mode === 'auto'
        ? body.mode
        : null;

    let mode: 'symbolic' | 'llm' | 'auto' = 'symbolic';
    if (isAuthenticatedStaker) {
      mode = requestedMode ?? 'auto';
    } else if (!isProduction && requestedMode && requestedMode !== 'symbolic') {
      mode = requestedMode;
    }

    if (sessionWallet && mode !== 'symbolic') {
      const walletLimit = checkRateLimit(
        'strategies:mutate:llm',
        `wallet:${sessionWallet.toLowerCase()}`,
        12,
        3_600_000,
      );
      if (!walletLimit.allowed) {
        return NextResponse.json(
          { error: 'Wallet LLM mutation rate limit exceeded (max 12 requests per hour)' },
          {
            status: 429,
            headers: { 'Retry-After': String(walletLimit.retryAfterSec) },
          },
        );
      }
    }

    const candidate = await mutateWithOptionalLLM({
      parents: fullParents,
      seed,
      mode,
      geminiApiKey: mode === 'symbolic' ? undefined : process.env.GEMINI_API_KEY,
      groqApiKey: mode === 'symbolic' ? undefined : process.env.GROQ_API_KEY,
    });

    const parsedChild = parseRademaDSL(candidate.genome.dsl);
    const canonicalDSL = canonicalPrint(parsedChild.ast);

    let preview: PreviewSimulationResult | null = null;
    let previewError: string | null = null;
    try {
      preview = await runPreviewSimulation({
        dsl: canonicalDSL,
        asset: candidate.genome.asset,
        stopLossBps: candidate.genome.stopLossBps,
        cooldownBars: candidate.genome.cooldownBars,
      });
    } catch (err) {
      console.error('[RADEMA] POST /api/strategies/mutate preview failed:', err);
      previewError = 'Market preview temporarily unavailable';
    }

    return NextResponse.json(
      {
        candidate,
        canonicalDSL,
        astStats: {
          nodes: parsedChild.nodes,
          depth: parsedChild.depth,
        },
        diagnosticBadge: DIAGNOSTIC_PREVIEW_BADGE,
        preview,
        previewError,
      },
      { status: 200 },
    );
  } catch (err) {
    console.error('[RADEMA] POST /api/strategies/mutate unexpected failure:', err);
    return NextResponse.json({ error: 'Strategy mutation failed' }, { status: 500 });
  }
}
