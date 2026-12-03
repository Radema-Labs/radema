import { NextRequest, NextResponse } from 'next/server';
import { ASSETS, DslParseError, type AssetSymbol } from '@radema/engine';
import {
  checkRateLimit,
  extractClientIp,
  readBoundedJsonBody,
} from '@/lib/runtime/rate-limit';
import { runPreviewSimulation } from '@/lib/runtime/tick-service';

export const dynamic = 'force-dynamic';

const ASSET_SET: ReadonlySet<string> = new Set(ASSETS);

interface PreviewBody {
  dsl?: unknown;
  asset?: unknown;
  stopLossBps?: unknown;
  cooldownBars?: unknown;
}

export async function POST(request: NextRequest) {
  const ip = extractClientIp(request);
  const limit = checkRateLimit('strategies:preview', ip, 20, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Rate limit exceeded (max 20 preview requests per minute)' },
      {
        status: 429,
        headers: { 'Retry-After': String(limit.retryAfterSec) },
      },
    );
  }

  const parsedBody = await readBoundedJsonBody(request);
  if (!parsedBody.ok) {
    return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
  }
  const rawBody = parsedBody.data;

  if (rawBody === null || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
  }
  const body = rawBody as PreviewBody;

  if (typeof body.dsl !== 'string' || body.dsl.trim().length === 0) {
    return NextResponse.json({ error: 'Field "dsl" must be a non-empty string' }, { status: 400 });
  }
  if (typeof body.asset !== 'string' || !ASSET_SET.has(body.asset)) {
    return NextResponse.json(
      { error: `Field "asset" must be one of ${ASSETS.join(', ')}` },
      { status: 400 },
    );
  }

  const stopLossBps = body.stopLossBps === undefined ? 200 : Number(body.stopLossBps);
  const cooldownBars = body.cooldownBars === undefined ? 4 : Number(body.cooldownBars);

  if (!Number.isInteger(stopLossBps) || stopLossBps < 0 || stopLossBps > 10_000) {
    return NextResponse.json(
      { error: 'Field "stopLossBps" must be an integer between 0 and 10000' },
      { status: 400 },
    );
  }
  if (!Number.isInteger(cooldownBars) || cooldownBars < 0 || cooldownBars > 1000) {
    return NextResponse.json(
      { error: 'Field "cooldownBars" must be an integer between 0 and 1000' },
      { status: 400 },
    );
  }

  try {
    const result = await runPreviewSimulation({
      dsl: body.dsl,
      asset: body.asset as AssetSymbol,
      stopLossBps,
      cooldownBars,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof DslParseError) {
      return NextResponse.json({ error: err.message, pos: err.pos }, { status: 400 });
    }
    console.error('[RADEMA] POST /api/strategies/preview failed:', err);
    return NextResponse.json({ error: 'Market preview temporarily unavailable' }, { status: 503 });
  }
}
