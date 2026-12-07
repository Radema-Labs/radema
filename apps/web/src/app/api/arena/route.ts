import { NextRequest, NextResponse } from 'next/server';
import { getRepository } from '@/lib/repo';
import { getVerifiedSessionWallet } from '@/lib/runtime/auth-session';
import { checkRateLimit, extractClientIp } from '@/lib/runtime/rate-limit';
import {
  buildPublicBattleEvents,
  checkStakerUnlocked,
  LAZY_REFRESH_STALE_MS,
  redactQueuedStrategies,
  resolveNextEpochIdForArena,
  runEngineTick,
  sanitizeArenaStateForPublic,
} from '@/lib/runtime/tick-service';

export const dynamic = 'force-dynamic';

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

export async function GET(request: NextRequest) {
  try {
    const ip = extractClientIp(request);
    const limit = checkRateLimit('arena:get', ip, 120, 60_000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded for arena telemetry' },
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
    // Derive staker unlock STRICTLY from cryptographically verified EIP-191 session cookie (never ?wallet=).
    const verifiedWallet = getVerifiedSessionWallet(request);

    let state = await repo.getArenaState();
    const nowMs = Date.now();

    if (
      state === null ||
      state.lastTickAtMs === null ||
      nowMs - state.lastTickAtMs > LAZY_REFRESH_STALE_MS
    ) {
      // Never settle epochs from unauthenticated public GET /api/arena; only cron ticks settle.
      const tickResult = await runEngineTick({ repo, nowMs, allowSettlement: false });
      state = tickResult.state;
    }

    const [unlocked, nextEpochId] = await Promise.all([
      verifiedWallet ? checkStakerUnlocked(verifiedWallet) : Promise.resolve(false),
      resolveNextEpochIdForArena(state.currentEpochId),
    ]);

    // Include the live wall-clock epoch (nextEpochId - 1) while sequential catch-up lags behind
    // on-chain time so committed user strategies never vanish during round rollover.
    const queueEpochIds = new Set<number>();
    if (nextEpochId > 0) queueEpochIds.add(nextEpochId);
    if (nextEpochId - 1 > state.currentEpochId && nextEpochId - 1 > 0) {
      queueEpochIds.add(nextEpochId - 1);
    }
    const queuedEntries = (
      await Promise.all(Array.from(queueEpochIds).map((ep) => repo.getUserStrategies(ep)))
    ).flat();
    const queuedStrategies = redactQueuedStrategies(queuedEntries);
    const publicState = sanitizeArenaStateForPublic(state, unlocked, verifiedWallet);
    const battleEvents = buildPublicBattleEvents(state, queuedStrategies, verifiedWallet);

    return NextResponse.json(
      {
        ...publicState,
        queuedStrategies,
        battleEvents,
        unlocked,
        sessionWallet: verifiedWallet ?? null,
        ephemeral: repo.isEphemeral(),
      },
      { status: 200, headers: PRIVATE_NO_STORE },
    );
  } catch (err) {
    console.error('[RADEMA] GET /api/arena failed:', err);
    return NextResponse.json(
      { error: 'Failed to load arena state' },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }
}
