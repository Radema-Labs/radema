import crypto from 'node:crypto';
import type { NextRequest } from 'next/server';
import type {
  ArenaState,
  EpochProofStrategy,
  PickemRecord,
  SerializedScoredStrategy,
  StateRepository,
} from '@/lib/repo/types';
import { getVerifiedSessionWallet } from '@/lib/runtime/auth-session';
import { REDACTED_USER_DSL } from '@/lib/runtime/tick-service';

export const SPECTATOR_COOKIE_NAME = 'radema_spectator';
export const SPECTATOR_COOKIE_TTL_SEC = 31_536_000; // 1 year
export const PICKEM_OPEN_WINDOW_MS = 5 * 60_000; // 5 minutes anti-sniping cutoff

const DEV_FALLBACK_SECRET = 'radema-local-dev-auth-session-secret-v1';
const SPECTATOR_ID_HEX_RE = /^[0-9a-f]{32}$/;
const HMAC_HEX_RE = /^[0-9a-f]{64}$/;

export type SpectatorIdentityKind = 'wallet' | 'anon' | 'none';

export interface ResolvedSpectatorIdentity {
  spectatorId: string | null;
  identityKind: SpectatorIdentityKind;
  needsCookie: boolean;
}

export interface PickemWindow {
  currentEpochId: number;
  targetEpochId: number;
  isNextRound: boolean;
  locksAtMs: number;
  isOpen: boolean;
}

export type GradedPickStatus = 'QUEUED' | 'LIVE' | 'SETTLING' | 'BULLSEYE' | 'TOP3' | 'MISS';

export type PublicPickemRecord = Omit<PickemRecord, 'spectatorId'>;

export function stripSpectatorId(record: PickemRecord): PublicPickemRecord {
  const { spectatorId: _spectatorId, ...publicRecord } = record;
  return publicRecord;
}

export interface GradedPickemRecord extends PublicPickemRecord {
  status: GradedPickStatus;
  finalRank: number | null;
  points: number;
  winnerId: string | null;
}

export interface PickemStats {
  currentStreak: number;
  bestStreak: number;
  totalGraded: number;
  top3Hits: number;
  bullseyeHits: number;
  points: number;
  accuracyPct: number;
}

export interface PickemCrowdShare {
  count: number;
  pct: number;
}

export interface PickemCrowdDistribution {
  totalPicks: number;
  byStrategyId: Record<string, PickemCrowdShare>;
}

export interface ActiveRoundPickSummary extends PublicPickemRecord {
  liveRank: number | null;
  totalPublicBots: number;
}

export interface PickemApiResponse {
  ready: boolean;
  identityKind: SpectatorIdentityKind;
  window: PickemWindow | null;
  activeRoundPick: ActiveRoundPickSummary | null;
  targetRoundPick: PublicPickemRecord | null;
  activeCrowd: PickemCrowdDistribution;
  targetCrowd: PickemCrowdDistribution;
  stats: PickemStats;
  lastGraded: GradedPickemRecord | null;
  history: GradedPickemRecord[];
  serverTimeMs: number;
}

export const EMPTY_PICKEM_STATS: PickemStats = {
  currentStreak: 0,
  bestStreak: 0,
  totalGraded: 0,
  top3Hits: 0,
  bullseyeHits: 0,
  points: 0,
  accuracyPct: 0,
};

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
}

function resolveSigningSecret(): string {
  const configured =
    process.env.AUTH_SESSION_SECRET?.trim() || process.env.CRON_SECRET?.trim() || '';
  if (configured.length > 0) {
    return configured;
  }
  if (isProductionRuntime()) {
    throw new Error('AUTH_SESSION_SECRET or CRON_SECRET must be configured in production');
  }
  return DEV_FALLBACK_SECRET;
}

function signSpectatorId(idHex: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`spectator:${idHex}`)
    .digest('hex');
}

