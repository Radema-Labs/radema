import { NextRequest, NextResponse } from 'next/server';
import { isAddress } from 'viem';
import {
  checkRateLimit,
  extractClientIp,
  readBoundedJsonBody,
} from '@/lib/runtime/rate-limit';
import { createAuthChallenge } from '@/lib/runtime/auth-session';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const ip = extractClientIp(request);
    const limit = checkRateLimit('auth:nonce', ip, 20, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded for verification challenges' },
        {
          status: 429,
          headers: {
            'Retry-After': String(limit.retryAfterSec),
            'Cache-Control': 'private, no-store',
          },
        },
      );
    }

    const parsed = await readBoundedJsonBody(request);
    if (!parsed.ok) {
      return NextResponse.json(
        { error: parsed.error },
        { status: parsed.status, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    const body = parsed.data;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        { error: 'Request body must be a JSON object' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    const wallet = (body as { wallet?: unknown }).wallet;
    if (typeof wallet !== 'string' || !isAddress(wallet)) {
      return NextResponse.json(
        { error: 'Field "wallet" must be a valid EVM address' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    const { message, nonceToken, expiresAtMs } = createAuthChallenge(wallet);
    return NextResponse.json(
      { message, nonceToken, expiresAtMs },
      { status: 200, headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (err) {
    console.error('[RADEMA] POST /api/auth/nonce failed:', err);
    return NextResponse.json(
      { error: 'Failed to create staker verification challenge' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }
}
