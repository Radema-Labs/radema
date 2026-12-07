import crypto from 'node:crypto';
import type { NextRequest } from 'next/server';
import { getAddress, isAddress, type Address } from 'viem';
import { getActiveChain } from '@/lib/chains';

export const SESSION_COOKIE_NAME = 'radema_staker_session';
export const SESSION_TTL_SEC = 6 * 60 * 60; // 6 hours (21600s)
export const NONCE_TTL_MS = 5 * 60 * 1000; // 5 minutes

const DEV_FALLBACK_SECRET = 'radema-local-dev-auth-session-secret-v1';
const MAX_CONSUMED_NONCES = 10_000;
const consumedNonces = new Map<string, number>();

function resolveAuthOrigin(): { domain: string; uri: string } {
  const raw = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return { domain: parsed.host, uri: parsed.origin };
      }
    } catch {
      // Fall through to canonical default domain/origin.
    }
  }
  return { domain: 'radema.xyz', uri: 'https://radema.xyz' };
}

function pruneConsumedNonces(nowMs: number): void {
  for (const [key, exp] of consumedNonces) {
    if (exp <= nowMs) {
      consumedNonces.delete(key);
    }
  }
  while (consumedNonces.size >= MAX_CONSUMED_NONCES) {
    const oldestKey = consumedNonces.keys().next().value;
    if (oldestKey === undefined) break;
    consumedNonces.delete(oldestKey);
  }
}

export function consumeAuthNonce(
  nonce: string,
  expiresAtMs: number,
  nowMs = Date.now(),
): boolean {
  const existingExp = consumedNonces.get(nonce);
  if (existingExp !== undefined && existingExp > nowMs) {
    return false;
  }
  if (consumedNonces.size >= MAX_CONSUMED_NONCES) {
    pruneConsumedNonces(nowMs);
  }
  consumedNonces.set(nonce, expiresAtMs);
  return true;
}

export function resetConsumedAuthNoncesForTesting(): void {
  consumedNonces.clear();
}

export const MIN_AUTH_SESSION_SECRET_LENGTH = 32;

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
}

export function resolveSessionSecret(): string {
  const configured = process.env.AUTH_SESSION_SECRET?.trim() ?? '';
  if (isProductionRuntime()) {
    if (configured.length < MIN_AUTH_SESSION_SECRET_LENGTH) {
      throw new Error(
        `AUTH_SESSION_SECRET must be configured with at least ${MIN_AUTH_SESSION_SECRET_LENGTH} characters in production (CRON_SECRET fallback is disabled)`,
      );
    }
    return configured;
  }
  if (configured.length > 0) {
    return configured;
  }
  return DEV_FALLBACK_SECRET;
}

