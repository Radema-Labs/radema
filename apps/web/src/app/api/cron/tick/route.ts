import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { runEngineTick, SettlementAbortError } from '@/lib/runtime/tick-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

function isAuthorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    if (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') {
      return false;
    }
    return true;
  }
  const authHeader = request.headers.get('authorization') ?? '';
  const expected = `Bearer ${secret}`;
  // Hash both values to fixed 32-byte digests so timingSafeEqual never leaks secret length.
  const actualDigest = crypto.createHash('sha256').update(authHeader, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(actualDigest, expectedDigest);
}

async function handleTick(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json(
      { error: 'Unauthorized' },
      { status: 401, headers: PRIVATE_NO_STORE },
    );
  }

  try {
    const result = await runEngineTick({ allowSettlement: true });
    return NextResponse.json(
      {
        ok: true,
        epochId: result.state.currentEpochId,
        lastTickAtMs: result.state.lastTickAtMs,
        marketStatus: result.state.marketStatus,
        marketError: result.state.marketError,
        activeStrategies: result.state.scoredStrategies.length,
        archiveCells: Object.keys(result.state.archive.cells).length,
        mutated: result.mutated,
        settledEpochId: result.settledEpochId,
      },
      { status: 200, headers: PRIVATE_NO_STORE },
    );
  } catch (err) {
    console.error('[RADEMA] /api/cron/tick failed:', err);
    if (err instanceof SettlementAbortError) {
      return NextResponse.json(
        { ok: false, error: 'Epoch settlement aborted due to upstream RPC failure' },
        { status: 502, headers: PRIVATE_NO_STORE },
      );
    }
    return NextResponse.json(
      { ok: false, error: 'Engine tick failed' },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }
}

export async function GET(request: NextRequest) {
  return handleTick(request);
}

export async function POST(request: NextRequest) {
  return handleTick(request);
}
