import { NextRequest, NextResponse } from 'next/server';
import { isAddress, verifyMessage, type Hex } from 'viem';
import {
  checkRateLimit,
  extractClientIp,
  readBoundedJsonBody,
} from '@/lib/runtime/rate-limit';
import {
  consumeAuthNonce,
  createSessionCookieHeader,
  verifyAuthChallengeToken,
} from '@/lib/runtime/auth-session';
import { checkStakerUnlocked } from '@/lib/runtime/tick-service';

export const dynamic = 'force-dynamic';

const SIGNATURE_HEX_RE = /^0x[0-9a-fA-F]{130,}$/;

export async function POST(request: NextRequest) {
  try {
    const ip = extractClientIp(request);
    const limit = checkRateLimit('auth:verify', ip, 20, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded for signature verification' },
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

    const { wallet, nonceToken, signature } = body as {
      wallet?: unknown;
      nonceToken?: unknown;
      signature?: unknown;
    };

    if (typeof wallet !== 'string' || !isAddress(wallet)) {
      return NextResponse.json(
        { error: 'Field "wallet" must be a valid EVM address' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    if (typeof nonceToken !== 'string' || nonceToken.trim().length === 0) {
      return NextResponse.json(
        { error: 'Field "nonceToken" is required' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    if (typeof signature !== 'string' || !SIGNATURE_HEX_RE.test(signature)) {
      return NextResponse.json(
        { error: 'Field "signature" must be a valid EIP-191 hex signature' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    const tokenCheck = verifyAuthChallengeToken(nonceToken.trim(), wallet);
    if (!tokenCheck.ok) {
      return NextResponse.json(
        { error: tokenCheck.error },
        { status: 401, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    let validSig = false;
    try {
      validSig = await verifyMessage({
        address: tokenCheck.wallet,
        message: tokenCheck.message,
        signature: signature as Hex,
      });
    } catch {
      validSig = false;
    }

    if (!validSig) {
      return NextResponse.json(
        { error: 'Signature verification failed for wallet' },
        { status: 401, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    if (!consumeAuthNonce(tokenCheck.nonce, tokenCheck.expiresAtMs)) {
      return NextResponse.json(
        { error: 'Challenge nonce already used; please request a new signature' },
        { status: 401, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    const unlocked = await checkStakerUnlocked(tokenCheck.wallet);
    const cookieHeader = createSessionCookieHeader(tokenCheck.wallet);

    return NextResponse.json(
      {
        ok: true,
        wallet: tokenCheck.wallet,
        unlocked,
      },
      {
        status: 200,
        headers: {
          'Set-Cookie': cookieHeader,
          'Cache-Control': 'private, no-store',
        },
      },
    );
  } catch (err) {
    console.error('[RADEMA] POST /api/auth/verify failed:', err);
    return NextResponse.json(
      { error: 'Failed to verify staker signature' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }
}
