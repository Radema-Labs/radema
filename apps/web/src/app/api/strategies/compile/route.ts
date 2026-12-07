import { NextRequest, NextResponse } from 'next/server';
import {
  ASSETS,
  canonicalPrint,
  compileThesisToStrategy,
  DslParseError,
  parseRademaDSL,
  THESIS_MAX_CHARS,
  type AssetSymbol,
} from '@radema/engine';
import { getVerifiedSessionWallet } from '@/lib/runtime/auth-session';
import {
  checkRateLimit,
  extractClientIp,
  MAX_JSON_BODY_BYTES,
  readBoundedJsonBody,
} from '@/lib/runtime/rate-limit';
import { checkStakerUnlocked } from '@/lib/runtime/tick-service';

export const dynamic = 'force-dynamic';

const ASSET_SET: ReadonlySet<string> = new Set(ASSETS);

interface CompileBody {
  thesis?: unknown;
  defaultAsset?: unknown;
  mode?: unknown;
}

export async function POST(request: NextRequest) {
  try {
    const ip = extractClientIp(request);
    const limit = checkRateLimit('strategies:compile', ip, 20, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded (max 20 thesis compile requests per minute)' },
        {
          status: 429,
          headers: { 'Retry-After': String(limit.retryAfterSec) },
        },
      );
    }

    const parsedBody = await readBoundedJsonBody(request, MAX_JSON_BODY_BYTES);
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
    const body = rawBody as CompileBody;

    if (typeof body.thesis !== 'string' || body.thesis.trim().length === 0) {
      return NextResponse.json(
        { error: 'Field "thesis" must be a non-empty string' },
        { status: 400 },
      );
    }

    const thesis = body.thesis.trim();
    if (thesis.length > THESIS_MAX_CHARS) {
      return NextResponse.json(
        { error: `Field "thesis" must be at most ${THESIS_MAX_CHARS} characters` },
        { status: 400 },
      );
    }

    let defaultAsset: AssetSymbol | undefined;
    if (body.defaultAsset !== undefined) {
      if (typeof body.defaultAsset !== 'string' || !ASSET_SET.has(body.defaultAsset)) {
        return NextResponse.json(
          { error: `Field "defaultAsset" must be one of ${ASSETS.join(', ')}` },
          { status: 400 },
        );
      }
      defaultAsset = body.defaultAsset as AssetSymbol;
    }

    // Default public unauthenticated requests to Tier 1 deterministic compilation ($0 cost, <2ms).
    const sessionWallet = getVerifiedSessionWallet(request);
    const isProduction = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
    const isAuthenticatedStaker = sessionWallet
      ? await checkStakerUnlocked(sessionWallet)
      : false;

    const requestedMode =
      body.mode === 'deterministic' || body.mode === 'llm' || body.mode === 'auto'
        ? body.mode
        : null;

    let mode: 'deterministic' | 'llm' | 'auto' = 'deterministic';
    if (isAuthenticatedStaker) {
      mode = requestedMode ?? 'auto';
    } else if (!isProduction && requestedMode && requestedMode !== 'deterministic') {
      mode = requestedMode;
    }

    if (sessionWallet && mode !== 'deterministic') {
      const walletLimit = checkRateLimit(
        'strategies:compile:llm',
        `wallet:${sessionWallet.toLowerCase()}`,
        12,
        3_600_000,
      );
      if (!walletLimit.allowed) {
        return NextResponse.json(
          { error: 'Wallet LLM compile rate limit exceeded (max 12 requests per hour)' },
          {
            status: 429,
            headers: { 'Retry-After': String(walletLimit.retryAfterSec) },
          },
        );
      }
    }

    const compiled = await compileThesisToStrategy({
      thesis,
      defaultAsset,
      mode,
      geminiApiKey: mode === 'deterministic' ? undefined : process.env.GEMINI_API_KEY,
      groqApiKey: mode === 'deterministic' ? undefined : process.env.GROQ_API_KEY,
    });

    const parsed = parseRademaDSL(compiled.dsl);
    const canonicalDSL = canonicalPrint(parsed.ast);

    return NextResponse.json(
      {
        canonicalDSL,
        asset: compiled.asset,
        stopLossBps: compiled.stopLossBps,
        cooldownBars: compiled.cooldownBars,
        name: compiled.name,
        clauses: compiled.clauses,
        tier: compiled.tier,
        rationale: compiled.rationale,
        astStats: {
          nodes: parsed.nodes,
          depth: parsed.depth,
        },
      },
      { status: 200 },
    );
  } catch (err) {
    if (err instanceof DslParseError) {
      return NextResponse.json({ error: err.message, pos: err.pos }, { status: 400 });
    }
    console.error('[RADEMA] POST /api/strategies/compile unexpected failure:', err);
    return NextResponse.json({ error: 'Thesis compilation failed' }, { status: 500 });
  }
}
