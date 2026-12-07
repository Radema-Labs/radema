import { NextRequest, NextResponse } from 'next/server';
import { GENESIS_GENOMES, type AssetSymbol } from '@radema/engine';
import { getRepository, type ArenaState, type StateRepository } from '@/lib/repo';
import { sanitizeAgentId } from '@/lib/og/share-urls';
import {
  checkRateLimit,
  extractClientIp,
  readBoundedJsonBody,
} from '@/lib/runtime/rate-limit';
import { REDACTED_USER_DSL } from '@/lib/runtime/tick-service';
import {
  computeCrowdDistribution,
  EMPTY_PICKEM_STATS,
  gradePickemHistory,
  mintAnonSpectatorIdentity,
  rankLivePublicStrategies,
  resolvePickemWindow,
  resolveSpectatorIdentity,
  stripSpectatorId,
  type ActiveRoundPickSummary,
  type PickemApiResponse,
  type SpectatorIdentityKind,
} from '@/lib/runtime/pickem';

export const dynamic = 'force-dynamic';

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

interface PickemSubmitBody {
  strategyId?: unknown;
  epochId?: unknown;
}

function buildColdStartPayload(
  identityKind: SpectatorIdentityKind,
  nowMs: number,
): PickemApiResponse {
  return {
    ready: false,
    identityKind,
    window: null,
    activeRoundPick: null,
    targetRoundPick: null,
    activeCrowd: { totalPicks: 0, byStrategyId: {} },
    targetCrowd: { totalPicks: 0, byStrategyId: {} },
    stats: { ...EMPTY_PICKEM_STATS },
    lastGraded: null,
    history: [],
    serverTimeMs: nowMs,
  };
}

async function buildPickemPayload(
  repo: StateRepository,
  state: ArenaState,
  spectatorId: string | null,
  identityKind: SpectatorIdentityKind,
  nowMs: number,
): Promise<PickemApiResponse> {
  const window = resolvePickemWindow(state, nowMs);

  const [activeCounts, targetCountsRaw, picks] = await Promise.all([
    repo.getPickemEpochCounts(window.currentEpochId),
    window.isNextRound
      ? repo.getPickemEpochCounts(window.targetEpochId)
      : Promise.resolve<Record<string, number> | null>(null),
    spectatorId ? repo.listPickemPicksBySpectator(spectatorId, 1_000) : Promise.resolve([]),
  ]);

  const activeCrowd = computeCrowdDistribution(activeCounts);
  const targetCrowd = targetCountsRaw
    ? computeCrowdDistribution(targetCountsRaw)
    : activeCrowd;

  const { history, stats, lastGraded } = await gradePickemHistory(
    picks,
    window.currentEpochId,
    repo,
  );

  const rawActivePick =
    picks.find((item) => item.epochId === window.currentEpochId) ?? null;
  const rawTargetPick =
    picks.find((item) => item.epochId === window.targetEpochId) ?? null;
  const targetRoundPick = rawTargetPick ? stripSpectatorId(rawTargetPick) : null;

  let activeRoundPick: ActiveRoundPickSummary | null = null;
  if (rawActivePick) {
    const rankedPublic = rankLivePublicStrategies(state.scoredStrategies);
    const rankIdx = rankedPublic.findIndex(
      (s) => s.genome.id === rawActivePick.strategyId,
    );
    activeRoundPick = {
      ...stripSpectatorId(rawActivePick),
      liveRank: rankIdx >= 0 ? rankIdx + 1 : null,
      totalPublicBots: rankedPublic.length,
    };
  }

  return {
    ready: true,
    identityKind,
    window,
    activeRoundPick,
    targetRoundPick,
    activeCrowd,
    targetCrowd,
    stats,
    lastGraded,
    history: history.slice(0, 50),
    serverTimeMs: nowMs,
  };
}

