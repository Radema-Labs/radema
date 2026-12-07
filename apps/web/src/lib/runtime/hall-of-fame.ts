import crypto from 'node:crypto';
import { GENESIS_GENOMES, type AssetSymbol, type StrategyOrigin } from '@radema/engine';
import { truncateAddress } from '@/lib/format';
import type {
  EpochProofSnapshot,
  EpochProofStrategy,
  StateRepository,
  StoredPickemRecord,
} from '@/lib/repo/types';
import { rankPublicProofStrategies } from '@/lib/runtime/pickem';
import { getConfiguredVaultAddress, resolveNextEpochIdForArena } from '@/lib/runtime/tick-service';

export const MAX_HOF_EPOCHS = 48;
export const MAX_HOF_ROWS = 15;
export const HOF_CACHE_TTL_MS = 30_000;

const MAX_PICKEM_PROOF_EPOCHS = 96;

export interface HallOfFameAgentEntry {
  rank: number;
  id: string;
  name: string;
  asset: AssetSymbol;
  origin: StrategyOrigin;
  wallet: string | null;
  wins: number;
  podiums: number;
  rounds: number;
  cumulativeReturnPct: number;
  bestRoundPct: number;
  avgQualityScore: number;
  latestEpochId: number;
  canonicalDSL: string;
  stopLossBps: number;
  cooldownBars: number;
}

export interface HallOfFamePredictorEntry {
  rank: number;
  displayName: string;
  identityKind: 'wallet' | 'anon';
  isYou: boolean;
  points: number;
  currentStreak: number;
  bestStreak: number;
  bullseyeHits: number;
  top3Hits: number;
  totalGraded: number;
  accuracyPct: number;
}

export interface HallOfFameApiResponse {
  roundsAnalyzed: number;
  latestEpochId: number | null;
  topAgents: HallOfFameAgentEntry[];
  topPredictors: HallOfFamePredictorEntry[];
  generatedAtMs: number;
}

interface InternalPredictorRow {
  spectatorId: string;
  rank: number;
  displayName: string;
  identityKind: 'wallet' | 'anon';
  points: number;
  currentStreak: number;
  bestStreak: number;
  bullseyeHits: number;
  top3Hits: number;
  totalGraded: number;
  accuracyPct: number;
}

export interface HallOfFameAggregate {
  roundsAnalyzed: number;
  latestEpochId: number | null;
  topAgents: HallOfFameAgentEntry[];
  topPredictors: InternalPredictorRow[];
  generatedAtMs: number;
}

interface AgentAccumulator {
  id: string;
  name: string;
  asset: AssetSymbol;
  origin: StrategyOrigin;
  wallet: string | null;
  wins: number;
  podiums: number;
  rounds: number;
  equityProduct: number;
  bestRoundPct: number;
  qualitySum: number;
  latestEpochId: number;
  canonicalDSL: string;
  stopLossBps: number;
  cooldownBars: number;
}

interface CacheEntry {
  aggregate: HallOfFameAggregate;
  expiresAtMs: number;
}

let hofCache = new WeakMap<StateRepository, CacheEntry>();
let pendingHofPromises = new WeakMap<StateRepository, Promise<HallOfFameAggregate>>();

export function resetHallOfFameCacheForTesting(repo?: StateRepository): void {
  if (repo) {
    hofCache.delete(repo);
    pendingHofPromises.delete(repo);
  } else {
    hofCache = new WeakMap<StateRepository, CacheEntry>();
    pendingHofPromises = new WeakMap<StateRepository, Promise<HallOfFameAggregate>>();
  }
}

