import { describe, expect, it } from 'vitest';
import {
  applyMidSnapshot,
  computeLive30mDeltaPct,
  computeOrderbookMicrostructure,
  type AssetMidState,
} from '@/lib/hooks/useHyperCoreStream';
import {
  formatAssetPrice,
  formatCountdown,
  formatHypeWei,
  formatSignedPct,
} from '@/lib/format';
import type { AssetSymbol } from '@radema/engine';

function emptyMids(): Record<AssetSymbol, AssetMidState> {
  return {
    HYPE: { asset: 'HYPE', price: null, openPrice: null, deltaPct: null, flash: null, updatedAtMs: null },
    BTC: { asset: 'BTC', price: null, openPrice: null, deltaPct: null, flash: null, updatedAtMs: null },
    ETH: { asset: 'ETH', price: null, openPrice: null, deltaPct: null, flash: null, updatedAtMs: null },
    SOL: { asset: 'SOL', price: null, openPrice: null, deltaPct: null, flash: null, updatedAtMs: null },
  };
}

describe('HyperCore stream microstructure & mid tracking', () => {
  it('tracks session open price, directional flash, and percentage delta on allMids ticks', () => {
    const first = applyMidSnapshot(
      emptyMids(),
      { HYPE: '25.0', BTC: '100000', ETH: '3000', SOL: '200', IGNORED: '1.23' },
      1_000,
    );
    expect(first.flashedAssets).toEqual([]);
    expect(first.next.HYPE.price).toBe(25);
    expect(first.next.HYPE.openPrice).toBe(25);
    expect(first.next.HYPE.deltaPct).toBe(0);

    const second = applyMidSnapshot(
      first.next,
      { HYPE: '25.5', BTC: '99500', ETH: '3000', SOL: '200' },
      2_000,
    );
    expect(second.flashedAssets).toEqual(['HYPE', 'BTC']);
    expect(second.next.HYPE.flash).toBe('up');
    expect(second.next.HYPE.deltaPct).toBeCloseTo(2, 6);
    expect(second.next.BTC.flash).toBe('down');
    expect(second.next.BTC.deltaPct).toBeCloseTo(-0.5, 6);
    expect(second.next.ETH.flash).toBeNull();
  });

  it('computes top-5 spread (bps) and bid/ask imbalance pressure from l2Book levels', () => {
    const micro = computeOrderbookMicrostructure(
      'HYPE',
      [
        { px: '25.00', sz: '100', n: 3 },
        { px: '24.98', sz: '100', n: 2 },
      ],
      [
        { px: '25.05', sz: '40', n: 1 },
        { px: '25.08', sz: '40', n: 1 },
      ],
      123456,
    );

    expect(micro).not.toBeNull();
    expect(micro!.bestBid).toBe(25);
    expect(micro!.bestAsk).toBe(25.05);
    expect(micro!.spreadBps).toBeCloseTo((0.05 / 25.025) * 10_000, 4);
    expect(micro!.imbalancePct).toBeGreaterThan(40);
    expect(micro!.imbalancePct).toBeLessThanOrEqual(100);
  });

  it('returns null for empty or invalid l2Book snapshots', () => {
    expect(computeOrderbookMicrostructure('BTC', [], [], 0)).toBeNull();
    expect(
      computeOrderbookMicrostructure('BTC', [{ px: '0', sz: '10' }], [{ px: '10', sz: '10' }], 0),
    ).toBeNull();
  });

  it('formats prices, wei balances, signed percentages, and epoch countdown cleanly', () => {
    expect(formatAssetPrice('HYPE', 24.125)).toBe('24.125');
    expect(formatAssetPrice('BTC', 96420.5)).toBe('96,420.5');
    expect(formatHypeWei('12500000000000000000')).toBe('12.50');
    expect(formatSignedPct(1.234, 2)).toBe('+1.23%');
    expect(formatSignedPct(-0.5, 2)).toBe('-0.50%');
    expect(formatCountdown(3_661_000)).toBe('01:01:01');
    expect(formatCountdown(-5000)).toBe('00:00:00');
  });

  it('anchors live 30m delta to windowStartPrice instead of snapping to 0.00% tab-session open', () => {
    const firstTick = applyMidSnapshot(
      emptyMids(),
      { HYPE: '25.50' },
      1_000,
    ).next.HYPE;
    expect(firstTick.deltaPct).toBe(0);

    const anchoredDelta = computeLive30mDeltaPct(firstTick, {
      asset: 'HYPE',
      lastPrice: 25.25,
      windowStartPrice: 25.0,
      change30mPct: 1.0,
      hourlyFundingRate: 0.0001,
      volRatio: 1,
      barTimestampMs: 900,
    });
    expect(anchoredDelta).toBeCloseTo(2.0, 6);
  });
});