function resolveEligiblePublicBot(
  state: ArenaState,
  strategyId: string,
): { strategyId: string; strategyName: string; asset: AssetSymbol } | null {
  // Strictly forbid selecting any user-submitted strategy (even mid-epoch).
  const userMatch = state.scoredStrategies.find(
    (s) => s.genome.id === strategyId && s.genome.origin === 'user',
  );
  if (userMatch) {
    return null;
  }

  const livePublic = state.scoredStrategies.find(
    (s) =>
      s.genome.id === strategyId &&
      s.genome.origin !== 'user' &&
      s.genome.dsl.trim().length > 0 &&
      s.genome.dsl !== REDACTED_USER_DSL,
  );
  if (livePublic) {
    return {
      strategyId: livePublic.genome.id,
      strategyName: livePublic.genome.name,
      asset: livePublic.genome.asset,
    };
  }

  const genesisMatch = GENESIS_GENOMES.find((g) => g.id === strategyId);
  if (genesisMatch) {
    return {
      strategyId: genesisMatch.id,
      strategyName: genesisMatch.name,
      asset: genesisMatch.asset,
    };
  }

  return null;
}

export async function GET(request: NextRequest) {
  const ip = extractClientIp(request);
  const limit = checkRateLimit('pickem:read', ip, 60, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded (max 60 Pick'em read requests per minute)" },
      {
        status: 429,
        headers: {
          ...PRIVATE_NO_STORE,
          'Retry-After': String(limit.retryAfterSec),
        },
      },
    );
  }

  try {
    const repo = getRepository();
    const nowMs = Date.now();
    const identity = resolveSpectatorIdentity(request, nowMs);
    const state = await repo.getArenaState();

    if (!state || state.currentEpochId < 1 || state.epochEndMs <= state.epochStartMs) {
      return NextResponse.json(
        buildColdStartPayload(identity.identityKind, nowMs),
        { status: 200, headers: PRIVATE_NO_STORE },
      );
    }

    const payload = await buildPickemPayload(
      repo,
      state,
      identity.spectatorId,
      identity.identityKind,
      nowMs,
    );
    return NextResponse.json(payload, { status: 200, headers: PRIVATE_NO_STORE });
  } catch (err) {
    console.error('[RADEMA] GET /api/pickem failed:', err);
    return NextResponse.json(
      { error: "Failed to load Pick'em state" },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }
}

export async function POST(request: NextRequest) {
  const ip = extractClientIp(request);
  const limit = checkRateLimit('pickem:submit', ip, 15, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Rate limit exceeded (max 15 pick requests per minute)' },
      {
        status: 429,
        headers: {
          ...PRIVATE_NO_STORE,
          'Retry-After': String(limit.retryAfterSec),
        },
      },
    );
  }

  const parsedBody = await readBoundedJsonBody(request);
  if (!parsedBody.ok) {
    return NextResponse.json(
      { error: parsedBody.error },
      { status: parsedBody.status, headers: PRIVATE_NO_STORE },
    );
  }

  const rawBody = parsedBody.data;
  if (rawBody === null || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return NextResponse.json(
      { error: 'Request body must be a JSON object' },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }
  const body = rawBody as PickemSubmitBody;

  const strategyId = sanitizeAgentId(
    typeof body.strategyId === 'string' ? body.strategyId : null,
  );
  if (!strategyId) {
    return NextResponse.json(
      { error: 'Field "strategyId" must be a valid public agent ID' },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  let requestedEpochId: number | undefined;
  if (body.epochId !== undefined) {
    if (
      typeof body.epochId !== 'number' ||
      !Number.isInteger(body.epochId) ||
      body.epochId < 1
    ) {
      return NextResponse.json(
        { error: 'Field "epochId" must be a positive integer' },
        { status: 400, headers: PRIVATE_NO_STORE },
      );
    }
    requestedEpochId = body.epochId;
  }

  try {
    const repo = getRepository();
    const state = await repo.getArenaState();
    if (!state || state.currentEpochId < 1 || state.epochEndMs <= state.epochStartMs) {
      return NextResponse.json(
        { error: 'Arena state is initializing; please try again shortly' },
        { status: 503, headers: PRIVATE_NO_STORE },
      );
    }

    const nowMs = Date.now();
    const window = resolvePickemWindow(state, nowMs);

    if (!window.isOpen) {
      return NextResponse.json(
        {
          error: 'Pick window is locked while awaiting round rollover',
          code: 'PICKEM_LOCKED',
          targetEpochId: window.targetEpochId,
        },
        { status: 409, headers: PRIVATE_NO_STORE },
      );
    }

    if (requestedEpochId !== undefined && requestedEpochId !== window.targetEpochId) {
      return NextResponse.json(
        {
          error: 'Pick window for that round is locked',
          code: 'PICKEM_LOCKED',
          targetEpochId: window.targetEpochId,
        },
        { status: 409, headers: PRIVATE_NO_STORE },
      );
    }

    const eligible = resolveEligiblePublicBot(state, strategyId);
    if (!eligible) {
      return NextResponse.json(
        { error: "Only public protocol agents are eligible for Pick'em" },
        { status: 400, headers: PRIVATE_NO_STORE },
      );
    }

    const identity = resolveSpectatorIdentity(request, nowMs);
    let spectatorId = identity.spectatorId;
    let identityKind = identity.identityKind;
    let setCookieHeader: string | null = null;

    if (!spectatorId) {
      // Bound fresh anonymous spectator cookie mints per IP per 30m round to prevent cookie-drop crowd stuffing.
      const mintLimit = checkRateLimit('pickem:anon-mint', ip, 3, 30 * 60_000);
      if (!mintLimit.allowed) {
        return NextResponse.json(
          { error: "Too many new anonymous Pick'em sessions from this IP; try again next round" },
          {
            status: 429,
            headers: {
              ...PRIVATE_NO_STORE,
              'Retry-After': String(mintLimit.retryAfterSec),
            },
          },
        );
      }
      const minted = mintAnonSpectatorIdentity();
      spectatorId = minted.spectatorId;
      identityKind = 'anon';
      setCookieHeader = minted.cookieHeader;
    } else if (identityKind === 'wallet') {
      // Bound first-time wallet Pick'em identities per IP per 30m so throwaway zero-stake wallets cannot bypass anon limits.
      const priorWalletPicks = await repo.listPickemPicksBySpectator(spectatorId, 1);
      if (priorWalletPicks.length === 0) {
        const walletLimit = checkRateLimit('pickem:wallet-new', ip, 3, 30 * 60_000);
        if (!walletLimit.allowed) {
          return NextResponse.json(
            {
              error:
                "Too many new wallet Pick'em identities from this IP; try again next round",
            },
            {
              status: 429,
              headers: {
                ...PRIVATE_NO_STORE,
                'Retry-After': String(walletLimit.retryAfterSec),
              },
            },
          );
        }
      }
    }

    const saved = await repo.savePickemPick({
      spectatorId,
      epochId: window.targetEpochId,
      strategyId: eligible.strategyId,
      strategyName: eligible.strategyName,
      asset: eligible.asset,
      createdAtMs: nowMs,
    });

    if (!saved.created) {
      return NextResponse.json(
        {
          error: 'You already locked a pick for this round',
          code: 'ALREADY_PICKED',
          existingPick: stripSpectatorId(saved.record),
        },
        { status: 409, headers: PRIVATE_NO_STORE },
      );
    }

    const payload = await buildPickemPayload(
      repo,
      state,
      spectatorId,
      identityKind,
      nowMs,
    );

    const headers: Record<string, string> = { ...PRIVATE_NO_STORE };
    if (setCookieHeader) {
      headers['Set-Cookie'] = setCookieHeader;
    }

    return NextResponse.json(payload, { status: 201, headers });
  } catch (err) {
    console.error('[RADEMA] POST /api/pickem failed:', err);
    return NextResponse.json(
      { error: "Failed to lock Pick'em selection" },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }
}
