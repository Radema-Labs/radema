import { NextRequest, NextResponse } from 'next/server';
import { getRepository } from '@/lib/repo';
import { checkRateLimit, extractClientIp } from '@/lib/runtime/rate-limit';
import { resolveSpectatorIdentity } from '@/lib/runtime/pickem';
import { getHallOfFame } from '@/lib/runtime/hall-of-fame';

export const dynamic = 'force-dynamic';

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

export async function GET(request: NextRequest) {
  try {
    const ip = extractClientIp(request);
    const limit = checkRateLimit('hof:get', ip, 60, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded for Hall of Fame' },
        {
          status: 429,
          headers: {
            ...PRIVATE_NO_STORE,
            'Retry-After': String(limit.retryAfterSec),
          },
        },
      );
    }

    const repo = getRepository();
    const nowMs = Date.now();
    // Strictly read-only identity check: never mints or sets cookies on GET.
    const identity = resolveSpectatorIdentity(request, nowMs);
    const payload = await getHallOfFame(repo, identity.spectatorId, nowMs);
    return NextResponse.json(payload, { status: 200, headers: PRIVATE_NO_STORE });
  } catch (err) {
    console.error('[RADEMA] GET /api/hall-of-fame failed:', err);
    return NextResponse.json(
      { error: 'Failed to load Hall of Fame' },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }
}