export function formatAnonymizedSpectatorHandle(spectatorId: string): {
  displayName: string;
  identityKind: 'wallet' | 'anon';
} {
  const normalized = spectatorId.trim().toLowerCase();
  if (normalized.startsWith('wallet:')) {
    const rawWallet = normalized.slice('wallet:'.length);
    return {
      displayName: truncateAddress(rawWallet),
      identityKind: 'wallet',
    };
  }
  const hashPrefix = crypto
    .createHash('sha256')
    .update(`radema:hof:${normalized}`, 'utf8')
    .digest('hex')
    .slice(0, 4)
    .toUpperCase();
  return {
    displayName: `Spectator #${hashPrefix}`,
    identityKind: 'anon',
  };
}

function safeMetric(value: number): number {
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
}

function rankAllProofStrategies(
  strategies: readonly EpochProofStrategy[],
): EpochProofStrategy[] {
  return [...strategies].sort((a, b) => {
    const qDiff = safeMetric(b.qualityScore) - safeMetric(a.qualityScore);
    if (qDiff !== 0) return qDiff;
    const rDiff = safeMetric(b.netReturnPct) - safeMetric(a.netReturnPct);
    if (rDiff !== 0) return rDiff;
    return a.id.localeCompare(b.id);
  });
}

export async function buildHallOfFameAggregate(
  repo: Pick<
    StateRepository,
    'listEpochIds' | 'getEpochProofsBatch' | 'listPickemPicksForEpochs' | 'getArenaState'
  >,
  nowMs = Date.now(),
): Promise<HallOfFameAggregate> {
  const [allEpochIds, arenaState] = await Promise.all([
    repo.listEpochIds(),
    repo.getArenaState().catch(() => null),
  ]);

  const vaultConfigured = getConfiguredVaultAddress() !== null;
  const maxValidVaultEpochId = vaultConfigured
    ? Math.max(0, (await resolveNextEpochIdForArena(arenaState?.currentEpochId ?? 0)) - 1)
    : null;

  const sortedEpochIdsDesc = [...allEpochIds]
    .filter(
      (id) =>
        Number.isInteger(id) &&
        id > 0 &&
        (maxValidVaultEpochId === null || maxValidVaultEpochId === 0 || id <= maxValidVaultEpochId),
    )
    .sort((a, b) => b - a);
  const allEpochIdSet = new Set(sortedEpochIdsDesc);

  const agentEpochIds = sortedEpochIdsDesc.slice(0, MAX_HOF_EPOCHS);
  // Restrict Pick'em queries strictly to FINALIZED epochs via a single bounded window query
  // (per-epoch ASC cap prevents both cross-epoch and late-window intra-epoch Sybil eviction).
  const pickemEpochIds = sortedEpochIdsDesc.slice(0, MAX_PICKEM_PROOF_EPOCHS);
  const perEpochPickCap = Math.min(250, Math.ceil(5_000 / Math.max(1, pickemEpochIds.length)));

  const [picks, rawAgentProofs] = await Promise.all([
    pickemEpochIds.length > 0
      ? repo.listPickemPicksForEpochs(pickemEpochIds, 5_000, perEpochPickCap)
      : Promise.resolve<StoredPickemRecord[]>([]),
    agentEpochIds.length > 0
      ? repo.getEpochProofsBatch(agentEpochIds)
      : Promise.resolve<EpochProofSnapshot[]>([]),
  ]);

  const agentFinalizedProofs = rawAgentProofs.filter(
    (proof) => (proof.status ?? 'FINALIZED') !== 'PENDING',
  );

  const finalizedProofByEpoch = new Map<number, EpochProofSnapshot>();
  for (const proof of agentFinalizedProofs) {
    finalizedProofByEpoch.set(proof.epochId, proof);
  }

  // Friendly name lookup for agents that already appeared in FINALIZED proofs.
  const nameById = new Map<string, string>();
  for (const genesis of GENESIS_GENOMES) {
    nameById.set(genesis.id, genesis.name);
  }
  if (arenaState) {
    for (const node of arenaState.lineageNodes ?? []) {
      if (node.name && !nameById.has(node.id)) {
        nameById.set(node.id, node.name);
      }
    }
    for (const genome of arenaState.genomes ?? []) {
      if (genome.name) {
        nameById.set(genome.id, genome.name);
      }
    }
    for (const scored of arenaState.scoredStrategies ?? []) {
      if (scored.genome?.name) {
        nameById.set(scored.genome.id, scored.genome.name);
      }
    }
  }

  // Process finalized rounds chronologically ascending so latest metadata reflects the newest settled round.
  const agentProofsAsc = [...agentFinalizedProofs].sort((a, b) => a.epochId - b.epochId);
  const agentMap = new Map<string, AgentAccumulator>();

  for (const proof of agentProofsAsc) {
    const ranked = rankAllProofStrategies(proof.strategies);
    for (let idx = 0; idx < ranked.length; idx += 1) {
      const strat = ranked[idx]!;
      const rank = idx + 1;
      const netRet = Number.isFinite(strat.netReturnPct) ? strat.netReturnPct : 0;
      const quality = Number.isFinite(strat.qualityScore) ? strat.qualityScore : 0;
      const truncatedWallet = strat.wallet ? truncateAddress(strat.wallet) : null;
      const existing = agentMap.get(strat.id);

      if (!existing) {
        agentMap.set(strat.id, {
          id: strat.id,
          name:
            nameById.get(strat.id) ??
            (strat.origin === 'user' && truncatedWallet ? `Agent ${truncatedWallet}` : strat.id),
          asset: strat.asset,
          origin: strat.origin,
          wallet: truncatedWallet,
          wins: rank === 1 ? 1 : 0,
          podiums: rank <= 3 ? 1 : 0,
          rounds: 1,
          equityProduct: Math.max(0.01, 1 + netRet / 100),
          bestRoundPct: netRet,
          qualitySum: quality,
          latestEpochId: proof.epochId,
          canonicalDSL: strat.canonicalDSL,
          stopLossBps: strat.stopLossBps,
          cooldownBars: strat.cooldownBars,
        });
      } else {
        existing.rounds += 1;
        if (rank === 1) existing.wins += 1;
        if (rank <= 3) existing.podiums += 1;
        existing.equityProduct *= Math.max(0.01, 1 + netRet / 100);
        if (netRet > existing.bestRoundPct) existing.bestRoundPct = netRet;
        existing.qualitySum += quality;
        existing.latestEpochId = proof.epochId;
        existing.asset = strat.asset;
        existing.origin = strat.origin;
        existing.wallet = truncatedWallet;
        existing.canonicalDSL = strat.canonicalDSL;
        existing.stopLossBps = strat.stopLossBps;
        existing.cooldownBars = strat.cooldownBars;
      }
    }
  }

  const topAgents: HallOfFameAgentEntry[] = Array.from(agentMap.values())
    .map((acc) => ({
      rank: 0,
      id: acc.id,
      name: acc.name,
      asset: acc.asset,
      origin: acc.origin,
      wallet: acc.wallet,
      wins: acc.wins,
      podiums: acc.podiums,
      rounds: acc.rounds,
      cumulativeReturnPct: (acc.equityProduct - 1) * 100,
      bestRoundPct: acc.bestRoundPct,
      avgQualityScore: acc.rounds > 0 ? acc.qualitySum / acc.rounds : 0,
      latestEpochId: acc.latestEpochId,
      canonicalDSL: acc.canonicalDSL,
      stopLossBps: acc.stopLossBps,
      cooldownBars: acc.cooldownBars,
    }))
    .sort((a, b) => {
      const aPositive = a.cumulativeReturnPct > 0 ? 1 : 0;
      const bPositive = b.cumulativeReturnPct > 0 ? 1 : 0;
      if (bPositive !== aPositive) return bPositive - aPositive;

      if (aPositive === 1) {
        if (b.wins !== a.wins) return b.wins - a.wins;
        if (b.avgQualityScore !== a.avgQualityScore) {
          return b.avgQualityScore - a.avgQualityScore;
        }
        if (b.cumulativeReturnPct !== a.cumulativeReturnPct) {
          return b.cumulativeReturnPct - a.cumulativeReturnPct;
        }
        if (b.podiums !== a.podiums) return b.podiums - a.podiums;
        return a.id.localeCompare(b.id);
      }

      if (b.wins !== a.wins) return b.wins - a.wins;
      if (b.podiums !== a.podiums) return b.podiums - a.podiums;
      if (b.bestRoundPct !== a.bestRoundPct) return b.bestRoundPct - a.bestRoundPct;
      if (b.cumulativeReturnPct !== a.cumulativeReturnPct) {
        return b.cumulativeReturnPct - a.cumulativeReturnPct;
      }
      if (b.avgQualityScore !== a.avgQualityScore) {
        return b.avgQualityScore - a.avgQualityScore;
      }
      return a.id.localeCompare(b.id);
    })
    .slice(0, MAX_HOF_ROWS)
    .map((entry, idx) => ({ ...entry, rank: idx + 1 }));

  // Load any additional finalized proofs needed to grade older picks (capped at MAX_PICKEM_PROOF_EPOCHS total).
  const remainingProofBudget = Math.max(0, MAX_PICKEM_PROOF_EPOCHS - finalizedProofByEpoch.size);
  if (remainingProofBudget > 0 && picks.length > 0) {
    const extraEpochSet = new Set<number>();
    for (const pick of picks) {
      if (
        allEpochIdSet.has(pick.epochId) &&
        !finalizedProofByEpoch.has(pick.epochId)
      ) {
        extraEpochSet.add(pick.epochId);
      }
    }
    const extraEpochIds = Array.from(extraEpochSet)
      .sort((a, b) => b - a)
      .slice(0, remainingProofBudget);
    if (extraEpochIds.length > 0) {
      const extraProofs = await repo.getEpochProofsBatch(extraEpochIds);
      for (const proof of extraProofs) {
        if ((proof.status ?? 'FINALIZED') !== 'PENDING') {
          finalizedProofByEpoch.set(proof.epochId, proof);
        }
      }
    }
  }

  // Grade Pick'em strictly against FINALIZED proofs using public protocol bots only (identical to pickem.ts).
  const publicRankedByEpoch = new Map<number, EpochProofStrategy[]>();
  for (const [epochId, proof] of finalizedProofByEpoch.entries()) {
    if ((proof.status ?? 'FINALIZED') === 'PENDING') continue;
    publicRankedByEpoch.set(epochId, rankPublicProofStrategies(proof.strategies));
  }

  const picksBySpectator = new Map<string, StoredPickemRecord[]>();
  for (const pick of picks) {
    if (!publicRankedByEpoch.has(pick.epochId)) continue;
    const normalizedId = pick.spectatorId.trim().toLowerCase();
    if (!normalizedId) continue;
    const list = picksBySpectator.get(normalizedId);
    if (list) {
      list.push(pick);
    } else {
      picksBySpectator.set(normalizedId, [pick]);
    }
  }

  const predictorRows: InternalPredictorRow[] = [];
  for (const [spectatorId, spectatorPicks] of picksBySpectator.entries()) {
    const sortedAsc = [...spectatorPicks].sort(
      (a, b) => a.epochId - b.epochId || a.createdAtMs - b.createdAtMs,
    );

    const seenEpochs = new Set<number>();
    let runningStreak = 0;
    let bestStreak = 0;
    let top3Hits = 0;
    let bullseyeHits = 0;
    let points = 0;
    let totalGraded = 0;

    for (const pick of sortedAsc) {
      if (seenEpochs.has(pick.epochId)) continue;
      seenEpochs.add(pick.epochId);

      const ranked = publicRankedByEpoch.get(pick.epochId);
      if (!ranked) continue;

      totalGraded += 1;
      const foundIdx = ranked.findIndex((s) => s.id === pick.strategyId);
      const finalRank = foundIdx >= 0 ? foundIdx + 1 : null;

      if (finalRank === 1) {
        runningStreak += 1;
        bestStreak = Math.max(bestStreak, runningStreak);
        top3Hits += 1;
        bullseyeHits += 1;
        points += 2;
      } else if (finalRank !== null && finalRank <= 3) {
        runningStreak += 1;
        bestStreak = Math.max(bestStreak, runningStreak);
        top3Hits += 1;
        points += 1;
      } else {
        runningStreak = 0;
      }
    }

    if (totalGraded === 0) continue;

    const { displayName, identityKind } = formatAnonymizedSpectatorHandle(spectatorId);
    predictorRows.push({
      spectatorId,
      rank: 0,
      displayName,
      identityKind,
      points,
      currentStreak: runningStreak,
      bestStreak,
      bullseyeHits,
      top3Hits,
      totalGraded,
      accuracyPct: Math.round((top3Hits / totalGraded) * 100),
    });
  }

  const topPredictors: InternalPredictorRow[] = predictorRows
    .sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      if (b.bestStreak !== a.bestStreak) return b.bestStreak - a.bestStreak;
      if (b.accuracyPct !== a.accuracyPct) return b.accuracyPct - a.accuracyPct;
      if (b.totalGraded !== a.totalGraded) return b.totalGraded - a.totalGraded;
      return a.displayName.localeCompare(b.displayName);
    })
    .slice(0, MAX_HOF_ROWS)
    .map((entry, idx) => ({ ...entry, rank: idx + 1 }));

  const latestEpochId =
    agentProofsAsc.length > 0
      ? (agentProofsAsc[agentProofsAsc.length - 1]?.epochId ?? null)
      : null;

  return {
    roundsAnalyzed: agentProofsAsc.length,
    latestEpochId,
    topAgents,
    topPredictors,
    generatedAtMs: nowMs,
  };
}