function hmacSign(purpose: 'nonce' | 'session', payloadB64: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${purpose}:${payloadB64}`)
    .digest('base64url');
}

function timingSafeMatch(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

interface NoncePayload {
  w: string; // lowercase wallet
  n: string; // random hex nonce
  exp: number; // unix ms
}

interface SessionPayload {
  w: string; // lowercase wallet
  exp: number; // unix ms
}

export function buildChallengeMessage(params: {
  wallet: Address;
  nonce: string;
  expiresAtMs: number;
  domain?: string;
  uri?: string;
  chainId?: number;
}): string {
  const checksumWallet = getAddress(params.wallet);
  const expiresIso = new Date(params.expiresAtMs).toISOString();
  const origin = resolveAuthOrigin();
  const domain = params.domain ?? origin.domain;
  const uri = params.uri ?? origin.uri;
  const chainId = params.chainId ?? getActiveChain().id;
  return [
    'RADEMA Staker Verification',
    `Domain: ${domain}`,
    `URI: ${uri}`,
    `Chain ID: ${chainId}`,
    `Wallet: ${checksumWallet}`,
    `Nonce: ${params.nonce}`,
    `Expires: ${expiresIso}`,
    'No gas or token approval required.',
  ].join('\n');
}

export function createAuthChallenge(
  wallet: Address,
  nowMs = Date.now(),
): {
  message: string;
  nonceToken: string;
  expiresAtMs: number;
} {
  const secret = resolveSessionSecret();
  const normalizedWallet = wallet.toLowerCase() as Address;
  const nonce = crypto.randomBytes(16).toString('hex');
  const expiresAtMs = nowMs + NONCE_TTL_MS;

  const payload: NoncePayload = {
    w: normalizedWallet,
    n: nonce,
    exp: expiresAtMs,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = hmacSign('nonce', payloadB64, secret);
  const nonceToken = `${payloadB64}.${sig}`;

  const message = buildChallengeMessage({
    wallet: normalizedWallet,
    nonce,
    expiresAtMs,
  });

  return { message, nonceToken, expiresAtMs };
}

export function verifyAuthChallengeToken(
  nonceToken: string,
  wallet: Address,
  nowMs = Date.now(),
):
  | { ok: true; message: string; wallet: Address; nonce: string; expiresAtMs: number }
  | { ok: false; error: string } {
  let secret: string;
  try {
    secret = resolveSessionSecret();
  } catch {
    return { ok: false, error: 'Auth session secret not configured' };
  }

  const parts = nonceToken.split('.');
  if (parts.length !== 2) {
    return { ok: false, error: 'Invalid challenge token format' };
  }
  const [payloadB64, providedSig] = parts as [string, string];
  if (!payloadB64 || !providedSig) {
    return { ok: false, error: 'Invalid challenge token format' };
  }

  const expectedSig = hmacSign('nonce', payloadB64, secret);
  if (!timingSafeMatch(providedSig, expectedSig)) {
    return { ok: false, error: 'Invalid challenge token signature' };
  }

  let parsed: Partial<NoncePayload>;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Partial<NoncePayload>;
  } catch {
    return { ok: false, error: 'Malformed challenge token payload' };
  }

  if (
    typeof parsed.w !== 'string' ||
    !isAddress(parsed.w) ||
    typeof parsed.n !== 'string' ||
    !/^[0-9a-f]{32}$/i.test(parsed.n) ||
    typeof parsed.exp !== 'number' ||
    !Number.isFinite(parsed.exp)
  ) {
    return { ok: false, error: 'Malformed challenge token payload' };
  }

  const normalizedWallet = wallet.toLowerCase() as Address;
  if (parsed.w.toLowerCase() !== normalizedWallet) {
    return { ok: false, error: 'Challenge wallet mismatch' };
  }

  if (nowMs > parsed.exp) {
    return { ok: false, error: 'Challenge expired; please request a new signature' };
  }

  const message = buildChallengeMessage({
    wallet: normalizedWallet,
    nonce: parsed.n,
    expiresAtMs: parsed.exp,
  });

  return {
    ok: true,
    message,
    wallet: normalizedWallet,
    nonce: parsed.n,
    expiresAtMs: parsed.exp,
  };
}

export function createSessionToken(wallet: Address, nowMs = Date.now()): string {
  const secret = resolveSessionSecret();
  const payload: SessionPayload = {
    w: wallet.toLowerCase(),
    exp: nowMs + SESSION_TTL_SEC * 1000,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = hmacSign('session', payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token: string, nowMs = Date.now()): Address | null {
  let secret: string;
  try {
    secret = resolveSessionSecret();
  } catch {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, providedSig] = parts as [string, string];
  if (!payloadB64 || !providedSig) return null;

  const expectedSig = hmacSign('session', payloadB64, secret);
  if (!timingSafeMatch(providedSig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    ) as Partial<SessionPayload>;
    if (
      typeof parsed.w !== 'string' ||
      !isAddress(parsed.w) ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp)
    ) {
      return null;
    }
    if (nowMs > parsed.exp) {
      return null;
    }
    return parsed.w.toLowerCase() as Address;
  } catch {
    return null;
  }
}

export function createSessionCookieHeader(wallet: Address, nowMs = Date.now()): string {
  const token = createSessionToken(wallet, nowMs);
  const secure = isProductionRuntime() ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL_SEC}${secure}`;
}

export function createLogoutCookieHeader(): string {
  const secure = isProductionRuntime() ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`;
}

export function getVerifiedSessionWallet(
  request: NextRequest,
  nowMs = Date.now(),
): Address | null {
  const cookieVal = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!cookieVal) return null;
  return verifySessionToken(cookieVal, nowMs);
}
