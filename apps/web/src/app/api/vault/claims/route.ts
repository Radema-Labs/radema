import { NextRequest, NextResponse } from 'next/server';
import { isAddress } from 'viem';
import { getRepository } from '@/lib/repo';
import { checkRateLimit, extractClientIp } from '@/lib/runtime/rate-limit';

export const dynamic = 'force-dynamic';

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

export async function GET(request: NextRequest) {
  const ip = extractClientIp(request);
  const limit = checkRateLimit('vault:claims', ip, 30, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Rate limit exceeded for claims lookup' },
      {
        status: 429,
        headers: {
          ...PRIVATE_NO_STORE,
          'Retry-After': String(limit.retryAfterSec),
        },
      },
    );
  }

  const rawWallet = request.nextUrl.searchParams.get('wallet')?.trim() ?? '';
  if (!rawWallet || !isAddress(rawWallet)) {
    return NextResponse.json(
      { error: 'Query parameter "wallet" must be a valid EVM address' },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const wallet = rawWallet.toLowerCase() as `0x${string}`;

  try {
    const repo = getRepository();
    const claims = await repo.listEpochProofsForWallet(wallet);
    return NextResponse.json(
      { wallet, claims },
      { status: 200, headers: PRIVATE_NO_STORE },
    );
  } catch (err) {
    console.error('[RADEMA] GET /api/vault/claims failed:', err);
    return NextResponse.json(
      { error: 'Failed to load claimable epoch proofs' },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }
}
