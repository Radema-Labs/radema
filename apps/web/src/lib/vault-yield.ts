export interface StakerYieldSimulationInput {
  stakeRdma: number;
  currentTotalStakedWei: bigint;
  rewardRateScaledWei: bigint;
  streamPeriodFinishSec: number;
  nowSec: number;
  nextRoundPoolWei: bigint;
  hypePriceUsd?: number | null;
}

export interface StakerYieldSimulationResult {
  poolSharePct: number;
  passiveHypePerHour: number;
  passiveHypePerDay: number;
  passiveUsdPerDay: number | null;
  nextJackpotPoolHype: number;
  estimatedJackpotWinOddsPct: number;
  isStreamActive: boolean;
}

const WEI_PER_TOKEN = 1e18;
const REWARD_RATE_SCALE = 1e36; // 1e18 wei * 1e18 stream precision
const SECONDS_PER_HOUR = 3600;
const JACKPOT_POOL_SHARE = 0.15;

function rdmaToWei(rdma: number): bigint {
  if (!Number.isFinite(rdma) || rdma <= 0) return 0n;
  const scaled = Math.round(rdma * 1e6);
  if (!Number.isFinite(scaled) || scaled <= 0) {
    return rdma >= 1e9 ? BigInt(Math.round(rdma)) * 10n ** 18n : 0n;
  }
  if (scaled > Number.MAX_SAFE_INTEGER) {
    return BigInt(Math.round(rdma)) * 10n ** 18n;
  }
  return BigInt(scaled) * 10n ** 12n;
}

export function computeGlobalPassiveHypePerHour(
  rewardRateScaledWei: bigint,
  streamPeriodFinishSec: number,
  nowSec: number,
): number {
  if (rewardRateScaledWei <= 0n || nowSec >= streamPeriodFinishSec) {
    return 0;
  }
  const ratePerHour = (Number(rewardRateScaledWei) / REWARD_RATE_SCALE) * SECONDS_PER_HOUR;
  return Number.isFinite(ratePerHour) && ratePerHour > 0 ? ratePerHour : 0;
}

export function simulateStakerYield(
  input: StakerYieldSimulationInput,
): StakerYieldSimulationResult {
  const stakeWei = rdmaToWei(input.stakeRdma);
  const safeTotalStakedWei = input.currentTotalStakedWei > 0n ? input.currentTotalStakedWei : 0n;
  const safeNextRoundPoolWei = input.nextRoundPoolWei > 0n ? input.nextRoundPoolWei : 0n;

  let poolSharePct = 0;
  if (stakeWei > 0n) {
    if (safeTotalStakedWei === 0n) {
      poolSharePct = 100;
    } else {
      const denom = safeTotalStakedWei + stakeWei;
      const rawShare = (Number(stakeWei) / Number(denom)) * 100;
      poolSharePct = Number.isFinite(rawShare) ? Math.min(100, Math.max(0, rawShare)) : 0;
    }
  }

  const globalHypePerHour = computeGlobalPassiveHypePerHour(
    input.rewardRateScaledWei,
    input.streamPeriodFinishSec,
    input.nowSec,
  );
  const isStreamActive = globalHypePerHour > 0;
  const passiveHypePerHour = isStreamActive ? globalHypePerHour * (poolSharePct / 100) : 0;
  const passiveHypePerDay = passiveHypePerHour * 24;

  const validHypePrice =
    typeof input.hypePriceUsd === 'number' &&
    Number.isFinite(input.hypePriceUsd) &&
    input.hypePriceUsd > 0
      ? input.hypePriceUsd
      : null;
  const passiveUsdPerDay = validHypePrice !== null ? passiveHypePerDay * validHypePrice : null;

  const nextJackpotPoolHype =
    safeNextRoundPoolWei > 0n
      ? (Number(safeNextRoundPoolWei) / WEI_PER_TOKEN) * JACKPOT_POOL_SHARE
      : 0;

  return {
    poolSharePct,
    passiveHypePerHour,
    passiveHypePerDay,
    passiveUsdPerDay,
    nextJackpotPoolHype,
    estimatedJackpotWinOddsPct: poolSharePct,
    isStreamActive,
  };
}
