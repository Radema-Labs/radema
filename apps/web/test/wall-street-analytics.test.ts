import { describe, expect, it } from 'vitest';
import {
  buildWallStreetShareOnXUrl,
  computeWallStreetOverview,
  type WallStreetAgentInput,
} from '@/lib/wall-street-analytics';
import type { AssetSymbol } from '@radema/engine';

function makeAgent(params: {
  id: string;
  name: string;
  asset: AssetSymbol;
  pnlPct: number;
  signal: number;
  sharpe?: number;
  qualityScore?: number;
  origin?: 'genesis' | 'symbolic' | 'llm' | 'user';
  wins?: number;
}): WallStreetAgentInput {
  return {
    genome: {
      id: params.id,
      name: params.name,
      asset: params.asset,
      origin: params.origin ?? 'genesis',
    },
    simulation: {
      netReturnPct: params.pnlPct,
      lastSignal: params.signal,
      positions: [params.signal],
    },
    epochSharpe: params.sharpe ?? 1.2,
    qualityScore: params.qualityScore ?? 1.0,
    passedGate: params.pnlPct > 0,
    ...(params.wins !== undefined ? { wins: params.wins } : {}),
  };
}

describe('wall-street-analytics (Crypto vs Wall Street 24/7 & X Share)', () => {
  it('computes Crypto vs Wall Street category summaries and performance-weighted LONG/SHORT/NEUTRAL consensus', () => {
    const agents: WallStreetAgentInput[] = [
      // Crypto bots (avg = (1.2 + 0.4) / 2 = +0.8%)
      makeAgent({ id: 'GEN-001', name: 'HYPE Carry', asset: 'HYPE', pnlPct: 1.2, signal: 0.7 }),
      makeAgent({ id: 'GEN-003', name: 'BTC Vol Trend', asset: 'BTC', pnlPct: 0.4, signal: -0.3 }),

      // NVDA bots: high-performing bullish bot outweighs losing bearish bot => LONG
      makeAgent({ id: 'GEN-007', name: 'NVDA Alpha', asset: 'NVDA', pnlPct: 3.0, sharpe: 2.5, signal: 0.85 }),
      makeAgent({ id: 'MUT-NVDA-2', name: 'NVDA Bear', asset: 'NVDA', pnlPct: -2.0, sharpe: -1.0, signal: -0.4 }),

      // TSLA bots: strong bearish consensus => SHORT
      makeAgent({ id: 'GEN-008', name: 'TSLA Fade', asset: 'TSLA', pnlPct: 2.2, sharpe: 2.0, signal: -0.8 }),
      makeAgent({ id: 'MUT-TSLA-2', name: 'TSLA Short 2', asset: 'TSLA', pnlPct: 1.4, sharpe: 1.1, signal: -0.6 }),

      // SP500 bots: evenly split => NEUTRAL
      makeAgent({ id: 'GEN-009', name: 'SPX Bull', asset: 'SP500', pnlPct: 1.0, sharpe: 1.0, signal: 0.5 }),
      makeAgent({ id: 'MUT-SPX-2', name: 'SPX Bear', asset: 'SP500', pnlPct: 1.0, sharpe: 1.0, signal: -0.5 }),

      // OIL bot: flat => NEUTRAL
      makeAgent({ id: 'GEN-010', name: 'Brent Shock', asset: 'OIL', pnlPct: 0.5, sharpe: 0.5, signal: 0.02 }),

      // Sealed user strategy MUST be strictly excluded from public consensus and showdown totals
      makeAgent({
        id: 'USR-E1-SECRET',
        name: 'Secret User Bot',
        asset: 'OIL',
        pnlPct: 50.0,
        sharpe: 9.0,
        signal: 1.0,
        origin: 'user',
      }),
    ];

    // Wednesday 14:30 UTC => 10:30 AM America/New_York (NYSE OPEN)
    const wedOpenUtc = Date.UTC(2026, 4, 6, 14, 30, 0);
    const overview = computeWallStreetOverview({
      agents,
      liveMids: {
        NVDA: 138.45,
        TSLA: { price: 249.8 },
        SP500: 5995.5,
        OIL: 74.125,
      },
      nowMs: wedOpenUtc,
    });

    expect(overview.session.isNyseOpen).toBe(true);
    expect(overview.session.isWeekend).toBe(false);
    expect(overview.session.badge).toContain('NYSE OPEN');

    // Crypto summary
    expect(overview.crypto.category).toBe('crypto');
    expect(overview.crypto.assetCount).toBe(4);
    expect(overview.crypto.activeBotCount).toBe(2);
    expect(overview.crypto.leaderName).toBe('HYPE Carry');
    expect(overview.crypto.leaderAsset).toBe('HYPE');
    expect(overview.crypto.leaderPnlPct).toBeCloseTo(1.2, 6);
    expect(overview.crypto.avgPnlPct).toBeCloseTo(0.8, 6);
    expect(overview.crypto.totalWins).toBe(2);

    // Wall Street summary (7 public bots, user excluded!)
    expect(overview.wallStreet.category).toBe('wallstreet');
    expect(overview.wallStreet.assetCount).toBe(4);
    expect(overview.wallStreet.activeBotCount).toBe(7);
    expect(overview.wallStreet.leaderName).toBe('NVDA Alpha');
    expect(overview.wallStreet.leaderAsset).toBe('NVDA');
    expect(overview.wallStreet.leaderPnlPct).toBeCloseTo(3.0, 6);
    expect(overview.wallStreet.avgPnlPct).toBeCloseTo((3.0 - 2.0 + 2.2 + 1.4 + 1.0 + 1.0 + 0.5) / 7, 6);
    expect(overview.leadingCategory).toBe('wallstreet');

    // Consensus strictly ordered NVDA, TSLA, SP500, OIL
    expect(overview.consensus.map((c) => c.asset)).toEqual(['NVDA', 'TSLA', 'SP500', 'OIL']);

    const [nvda, tsla, sp500, oil] = overview.consensus;
    expect(nvda!.hlCoin).toBe('xyz:NVDA');
    expect(nvda!.direction).toBe('LONG');
    expect(nvda!.netSignal).toBeGreaterThan(0.12);
    expect(nvda!.convictionPct).toBe(Math.round(Math.min(100, Math.abs(nvda!.netSignal) * 100)));
    expect(nvda!.bullishBots).toBe(1);
    expect(nvda!.bearishBots).toBe(1);
    expect(nvda!.flatBots).toBe(0);
    expect(nvda!.topBotName).toBe('NVDA Alpha');
    expect(nvda!.topBotId).toBe('GEN-007');
    expect(nvda!.markPrice).toBe(138.45);

    expect(tsla!.hlCoin).toBe('xyz:TSLA');
    expect(tsla!.direction).toBe('SHORT');
    expect(tsla!.netSignal).toBeLessThan(-0.12);
    expect(tsla!.bearishBots).toBe(2);
    expect(tsla!.markPrice).toBe(249.8);

    expect(sp500!.hlCoin).toBe('xyz:SP500');
    expect(sp500!.direction).toBe('NEUTRAL');
    expect(sp500!.netSignal).toBeCloseTo(0, 6);
    expect(sp500!.convictionPct).toBe(0);
    expect(sp500!.bullishBots).toBe(1);
    expect(sp500!.bearishBots).toBe(1);

    expect(oil!.hlCoin).toBe('xyz:BRENTOIL');
    expect(oil!.direction).toBe('NEUTRAL');
    expect(oil!.flatBots).toBe(1);
    expect(oil!.bullishBots).toBe(0); // User bot excluded!
    expect(oil!.topBotId).toBe('GEN-010');
    expect(oil!.markPrice).toBe(74.125);
  });

  it('handles empty agent lists safely and reports weekend closed session status accurately', () => {
    // Saturday 15:00 UTC => 11:00 AM America/New_York (Weekend closed)
    const satUtc = Date.UTC(2026, 4, 9, 15, 0, 0);
    const overview = computeWallStreetOverview({
      agents: [],
      liveMids: { NVDA: 140.1 },
      nowMs: satUtc,
    });

    expect(overview.session.isNyseOpen).toBe(false);
    expect(overview.session.isWeekend).toBe(true);
    expect(overview.session.badge).toContain('WEEKEND');
    expect(overview.leadingCategory).toBe('tied');
    expect(overview.crypto.activeBotCount).toBe(0);
    expect(overview.crypto.leaderName).toBeNull();
    expect(overview.wallStreet.activeBotCount).toBe(0);
    expect(overview.wallStreet.leaderName).toBeNull();
    expect(overview.consensus).toHaveLength(4);
    for (const item of overview.consensus) {
      expect(item.direction).toBe('NEUTRAL');
      expect(item.convictionPct).toBe(0);
      expect(item.netSignal).toBe(0);
      expect(item.topBotName).toBeNull();
    }
    expect(overview.consensus[0]!.markPrice).toBe(140.1);
    expect(overview.consensus[1]!.markPrice).toBeNull();
  });

  it('returns deterministic static SSR-safe session status when nowMs is null', () => {
    const overview = computeWallStreetOverview({
      agents: [],
      nowMs: null,
    });

    expect(overview.session).toEqual({
      isNyseOpen: false,
      isWeekend: false,
      badge: 'HL HIP-3 · 24/7 LIVE',
      headline: 'Wall Street 24/7 AI Arena',
    });
  });

  it('builds clean <= 260 char X intent URLs referencing @radematrade and https://radema.trade with zero hashtags', () => {
    const url = buildWallStreetShareOnXUrl({
      title: 'AI beats Wall Street weekend gap on Nvidia',
      asset: 'NVDA',
      pnlPct: 2.34,
      deltaVsChampPct: 0.78,
      sessionBadge: 'WEEKEND GAP ORACLE · NYSE CLOSED',
    });

    expect(url.startsWith('https://x.com/intent/tweet?text=')).toBe(true);
    const parsed = new URL(url);
    const text = parsed.searchParams.get('text') ?? '';

    expect(text).toContain('@radematrade');
    expect(text).toContain('https://radema.trade');
    expect(text).toContain('NVDA');
    expect(text).toContain('+2.34% OOS');
    expect(text).toContain('+0.78% vs Top AI');
    expect(text).not.toMatch(/#[A-Za-z0-9_]+/);
    expect(text.length).toBeLessThanOrEqual(260);

    // Long custom headline must be safely truncated to <= 260 chars while keeping @radematrade + URL intact
    const longUrl = buildWallStreetShareOnXUrl({
      title: 'Ignored',
      customHeadline: 'A'.repeat(400),
      asset: 'OIL',
      pnlPct: -1.12,
    });
    const longText = new URL(longUrl).searchParams.get('text') ?? '';
    expect(longText.length).toBeLessThanOrEqual(260);
    expect(longText).toContain('@radematrade');
    expect(longText).toContain('https://radema.trade');
  });
});