export function projectHallOfFameForCaller(
  aggregate: HallOfFameAggregate,
  callerSpectatorId: string | null,
): HallOfFameApiResponse {
  const normalizedCaller = callerSpectatorId
    ? callerSpectatorId.trim().toLowerCase()
    : null;

  // Strictly strip internal spectatorId before returning JSON to any caller.
  const topPredictors: HallOfFamePredictorEntry[] = aggregate.topPredictors.map((row) => ({
    rank: row.rank,
    displayName: row.displayName,
    identityKind: row.identityKind,
    isYou: normalizedCaller !== null && row.spectatorId === normalizedCaller,
    points: row.points,
    currentStreak: row.currentStreak,
    bestStreak: row.bestStreak,
    bullseyeHits: row.bullseyeHits,
    top3Hits: row.top3Hits,
    totalGraded: row.totalGraded,
    accuracyPct: row.accuracyPct,
  }));

  return {
    roundsAnalyzed: aggregate.roundsAnalyzed,
    latestEpochId: aggregate.latestEpochId,
    topAgents: aggregate.topAgents,
    topPredictors,
    generatedAtMs: aggregate.generatedAtMs,
  };
}

export async function getHallOfFame(
  repo: StateRepository,
  callerSpectatorId: string | null,
  nowMs = Date.now(),
): Promise<HallOfFameApiResponse> {
  const cached = hofCache.get(repo);
  if (cached && nowMs < cached.expiresAtMs) {
    return projectHallOfFameForCaller(cached.aggregate, callerSpectatorId);
  }

  let pending = pendingHofPromises.get(repo);
  if (!pending) {
    pending = buildHallOfFameAggregate(repo, nowMs)
      .then((aggregate) => {
        hofCache.set(repo, {
          aggregate,
          expiresAtMs: nowMs + HOF_CACHE_TTL_MS,
        });
        return aggregate;
      })
      .finally(() => {
        if (pendingHofPromises.get(repo) === pending) {
          pendingHofPromises.delete(repo);
        }
      });
    pendingHofPromises.set(repo, pending);
  }

  const aggregate = await pending;
  return projectHallOfFameForCaller(aggregate, callerSpectatorId);
}
