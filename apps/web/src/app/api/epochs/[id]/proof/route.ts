import { NextRequest, NextResponse } from 'next/server';
import { isAddress } from 'viem';
import { getRepository } from '@/lib/repo';

export const dynamic = 'force-dynamic';

const MAX_PG_INT32 = 2_147_483_647;
const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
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
    const snapshot = await repo.getEpochProof(epochId);
    if (!snapshot || snapshot.status === 'PENDING') {
      return NextResponse.json(
        { error: `No finalized proof snapshot found for epoch ${epochId}` },
        { status: 404, headers: PRIVATE_NO_STORE },
      );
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
