import { NextRequest, NextResponse } from 'next/server';
import { isAddress } from 'viem';
import {
  getRepository,
  type EpochProofSnapshot,
  type StateRepository,
} from '@/lib/repo';
import { checkRateLimit, extractClientIp } from '@/lib/runtime/rate-limit';

export const dynamic = 'force-dynamic';

const MAX_PG_INT32 = 2_147_483_647;
const MAX_PROOF_CACHE_ENTRIES = 32;
const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

// Per-repository LRU cache for immutable FINALIZED proofs only (isolates test repos cleanly).
const finalizedProofCache = new WeakMap<StateRepository, Map<number, EpochProofSnapshot>>();

function getCachedFinalizedProof(
  repo: StateRepository,
  epochId: number,
): EpochProofSnapshot | undefined {
  const repoCache = finalizedProofCache.get(repo);
  if (!repoCache) return undefined;
  const hit = repoCache.get(epochId);
  if (!hit) return undefined;
  repoCache.delete(epochId);
  repoCache.set(epochId, hit);
  return hit;
}

function setCachedFinalizedProof(
  repo: StateRepository,
  epochId: number,
  snapshot: EpochProofSnapshot,
): void {
  if (snapshot.status === 'PENDING') return;
  let repoCache = finalizedProofCache.get(repo);
  if (!repoCache) {
    repoCache = new Map<number, EpochProofSnapshot>();
    finalizedProofCache.set(repo, repoCache);
  }
  if (repoCache.has(epochId)) {
    repoCache.delete(epochId);
  } else if (repoCache.size >= MAX_PROOF_CACHE_ENTRIES) {
    const oldestKey = repoCache.keys().next().value;
    if (oldestKey !== undefined) {
      repoCache.delete(oldestKey);
    }
  }
  repoCache.set(epochId, snapshot);
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const ip = extractClientIp(request);
  const limit = checkRateLimit('epochs:proof', ip, 60, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Rate limit exceeded (max 60 epoch proof requests per minute)' },
      {
        status: 429,
        headers: {
          ...PRIVATE_NO_STORE,
          'Retry-After': String(limit.retryAfterSec),
        },
      },
    );
  }

  const { id } = await context.params;
  if (!/^\d+$/.test(id)) {
    return NextResponse.json(
      { error: 'Epoch id must be a positive integer' },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const epochId = Number(id);
  if (!Number.isInteger(epochId) || epochId < 1 || epochId > MAX_PG_INT32) {
    return NextResponse.json(
      { error: `Epoch id must be between 1 and ${MAX_PG_INT32}` },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  try {
    const repo = getRepository();
    let snapshot: EpochProofSnapshot | null = getCachedFinalizedProof(repo, epochId) ?? null;
    if (!snapshot) {
      snapshot = await repo.getEpochProof(epochId);
      if (!snapshot || snapshot.status === 'PENDING') {
        return NextResponse.json(
          { error: `No finalized proof snapshot found for epoch ${epochId}` },
          { status: 404, headers: PRIVATE_NO_STORE },
        );
      }
      setCachedFinalizedProof(repo, epochId, snapshot);
    }

    const rawWallet = request.nextUrl.searchParams.get('wallet')?.trim();
    let walletProof: {
      account: `0x${string}`;
      amountWei: string;
      proof: `0x${string}`[];
      entry: (typeof snapshot.entries)[number];
    } | null = null;

    if (rawWallet) {
      if (!isAddress(rawWallet)) {
        return NextResponse.json(
          { error: 'Invalid wallet query parameter' },
          { status: 400, headers: PRIVATE_NO_STORE },
        );
      }
      const lower = rawWallet.toLowerCase() as `0x${string}`;
      const entry = snapshot.entries.find((e) => e.account.toLowerCase() === lower);
      if (entry) {
        walletProof = {
          account: lower,
          amountWei: entry.amountWei,
          proof: snapshot.proofs[lower] ?? [],
          entry,
        };
      }
    }

    return NextResponse.json(
      {
        ...snapshot,
        walletProof,
      },
      { status: 200, headers: PRIVATE_NO_STORE },
    );
  } catch (err) {
    console.error('[RADEMA] GET /api/epochs/[id]/proof failed:', err);
    return NextResponse.json(
      { error: 'Failed to load epoch proof' },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }
}
