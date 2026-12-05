import { GENESIS_GENOMES, type AssetSymbol } from '@radema/engine';
import { REDACTED_USER_DSL } from '@/lib/api-types';
import { formatHypeWei, formatSignedPct, formatSignedUsd, formatUtcTime, truncateHash } from '@/lib/format';
import {
  buildFlexShareUrl,
  buildOgCardImagePath,
  buildXIntentUrl,
  sanitizeAgentId,
  sanitizeEpochId,
  sanitizeTerminalTab,
} from '@/lib/og/share-urls';
import {
  getRepository,
  type EpochProofSnapshot,
  type EpochProofStrategy,
  type SerializedScoredStrategy,
  type StateRepository,
} from '@/lib/repo';

export {
  buildFlexShareUrl,
  buildOgCardImagePath,
  buildXIntentUrl,
  sanitizeAgentId,
  sanitizeEpochId,
  sanitizeTerminalTab,
};

const BASE_NOTIONAL_USD = 10_000;

export interface SparklineGeometry {
  width: number;
  height: number;
  linePath: string;
  areaPath: string;
  lastX: number;
  lastY: number;
  zeroY: number | null;
  hasData: boolean;
}

export interface LiveAgentFlexCardData {
  kind: 'live_agent';
  agentId: string;
  agentName: string;
  asset: AssetSymbol;
  origin: string;
  rank: number;
  totalAgents: number;
  epochId: number;
  netReturnPct: number;
  pnl10kUsd: number;
  qualityScore: number;
  epochSharpe: number;
  passedGate: boolean;
  isFallbackBenchmark: boolean;
  sparkline: SparklineGeometry;
  shareTitle: string;
  shareDescription: string;
}

export interface SettledAgentFlexCardData {
  kind: 'settled_agent';
  epochId: number;
  agentId: string;
  agentName: string;
  asset: AssetSymbol;
  origin: string;
  rank: number;
  totalStrategies: number;
  netReturnPct: number;
  pnl10kUsd: number;
  qualityScore: number;
  epochSharpe: number;
  passedGate: boolean;
  merkleRootShort: string;
  totalEpochPayoutWei: string;
  totalEpochPayoutHype: string;
  windowLabel: string;
  shareTitle: string;
  shareDescription: string;
}

export interface SettledEpochFlexCardData {
  kind: 'settled_epoch';
  epochId: number;
  merkleRootShort: string;
  totalEpochPayoutWei: string;
  totalEpochPayoutHype: string;
  jackpotWinnersCount: number;
  strategiesCount: number;
  qualifiedCount: number;
  windowLabel: string;
  topAgentLabel: 'TOP WINNING AGENT' | 'HIGHEST OOS RETURN (0 QUALIFIED)';
  topAgentId: string | null;
  topAgentAsset: AssetSymbol | null;
  topAgentReturnPct: number | null;
  topAgentQualityScore: number | null;
  shareTitle: string;
  shareDescription: string;
}

export type FlexCardData =
  | LiveAgentFlexCardData
  | SettledAgentFlexCardData
  | SettledEpochFlexCardData;

export function buildSparklineGeometry(
  equityCurve: readonly number[],
  width = 430,
  height = 196,
  padX = 12,
  padY = 18,
): SparklineGeometry {
  const cleanPoints = equityCurve
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
    .map((v) => (v - 1) * 100);

  const plotW = Math.max(1, width - padX * 2);
  const plotH = Math.max(1, height - padY * 2);
  const midY = padY + plotH / 2;
  const bottomY = padY + plotH;

  if (cleanPoints.length < 2) {
    const linePath = `M${padX.toFixed(1)},${midY.toFixed(1)} L${(padX + plotW).toFixed(1)},${midY.toFixed(1)}`;
    const areaPath = `${linePath} L${(padX + plotW).toFixed(1)},${bottomY.toFixed(1)} L${padX.toFixed(1)},${bottomY.toFixed(1)} Z`;
    return {
      width,
      height,
      linePath,
      areaPath,
      lastX: padX + plotW,
      lastY: midY,
      zeroY: midY,
      hasData: false,
    };
  }

  let minVal = cleanPoints[0]!;
  let maxVal = cleanPoints[0]!;
  for (const val of cleanPoints) {
    if (val < minVal) minVal = val;
    if (val > maxVal) maxVal = val;
  }

  const isFlat = Math.abs(maxVal - minVal) < 1e-6;
  const minY = isFlat ? minVal - 0.5 : minVal - (maxVal - minVal) * 0.12;
  const maxY = isFlat ? maxVal + 0.5 : maxVal + (maxVal - minVal) * 0.12;
  const spanY = Math.max(1e-4, maxY - minY);
  const denomX = Math.max(1, cleanPoints.length - 1);

  const coords: string[] = [];
  let lastX = padX;
  let lastY = midY;
  for (let i = 0; i < cleanPoints.length; i += 1) {
    const x = padX + (i / denomX) * plotW;
    const val = cleanPoints[i]!;
    const y = isFlat ? midY : padY + ((maxY - val) / spanY) * plotH;
    coords.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
    lastX = x;
    lastY = y;
  }

  const linePath = coords.join(' ');
  const areaPath = `${linePath} L${lastX.toFixed(1)},${bottomY.toFixed(1)} L${padX.toFixed(1)},${bottomY.toFixed(1)} Z`;
  const zeroY =
    !isFlat && minY <= 0 && maxY >= 0
      ? padY + ((maxY - 0) / spanY) * plotH
      : isFlat && Math.abs(minVal) < 1e-6
        ? midY
        : null;

  return {
    width,
    height,
    linePath,
    areaPath,
    lastX,
    lastY,
    zeroY,
    hasData: true,
  };
}

