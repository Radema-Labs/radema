import { describe, expect, it } from 'vitest';
import {
  applyMidSnapshot,
  buildAllMidsSubscriptions,
  computeLive30mDeltaPct,
  computeOrderbookMicrostructure,
  createInitialMids,
} from '@/lib/hooks/useHyperCoreStream';
import {
  formatAssetPrice,
  formatCountdown,
  formatHypeWei,
  formatSignedPct,
} from '@/lib/format';
import { ASSETS } from '@radema/engine';

describe('HyperCore stream microstructure & mid tracking', () => {
  it('tracks session open price, directional flash, and percentage delta on allMids ticks', () => {
    const first = applyMidSnapshot(
      createInitialMids(),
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

  it('merges Dual-DEX crypto and HIP-3 xyz allMids updates without wiping either side', () => {
    const subs = buildAllMidsSubscriptions();
    expect(subs).toEqual([
      { method: 'subscribe', subscription: { type: 'allMids' } },
      { method: 'subscribe', subscription: { type: 'allMids', dex: 'xyz' } },
    ]);

    const initial = createInitialMids();
    expect(Object.keys(initial)).toEqual([...ASSETS]);

    // Step 1: Crypto default DEX snapshot
    const afterCrypto = applyMidSnapshot(
      initial,
      { HYPE: '26.1', BTC: '95000.5', ETH: '3400.25', SOL: '185.1' },
      1_000,
    );
    expect(afterCrypto.next.BTC.price).toBe(95000.5);
    expect(afterCrypto.next.NVDA.price).toBeNull();

    // Step 2: HIP-3 xyz DEX snapshot maps xyz:NVDA -> NVDA and xyz:BRENTOIL -> OIL
    const afterHip3 = applyMidSnapshot(
      afterCrypto.next,
      { 'xyz:NVDA': '138.45', 'xyz:TSLA': '248.10', 'xyz:SP500': '5980.5', 'xyz:BRENTOIL': '74.255' },
      2_000,
    );
    expect(afterHip3.next.BTC.price).toBe(95000.5); // Crypto preserved!
    expect(afterHip3.next.NVDA.price).toBe(138.45);
    expect(afterHip3.next.TSLA.price).toBe(248.1);
    expect(afterHip3.next.SP500.price).toBe(5980.5);
    expect(afterHip3.next.OIL.price).toBe(74.255);

    // Step 3: Next crypto tick preserves HIP-3 mids and flashes updated crypto + HIP-3 accurately
    const afterNextCrypto = applyMidSnapshot(afterHip3.next, { BTC: '95200.0' }, 3_000);
    expect(afterNextCrypto.flashedAssets).toEqual(['BTC']);
    expect(afterNextCrypto.next.NVDA.price).toBe(138.45); // HIP-3 preserved!
    expect(afterNextCrypto.next.OIL.price).toBe(74.255);

    const afterNextHip3 = applyMidSnapshot(afterNextCrypto.next, { 'xyz:BRENTOIL': '74.800' }, 4_000);
    expect(afterNextHip3.flashedAssets).toEqual(['OIL']);
    expect(afterNextHip3.next.OIL.flash).toBe('up');
    expect(afterNextHip3.next.BTC.price).toBe(95200.0);
  });

  it('matches exact MARKET_SPECS hlCoin keys so bare default-dex OIL/NVDA aliases never overwrite HIP-3 mids', () => {
    const seeded = applyMidSnapshot(
      createInitialMids(),
      { 'xyz:NVDA': '140.50', 'xyz:BRENTOIL': '75.125' },
      1_000,
    );
    expect(seeded.next.NVDA.price).toBe(140.5);
    expect(seeded.next.OIL.price).toBe(75.125);

    // Default-dex frame with colliding bare aliases must NOT overwrite HIP-3 prices or flash them
    const collidingDefaultDex = applyMidSnapshot(
      seeded.next,
      {
        HYPE: '26.0',
        OIL: '0.0012',
        BRENTOIL: '0.0045',
        NVDA: '1.23',
        TSLA: '9.99',
        SP500: '12.34',
      },
      2_000,
    );
    expect(collidingDefaultDex.next.HYPE.price).toBe(26);
    expect(collidingDefaultDex.next.NVDA.price).toBe(140.5);
    expect(collidingDefaultDex.next.OIL.price).toBe(75.125);
    expect(collidingDefaultDex.next.TSLA.price).toBeNull();
    expect(collidingDefaultDex.next.SP500.price).toBeNull();
    expect(collidingDefaultDex.flashedAssets).toEqual([]);

    // Exact HIP-3 keys update cleanly
    const updatedHip3 = applyMidSnapshot(
      collidingDefaultDex.next,
      { 'xyz:NVDA': '141.25', 'xyz:BRENTOIL': '75.500' },
      3_000,
    );
    expect(updatedHip3.next.NVDA.price).toBe(141.25);
    expect(updatedHip3.next.OIL.price).toBe(75.5);
    expect(updatedHip3.flashedAssets).toEqual(['NVDA', 'OIL']);
  });

  it('formats prices, wei balances, signed percentages, and epoch countdown cleanly', () => {
    expect(formatAssetPrice('HYPE', 24.125)).toBe('24.125');
    expect(formatAssetPrice('BTC', 96420.5)).toBe('96,420.5');
    expect(formatAssetPrice('NVDA', 138.45)).toBe('138.45');
    expect(formatAssetPrice('TSLA', 248.1)).toBe('248.10');
    expect(formatAssetPrice('SP500', 5980.5)).toBe('5,980.5');
    expect(formatAssetPrice('OIL', 74.255)).toBe('74.255');
    expect(formatHypeWei('12500000000000000000')).toBe('12.50');
    expect(formatSignedPct(1.234, 2)).toBe('+1.23%');
    expect(formatSignedPct(-0.5, 2)).toBe('-0.50%');
    expect(formatCountdown(3_661_000)).toBe('01:01:01');
    expect(formatCountdown(-5000)).toBe('00:00:00');
  });

  it('anchors live 30m delta to windowStartPrice instead of snapping to 0.00% tab-session open', () => {
    const firstTick = applyMidSnapshot(
      createInitialMids(),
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