function timingSafeMatch(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function createSpectatorCookieValue(idHex: string): string {
  const normalized = idHex.toLowerCase();
  if (!SPECTATOR_ID_HEX_RE.test(normalized)) {
    throw new Error('Invalid spectator identifier format');
  }
  const secret = resolveSigningSecret();
  const sigHex = signSpectatorId(normalized, secret);
  return `${normalized}.${sigHex}`;
}

export function verifySpectatorCookieValue(rawValue: string): string | null {
  let secret: string;
  try {
    secret = resolveSigningSecret();
  } catch {
    return null;
  }

  const parts = rawValue.split('.');
  if (parts.length !== 2) return null;
  const [idHexRaw, sigHexRaw] = parts as [string, string];
  const idHex = idHexRaw.toLowerCase();
  const sigHex = sigHexRaw.toLowerCase();
  if (!SPECTATOR_ID_HEX_RE.test(idHex) || !HMAC_HEX_RE.test(sigHex)) {
    return null;
  }

  const expectedSig = signSpectatorId(idHex, secret);
  if (!timingSafeMatch(sigHex, expectedSig)) {
    return null;
  }
  return idHex;
}

export function createSpectatorCookieHeader(idHex: string): string {
  const value = createSpectatorCookieValue(idHex);
  const secure = isProductionRuntime() ? '; Secure' : '';
  return `${SPECTATOR_COOKIE_NAME}=${value}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SPECTATOR_COOKIE_TTL_SEC}${secure}`;
}

export function mintAnonSpectatorIdentity(): {
  spectatorId: string;
  cookieHeader: string;
} {
  const idHex = crypto.randomBytes(16).toString('hex');
  return {
    spectatorId: `anon:${idHex}`,
    cookieHeader: createSpectatorCookieHeader(idHex),
  };
}

export function resolveSpectatorIdentity(
  request: NextRequest,
  nowMs = Date.now(),
): ResolvedSpectatorIdentity {
  const verifiedWallet = getVerifiedSessionWallet(request, nowMs);
  if (verifiedWallet) {
    return {
      spectatorId: `wallet:${verifiedWallet.toLowerCase()}`,
      identityKind: 'wallet',
      needsCookie: false,
    };
  }

  const cookieVal = request.cookies.get(SPECTATOR_COOKIE_NAME)?.value;
  if (cookieVal) {
    const verifiedId = verifySpectatorCookieValue(cookieVal);
    if (verifiedId) {
      return {
        spectatorId: `anon:${verifiedId}`,
        identityKind: 'anon',
        needsCookie: false,
      };
    }
  }

  return {
    spectatorId: null,
    identityKind: 'none',
    needsCookie: true,
  };
}

export function resolvePickemWindow(
  state: Pick<ArenaState, 'currentEpochId' | 'epochStartMs' | 'epochEndMs'>,
  nowMs = Date.now(),
): PickemWindow {
  const openUntilMs = state.epochStartMs + PICKEM_OPEN_WINDOW_MS;
  if (nowMs < openUntilMs) {
    return {
      currentEpochId: state.currentEpochId,
      targetEpochId: state.currentEpochId,
      isNextRound: false,
      locksAtMs: openUntilMs,
      isOpen: true,
    };
  }
  const nextLocksAtMs = state.epochEndMs + PICKEM_OPEN_WINDOW_MS;
  return {
    currentEpochId: state.currentEpochId,
    targetEpochId: state.currentEpochId + 1,
    isNextRound: true,
    locksAtMs: nextLocksAtMs,
    isOpen: nowMs < nextLocksAtMs,
  };
}

function safeMetric(value: number): number {
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
}

export function rankPublicProofStrategies(
  strategies: readonly EpochProofStrategy[],
): EpochProofStrategy[] {
  return strategies
    .filter((s) => s.origin !== 'user')
    .sort((a, b) => {
      const qDiff = safeMetric(b.qualityScore) - safeMetric(a.qualityScore);
      if (qDiff !== 0) return qDiff;
      const rDiff = safeMetric(b.netReturnPct) - safeMetric(a.netReturnPct);
      if (rDiff !== 0) return rDiff;
      return a.id.localeCompare(b.id);
    });
}

export function rankLivePublicStrategies(
  strategies: readonly SerializedScoredStrategy[],
): SerializedScoredStrategy[] {
  return strategies
    .filter(
      (s) =>
        s.genome.origin !== 'user' &&
        s.genome.dsl.trim().length > 0 &&
        s.genome.dsl !== REDACTED_USER_DSL,
    )
    .sort((a, b) => {
      const qDiff = safeMetric(b.qualityScore) - safeMetric(a.qualityScore);
      if (qDiff !== 0) return qDiff;
      const rDiff =
        safeMetric(b.simulation.netReturnPct) - safeMetric(a.simulation.netReturnPct);
      if (rDiff !== 0) return rDiff;
      return a.genome.id.localeCompare(b.genome.id);
    });
}

export async function gradePickemHistory(
  picks: readonly PickemRecord[],
  currentEpochId: number,
  repo: Pick<StateRepository, 'getEpochProof'>,
): Promise<{
  history: GradedPickemRecord[];
  stats: PickemStats;
  lastGraded: GradedPickemRecord | null;
}> {
  if (picks.length === 0) {
    return {
      history: [],
      stats: { ...EMPTY_PICKEM_STATS },
      lastGraded: null,
    };
  }

  const pastEpochIds = Array.from(
    new Set(picks.filter((p) => p.epochId < currentEpochId).map((p) => p.epochId)),
  );

  const rankedByEpoch = new Map<number, EpochProofStrategy[]>();
  await Promise.all(
    pastEpochIds.map(async (epochId) => {
      const proof = await repo.getEpochProof(epochId);
      if (!proof || (proof.status ?? 'FINALIZED') === 'PENDING') {
        return;
      }
      rankedByEpoch.set(epochId, rankPublicProofStrategies(proof.strategies));
    }),
  );

  const gradedRecords: GradedPickemRecord[] = picks.map((pick) => {
    const publicPick = stripSpectatorId(pick);
    if (pick.epochId > currentEpochId) {
      return {
        ...publicPick,
        status: 'QUEUED',
        finalRank: null,
        points: 0,
        winnerId: null,
      };
    }

    if (pick.epochId === currentEpochId) {
      return {
        ...publicPick,
        status: 'LIVE',
        finalRank: null,
        points: 0,
        winnerId: null,
      };
    }

    const ranked = rankedByEpoch.get(pick.epochId);
    if (!ranked) {
      return {
        ...publicPick,
        status: 'SETTLING',
        finalRank: null,
        points: 0,
        winnerId: null,
      };
    }

    const winnerId = ranked[0]?.id ?? null;
    const foundIdx = ranked.findIndex((s) => s.id === pick.strategyId);
    const finalRank = foundIdx >= 0 ? foundIdx + 1 : null;

    if (finalRank === 1) {
      return {
        ...publicPick,
        status: 'BULLSEYE',
        finalRank,
        points: 2,
        winnerId,
      };
    }
    if (finalRank !== null && finalRank <= 3) {
      return {
        ...publicPick,
        status: 'TOP3',
        finalRank,
        points: 1,
        winnerId,
      };
    }
    return {
      ...publicPick,
      status: 'MISS',
      finalRank,
      points: 0,
      winnerId,
    };
  });

  const chronologicalGraded = gradedRecords
    .filter(
      (item) =>
        item.status === 'BULLSEYE' || item.status === 'TOP3' || item.status === 'MISS',
    )
    .sort((a, b) => a.epochId - b.epochId || a.createdAtMs - b.createdAtMs);

  let runningStreak = 0;
  let bestStreak = 0;
  let top3Hits = 0;
  let bullseyeHits = 0;
  let points = 0;

  for (const item of chronologicalGraded) {
    if (item.status === 'BULLSEYE') {
      runningStreak += 1;
      bestStreak = Math.max(bestStreak, runningStreak);
      top3Hits += 1;
      bullseyeHits += 1;
      points += 2;
    } else if (item.status === 'TOP3') {
      runningStreak += 1;
      bestStreak = Math.max(bestStreak, runningStreak);
      top3Hits += 1;
      points += 1;
    } else {
      runningStreak = 0;
    }
  }

  const totalGraded = chronologicalGraded.length;
  const stats: PickemStats = {
    currentStreak: runningStreak,
    bestStreak,
    totalGraded,
    top3Hits,
    bullseyeHits,
    points,
    accuracyPct: totalGraded > 0 ? Math.round((top3Hits / totalGraded) * 100) : 0,
  };

  const history = [...gradedRecords].sort(
    (a, b) => b.epochId - a.epochId || b.createdAtMs - a.createdAtMs,
  );
  const lastGraded =
    chronologicalGraded.length > 0
      ? (chronologicalGraded[chronologicalGraded.length - 1] ?? null)
      : null;

  return { history, stats, lastGraded };
}

export function computeCrowdDistribution(
  counts: Record<string, number>,
): PickemCrowdDistribution {
  let totalPicks = 0;
  const cleanEntries: Array<[string, number]> = [];
  for (const [strategyId, rawCount] of Object.entries(counts)) {
    const count = Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 0;
    if (count > 0) {
      totalPicks += count;
      cleanEntries.push([strategyId, count]);
    }
  }

  const byStrategyId: Record<string, PickemCrowdShare> = {};
  for (const [strategyId, count] of cleanEntries) {
    byStrategyId[strategyId] = {
      count,
      pct: totalPicks > 0 ? Math.round((count / totalPicks) * 100) : 0,
    };
  }

  return { totalPicks, byStrategyId };
}
