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

export function extractClientIp(request: NextRequest): string {
  if (process.env.VERCEL === '1') {
    const vercelForwarded = request.headers.get('x-vercel-forwarded-for');
    if (vercelForwarded) {
      const first = vercelForwarded.split(',')[0]?.trim();
      if (first) return first;
    }
  }

  if (process.env.TRUST_CF_CONNECTING_IP === '1') {
    const cfConnectingIp = request.headers.get('cf-connecting-ip')?.trim();
    if (cfConnectingIp) return cfConnectingIp;
  }

  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const hops = forwarded
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    // Trust the rightmost proxy-appended entry so client-prepended values cannot spoof IPs.
    const rightmost = hops[hops.length - 1];
    if (rightmost) return rightmost;
  }

  if (process.env.TRUST_X_REAL_IP === '1') {
    const realIp = request.headers.get('x-real-ip')?.trim();
    if (realIp) return realIp;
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
