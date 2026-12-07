import { describe, expect, it } from 'vitest';
import {
  computeGlobalPassiveHypePerHour,
  simulateStakerYield,
} from '@/lib/vault-yield';

const WEI = 10n ** 18n;
// 1 HYPE/sec scaled by 1e18 stream precision = 1e36
const RATE_1_HYPE_PER_HOUR_SCALED = (10n ** 36n) / 3600n;

describe('simulateStakerYield', () => {
  it('computes exact share, passive HYPE/hr, HYPE/day, USD/day, and 15% jackpot pool during an active stream', () => {
    // 10M existing staked + 10M simulated = 50% pool share
    // Stream rate: 10 HYPE/hr globally => 5 HYPE/hr user => 120 HYPE/day => $2,400/day at $20 HYPE
    const rate10HypePerHour = RATE_1_HYPE_PER_HOUR_SCALED * 10n;
    const res = simulateStakerYield({
      stakeRdma: 10_000_000,
      currentTotalStakedWei: 10_000_000n * WEI,
      rewardRateScaledWei: rate10HypePerHour,
      streamPeriodFinishSec: 2_000,
      nowSec: 1_500,
      nextRoundPoolWei: 20n * WEI,
      hypePriceUsd: 20,
    });

    expect(res.isStreamActive).toBe(true);
    expect(res.poolSharePct).toBeCloseTo(50, 6);
    expect(res.estimatedJackpotWinOddsPct).toBeCloseTo(50, 6);
    expect(res.passiveHypePerHour).toBeCloseTo(5, 6);
    expect(res.passiveHypePerDay).toBeCloseTo(120, 5);
    expect(res.passiveUsdPerDay).toBeCloseTo(2_400, 3);
    expect(res.nextJackpotPoolHype).toBeCloseTo(3, 6); // 15% of 20 HYPE
  });

  it('returns strictly 0 passive yield when the stream has expired (nowSec >= streamPeriodFinishSec)', () => {
    const rate = RATE_1_HYPE_PER_HOUR_SCALED * 12n;

    const atBoundary = simulateStakerYield({
      stakeRdma: 5_000_000,
      currentTotalStakedWei: 15_000_000n * WEI,
      rewardRateScaledWei: rate,
      streamPeriodFinishSec: 5_000,
      nowSec: 5_000,
      nextRoundPoolWei: 10n * WEI,
      hypePriceUsd: 25,
    });
    expect(atBoundary.isStreamActive).toBe(false);
    expect(atBoundary.poolSharePct).toBeCloseTo(25, 6);
    expect(atBoundary.passiveHypePerHour).toBe(0);
    expect(atBoundary.passiveHypePerDay).toBe(0);
    expect(atBoundary.passiveUsdPerDay).toBe(0);
    expect(atBoundary.nextJackpotPoolHype).toBeCloseTo(1.5, 6);

    const afterFinish = simulateStakerYield({
      stakeRdma: 5_000_000,
      currentTotalStakedWei: 15_000_000n * WEI,
      rewardRateScaledWei: rate,
      streamPeriodFinishSec: 5_000,
      nowSec: 5_120,
      nextRoundPoolWei: 10n * WEI,
      hypePriceUsd: 25,
    });
    expect(afterFinish.isStreamActive).toBe(false);
    expect(afterFinish.passiveHypePerHour).toBe(0);
    expect(afterFinish.passiveHypePerDay).toBe(0);
    expect(computeGlobalPassiveHypePerHour(rate, 5_000, 5_120)).toBe(0);
  });

  it('assigns 100% pool share and jackpot odds when currentTotalStakedWei is 0', () => {
    const rate = RATE_1_HYPE_PER_HOUR_SCALED * 2n;
    const res = simulateStakerYield({
      stakeRdma: 1_000_000,
      currentTotalStakedWei: 0n,
      rewardRateScaledWei: rate,
      streamPeriodFinishSec: 10_000,
      nowSec: 9_000,
      nextRoundPoolWei: 40n * WEI,
      hypePriceUsd: null,
    });

    expect(res.poolSharePct).toBe(100);
    expect(res.estimatedJackpotWinOddsPct).toBe(100);
    expect(res.passiveHypePerHour).toBeCloseTo(2, 6);
    expect(res.passiveHypePerDay).toBeCloseTo(48, 5);
    expect(res.passiveUsdPerDay).toBeNull();
    expect(res.nextJackpotPoolHype).toBeCloseTo(6, 6);
  });

  it('handles zero, negative, and non-finite stake input cleanly without NaN', () => {
    const rate = RATE_1_HYPE_PER_HOUR_SCALED * 4n;
    for (const badInput of [0, -500, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = simulateStakerYield({
        stakeRdma: badInput,
        currentTotalStakedWei: 10_000_000n * WEI,
        rewardRateScaledWei: rate,
        streamPeriodFinishSec: 10_000,
        nowSec: 1_000,
        nextRoundPoolWei: 100n * WEI,
        hypePriceUsd: 18,
      });

      expect(res.poolSharePct).toBe(0);
      expect(res.estimatedJackpotWinOddsPct).toBe(0);
      expect(res.passiveHypePerHour).toBe(0);
      expect(res.passiveHypePerDay).toBe(0);
      expect(res.passiveUsdPerDay).toBe(0);
      expect(res.nextJackpotPoolHype).toBeCloseTo(15, 6);
    }
  });
});