function isPublicProtocolStrategy(strategy: SerializedScoredStrategy): boolean {
  if (strategy.genome.origin === 'user') return false;
  const dsl = strategy.genome.dsl?.trim() ?? '';
  if (dsl.length === 0 || dsl === REDACTED_USER_DSL) return false;
  return true;
}

function sortPublicLiveStrategies(
  strategies: readonly SerializedScoredStrategy[],
): SerializedScoredStrategy[] {
  return strategies
    .filter(isPublicProtocolStrategy)
    .sort(
      (a, b) =>
        b.qualityScore - a.qualityScore ||
        b.simulation.netReturnPct - a.simulation.netReturnPct ||
        a.genome.id.localeCompare(b.genome.id),
    );
}

function sortSettledProofStrategies(
  strategies: readonly EpochProofStrategy[],
): EpochProofStrategy[] {
  return [...strategies].sort(
    (a, b) =>
      b.qualityScore - a.qualityScore ||
      b.netReturnPct - a.netReturnPct ||
      a.id.localeCompare(b.id),
  );
}

function formatSettledWindow(proof: EpochProofSnapshot): string {
  if (proof.epochStartMs > 0 && proof.epochEndMs > proof.epochStartMs) {
    return `${formatUtcTime(proof.epochStartMs)} -> ${formatUtcTime(proof.epochEndMs)}`;
  }
  return '30m HyperCore 1m Window';
}

function resolveSettledCard(
  proof: EpochProofSnapshot,
  agentId: string | null,
): SettledAgentFlexCardData | SettledEpochFlexCardData {
  const sorted = sortSettledProofStrategies(proof.strategies);
  const merkleRootShort = truncateHash(proof.merkleRoot, 10, 8);
  const totalEpochPayoutHype = formatHypeWei(proof.totalEpochPayoutWei, 2);
  const windowLabel = formatSettledWindow(proof);

  if (agentId) {
    const matchedIdx = sorted.findIndex((s) => s.id === agentId);
    if (matchedIdx >= 0) {
      const strat = sorted[matchedIdx]!;
      const rank = matchedIdx + 1;
      const pnl10kUsd = BASE_NOTIONAL_USD * (strat.netReturnPct / 100);
      const retLabel = formatSignedPct(strat.netReturnPct, 2);
      const usdLabel = formatSignedUsd(pnl10kUsd, Math.abs(pnl10kUsd) >= 100 ? 0 : 2);
      return {
        kind: 'settled_agent',
        epochId: proof.epochId,
        agentId: strat.id,
        agentName: strat.id,
        asset: strat.asset,
        origin: strat.origin,
        rank,
        totalStrategies: sorted.length,
        netReturnPct: strat.netReturnPct,
        pnl10kUsd,
        qualityScore: strat.qualityScore,
        epochSharpe: strat.epochSharpe,
        passedGate: strat.passedGate,
        merkleRootShort,
        totalEpochPayoutWei: proof.totalEpochPayoutWei,
        totalEpochPayoutHype,
        windowLabel,
        shareTitle: `${strat.id} (${retLabel}) · Round #${proof.epochId} Verified · RADEMA`,
        shareDescription: `Rank #${rank} on ${strat.asset}-PERP (${usdLabel} on $10K, Quality ${strat.qualityScore.toFixed(2)}). Settled on-chain with Merkle root ${merkleRootShort}.`,
      };
    }
  }

  const leader = sorted[0] ?? null;
  const qualifiedCount = sorted.filter((s) => s.passedGate).length;
  let zeroPayout = false;
  try {
    zeroPayout = BigInt(proof.totalEpochPayoutWei) === 0n;
  } catch {
    zeroPayout = proof.totalEpochPayoutWei.trim() === '0';
  }
  const noQualifiedPayout = zeroPayout && qualifiedCount === 0;
  const topAgentLabel = noQualifiedPayout
    ? 'HIGHEST OOS RETURN (0 QUALIFIED)'
    : 'TOP WINNING AGENT';

  const leaderSuffix = leader
    ? noQualifiedPayout
      ? ` · Highest OOS return ${leader.id} (${formatSignedPct(leader.netReturnPct, 2)}, 0 qualified)`
      : ` · Top agent ${leader.id} (${formatSignedPct(leader.netReturnPct, 2)})`
    : '';

  return {
    kind: 'settled_epoch',
    epochId: proof.epochId,
    merkleRootShort,
    totalEpochPayoutWei: proof.totalEpochPayoutWei,
    totalEpochPayoutHype,
    jackpotWinnersCount: proof.superDrawWinners.length,
    strategiesCount: sorted.length,
    qualifiedCount,
    windowLabel,
    topAgentLabel,
    topAgentId: leader?.id ?? null,
    topAgentAsset: leader?.asset ?? null,
    topAgentReturnPct: leader ? leader.netReturnPct : null,
    topAgentQualityScore: leader ? leader.qualityScore : null,
    shareTitle: `Round #${proof.epochId} Settled · ${totalEpochPayoutHype} HYPE Paid · RADEMA`,
    shareDescription: `Verified on-chain Merkle proof ${merkleRootShort} with ${proof.superDrawWinners.length} Jackpot winner${proof.superDrawWinners.length === 1 ? '' : 's'}${leaderSuffix}.`,
  };
}

