import type { NextRequest } from 'next/server';

interface Bucket {
  timestamps: number[];
  windowMs: number;
}

const MAX_BUCKETS = 2000;
const buckets = new Map<string, Bucket>();

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

function isPrivateOrLocalIp(ip: string): boolean {
  return (
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
    ip.startsWith('fc') ||
    ip.startsWith('fd') ||
    ip.startsWith('fe80:')
  );
}

export function extractClientIp(request: NextRequest): string {
  if (process.env.VERCEL === '1') {
    const vercelForwarded = request.headers.get('x-vercel-forwarded-for');
    if (vercelForwarded) {
      const first = vercelForwarded.split(',')[0]?.trim();
      if (first) return first;
    }
  }

  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;

  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const hops = forwarded
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    // Prefer the rightmost non-private proxy hop so spoofed leftmost values cannot bypass limits.
    for (let i = hops.length - 1; i >= 0; i -= 1) {
      const hop = hops[i]!;
      if (!isPrivateOrLocalIp(hop)) {
        return hop;
      }
    }
    const fallback = hops[hops.length - 1];
    if (fallback) return fallback;
  }

  return 'unknown';
}

function pruneBuckets(nowMs: number): void {
  for (const [key, bucket] of buckets) {
    const cutoff = nowMs - bucket.windowMs;
    const latest = bucket.timestamps[bucket.timestamps.length - 1];
    if (latest === undefined || latest <= cutoff) {
      buckets.delete(key);
    }
  }
  while (buckets.size >= MAX_BUCKETS) {
    const oldestKey = buckets.keys().next().value;
    if (oldestKey === undefined) break;
    buckets.delete(oldestKey);
  }
}

export function checkRateLimit(
  namespace: string,
  ip: string,
  limit: number,
  windowMs = 60_000,
  nowMs = Date.now(),
): RateLimitResult {
  const key = `${namespace}:${ip}`;
  const cutoff = nowMs - windowMs;
  const existing = buckets.get(key);
  if (!existing && buckets.size >= MAX_BUCKETS) {
    pruneBuckets(nowMs);
  }

  const bucket: Bucket = existing ?? { timestamps: [], windowMs };
  bucket.windowMs = windowMs;
  bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);

  if (bucket.timestamps.length >= limit) {
    const oldest = bucket.timestamps[0] ?? nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
    buckets.set(key, bucket);
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  bucket.timestamps.push(nowMs);
  buckets.set(key, bucket);
  return {
    allowed: true,
    remaining: Math.max(0, limit - bucket.timestamps.length),
    retryAfterSec: 0,
  };
}

export function resetRateLimitsForTesting(): void {
  buckets.clear();
}

export const MAX_JSON_BODY_BYTES = 16 * 1024;

export async function readBoundedJsonBody(
  request: NextRequest,
  maxBytes = MAX_JSON_BODY_BYTES,
  options?: { allowEmpty?: boolean },
): Promise<
  | { ok: true; data: unknown }
  | { ok: false; status: 400 | 413; error: string }
> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, status: 413, error: `Request body exceeds ${maxBytes} byte limit` };
    }
  }

  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, status: 400, error: 'Failed to read request body' };
  }

  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    return { ok: false, status: 413, error: `Request body exceeds ${maxBytes} byte limit` };
  }

  if (text.trim().length === 0) {
    if (options?.allowEmpty) {
      return { ok: true, data: {} };
    }
    return { ok: false, status: 400, error: 'Invalid JSON request body' };
  }

  try {
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON request body' };
  }
}