export async function resolveFlexCardData(
  input: {
    agentId?: string | null;
    epochId?: number | string | null;
  } = {},
  repoOverride?: StateRepository,
): Promise<FlexCardData> {
  const safeAgentId = sanitizeAgentId(input.agentId);
  const safeEpochId = sanitizeEpochId(input.epochId);
  const repo = getRepository(repoOverride);

  // Mode 1: Settled epoch proof card (strictly FINALIZED proofs only; never expose PENDING proofs).
  if (safeEpochId !== null) {
    const proof = await repo.getEpochProof(safeEpochId);
    if (proof && proof.status !== 'PENDING') {
      return resolveSettledCard(proof, safeAgentId);
    }
  }

  // Mode 2: Live public protocol agent card (strictly origin !== 'user').
  const state = await repo.getArenaState();
  const publicStrategies = sortPublicLiveStrategies(state?.scoredStrategies ?? []);

  if (publicStrategies.length > 0) {
    let matchedIdx = safeAgentId
      ? publicStrategies.findIndex((s) => s.genome.id === safeAgentId)
      : 0;
    if (matchedIdx < 0) {
      matchedIdx = 0;
    }

    const selected = publicStrategies[matchedIdx]!;
    const rank = matchedIdx + 1;
    const netReturnPct = Number.isFinite(selected.simulation.netReturnPct)
      ? selected.simulation.netReturnPct
      : 0;
    const pnl10kUsd = BASE_NOTIONAL_USD * (netReturnPct / 100);
    const epochId = state && state.currentEpochId > 0 ? state.currentEpochId : 1;
    const retLabel = formatSignedPct(netReturnPct, 2);
    const usdLabel = formatSignedUsd(pnl10kUsd, Math.abs(pnl10kUsd) >= 100 ? 0 : 2);

    return {
      kind: 'live_agent',
      agentId: selected.genome.id,
      agentName: selected.genome.name,
      asset: selected.genome.asset,
      origin: selected.genome.origin,
      rank,
      totalAgents: publicStrategies.length,
      epochId,
      netReturnPct,
      pnl10kUsd,
      qualityScore: Number.isFinite(selected.qualityScore) ? selected.qualityScore : 0,
      epochSharpe: Number.isFinite(selected.epochSharpe) ? selected.epochSharpe : 0,
      passedGate: selected.passedGate,
      isFallbackBenchmark: false,
      sparkline: buildSparklineGeometry(selected.simulation.equityCurve),
      shareTitle: `${selected.genome.name} (${retLabel}) · Rank #${rank} Live · RADEMA`,
      shareDescription: `Beat ${selected.genome.name} on ${selected.genome.asset}-PERP: ${retLabel} (${usdLabel} on $10K) · Sharpe ${selected.epochSharpe.toFixed(2)} · Verified out-of-sample on HyperCore 1m.`,
    };
  }

  // Cold-start fallback when arena state has not ticked yet: Genesis #1 benchmark card.
  const benchmark = GENESIS_GENOMES[0]!;
  return {
    kind: 'live_agent',
    agentId: benchmark.id,
    agentName: benchmark.name,
    asset: benchmark.asset,
    origin: benchmark.origin,
    rank: 1,
    totalAgents: GENESIS_GENOMES.length,
    epochId: state && state.currentEpochId > 0 ? state.currentEpochId : 1,
    netReturnPct: 0,
    pnl10kUsd: 0,
    qualityScore: 0,
    epochSharpe: 0,
    passedGate: true,
    isFallbackBenchmark: true,
    sparkline: buildSparklineGeometry([]),
    shareTitle: `${benchmark.name} · RADEMA Autonomous Agent Arena`,
    shareDescription: `Clone and beat ${benchmark.name} on ${benchmark.asset}-PERP in RADEMA's verified 30-minute out-of-sample arena.`,
  };
}
