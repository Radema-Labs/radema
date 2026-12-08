'use client';

import { useMemo } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Copy,
  Lock,
  Minus,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  Trophy,
  Zap,
} from 'lucide-react';
import { MARKET_SPECS, type AssetSymbol } from '@radema/engine';
import {
  buildWallStreetShareOnXUrl,
  type AssetAiConsensus,
  type CategoryPerformanceSummary,
  type WallStreetOverview,
} from '@/lib/wall-street-analytics';
import { formatAssetPrice, formatSignedPct } from '@/lib/format';

export type MarketCategoryFilter = 'all' | 'crypto' | 'wallstreet';

export interface WallStreetArenaPanelProps {
  overview: WallStreetOverview;
  isStaker: boolean;
  activeCategory: MarketCategoryFilter;
  onSelectCategory: (cat: MarketCategoryFilter) => void;
  onCloneBot: (botId: string | null, asset: AssetSymbol) => void;
  onOpenEarnHype: () => void;
}

function getDirectionBadge(direction: AssetAiConsensus['direction']): {
  label: string;
  tone: string;
  barTone: string;
  Icon: typeof TrendingUp;
} {
  if (direction === 'LONG') {
    return {
      label: 'LONG',
      tone: 'border-[#2EE59D]/35 bg-[#2EE59D]/12 text-[#2EE59D]',
      barTone: 'bg-gradient-to-r from-[#2EE59D]/70 to-[#2EE59D]',
      Icon: TrendingUp,
    };
  }
  if (direction === 'SHORT') {
    return {
      label: 'SHORT',
      tone: 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]',
      barTone: 'bg-gradient-to-r from-[#FF4D6D]/70 to-[#FF4D6D]',
      Icon: TrendingDown,
    };
  }
  return {
    label: 'NEUTRAL',
    tone: 'border-white/[0.12] bg-white/[0.04] text-[#9FA8BE]',
    barTone: 'bg-white/25',
    Icon: Minus,
  };
}

function ShowdownCard({
  title,
  summary,
  isLeading,
  isSelected,
  onClick,
}: {
  title: string;
  summary: CategoryPerformanceSummary;
  isLeading: boolean;
  isSelected: boolean;
  onClick: () => void;
}) {
  const isWallStreet = summary.category === 'wallstreet';
  const avgPositive = summary.avgPnlPct >= 0;
  const leaderPositive = summary.leaderPnlPct >= 0;

  return (
    <button
      type="button"
      aria-pressed={isSelected}
      onClick={onClick}
      className={`group relative flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border p-3.5 text-left transition-all focus:outline-none focus-visible:ring-1 focus-visible:ring-[#F5A623] sm:p-4 ${
        isSelected
          ? 'border-[#F5A623]/65 bg-[#F5A623]/[0.08] shadow-[inset_0_1px_0_rgba(255,209,102,0.28)]'
          : isLeading
            ? 'border-[#2EE59D]/30 bg-[#0B0D12]/90 hover:border-[#F5A623]/45'
            : 'border-white/[0.08] bg-[#0B0D12]/85 hover:border-white/[0.18]'
      }`}
    >
      {isSelected && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-[#F5A623] to-transparent"
        />
      )}

      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              isWallStreet ? 'bg-[#F5A623]' : 'bg-[#2EE59D]'
            }`}
          />
          <span className="truncate font-display text-xs font-semibold text-[#F5F2EB] sm:text-sm">
            {title}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isLeading && (
            <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#2EE59D]/35 bg-[#2EE59D]/12 px-2 py-0.5 font-mono text-[9.5px] leading-none font-semibold tracking-wider text-[#2EE59D] uppercase">
              <Trophy className="h-2.5 w-2.5 shrink-0" />
              LEADING
            </span>
          )}
          {isSelected && (
            <span className="whitespace-nowrap rounded-full border border-[#F5A623]/45 bg-[#F5A623]/18 px-2 py-0.5 font-mono text-[9.5px] leading-none font-semibold text-[#FFD166] uppercase">
              FILTERED
            </span>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <span className="block font-mono text-[10px] tracking-wide text-[#8F98AD] uppercase">
            Avg Return
          </span>
          <span
            className={`mt-0.5 block font-mono text-xl leading-none font-semibold tabular-nums sm:text-2xl ${
              summary.activeBotCount === 0
                ? 'text-[#8F98AD]'
                : avgPositive
                  ? 'text-[#2EE59D]'
                  : 'text-[#FF4D6D]'
            }`}
          >
            {summary.activeBotCount > 0 ? formatSignedPct(summary.avgPnlPct, 2) : '—'}
          </span>
        </div>

        <div className="min-w-0 text-right">
          <span className="block font-mono text-[10px] text-[#8F98AD]">
            {summary.activeBotCount} AI {summary.activeBotCount === 1 ? 'bot' : 'bots'}
          </span>
          {summary.leaderName ? (
            <div className="mt-0.5 flex items-center justify-end gap-1.5 font-mono text-[11px] tabular-nums">
              <span className="max-w-[130px] truncate text-[#C5CCD9] sm:max-w-[170px]">
                {summary.leaderName}
              </span>
              {summary.leaderAsset && (
                <span className="shrink-0 rounded bg-white/[0.06] px-1 py-0.5 text-[9.5px] text-[#9FA8BE]">
                  {summary.leaderAsset}
                </span>
              )}
              <span
                className={`shrink-0 font-semibold ${
                  leaderPositive ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                }`}
              >
                {formatSignedPct(summary.leaderPnlPct, 2)}
              </span>
            </div>
          ) : (
            <span className="mt-0.5 block font-mono text-[11px] text-[#7D869B]">
              Syncing live bots…
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

export function WallStreetArenaPanel({
  overview,
  isStaker,
  activeCategory,
  onSelectCategory,
  onCloneBot,
  onOpenEarnHype,
}: WallStreetArenaPanelProps) {
  const shareUrl = useMemo(() => {
    const ws = overview.wallStreet;
    const crypto = overview.crypto;
    const leaderAsset = ws.leaderAsset ?? crypto.leaderAsset ?? 'NVDA';
    const leaderPnl = ws.leaderName ? ws.leaderPnlPct : crypto.leaderPnlPct;
    return buildWallStreetShareOnXUrl({
      title: overview.session.headline,
      asset: leaderAsset,
      pnlPct: ws.activeBotCount > 0 || crypto.activeBotCount > 0 ? leaderPnl : undefined,
      sessionBadge: overview.session.badge,
    });
  }, [overview]);

  return (
    <section
      aria-label="Wall Street 24/7 Hyperliquid HIP-3 Arena"
      className="radema-card-amber rounded-2xl p-4 sm:p-5"
    >
      {/* Top Header: Live Session Pill + Title + 1-Click Share on X */}
      <div className="flex flex-col gap-3 border-b border-white/[0.07] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[#2EE59D]/35 bg-[#2EE59D]/10 px-2.5 py-1 font-mono text-[9.5px] leading-none font-semibold tracking-wider text-[#2EE59D] uppercase">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#2EE59D] shadow-[0_0_8px_rgba(46,229,157,0.9)] motion-safe:animate-pulse" />
              <span className="truncate">{overview.session.badge}</span>
            </span>
            <span className="hidden font-mono text-[10px] text-[#9FA8BE] sm:inline">
              {overview.session.headline}
            </span>
          </div>

          <h2 className="mt-2 font-display text-base font-semibold tracking-tight text-[#F5F2EB] sm:text-lg">
            Wall Street 24/7 · Hyperliquid HIP-3
          </h2>
        </div>

        <a
          href={shareUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex shrink-0 items-center justify-center gap-1.5 self-start whitespace-nowrap rounded-xl border border-[#F5A623]/40 bg-[#F5A623]/12 px-3 py-1.5 font-display text-xs font-semibold text-[#FFD166] transition-colors hover:border-[#F5A623]/75 hover:bg-[#F5A623]/22 sm:self-auto"
        >
          Share on X
          <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
        </a>
      </div>

      {/* Crypto vs Wall Street Showdown Row (2 clickable cards) */}
      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
        <ShowdownCard
          title="Crypto · 4 Perps"
          summary={overview.crypto}
          isLeading={overview.leadingCategory === 'crypto'}
          isSelected={activeCategory === 'crypto'}
          onClick={() => onSelectCategory(activeCategory === 'crypto' ? 'all' : 'crypto')}
        />
        <ShowdownCard
          title="Wall Street 24/7 · 4 HIP-3 Perps"
          summary={overview.wallStreet}
          isLeading={overview.leadingCategory === 'wallstreet'}
          isSelected={activeCategory === 'wallstreet'}
          onClick={() => onSelectCategory(activeCategory === 'wallstreet' ? 'all' : 'wallstreet')}
        />
      </div>

      {/* Live Wall Street AI Consensus Oracle (4-Card Responsive Grid) */}
      <div className="mt-4">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-[10px] font-semibold tracking-[0.14em] text-[#FFD166] uppercase">
            Live Wall Street AI Consensus Oracle
          </span>
          <span className="font-mono text-[10px] text-[#8F98AD]">
            {isStaker ? (
              <span className="inline-flex items-center gap-1 text-[#2EE59D]">
                <ShieldCheck className="h-3 w-3 shrink-0" />
                Pro Staker · All 4 Live Signals Unlocked
              </span>
            ) : (
              'NVDA Free Live · Stake $RDMA for TSLA, S&P 500 & Oil'
            )}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {overview.consensus.map((item, idx) => {
            const spec = MARKET_SPECS[item.asset];
            const isUnlocked = idx === 0 || isStaker;
            const showProBadge = idx >= 1 && isStaker;
            const dir = isUnlocked ? getDirectionBadge(item.direction) : null;
            const DirIcon = dir?.Icon ?? Minus;
            const topPnlPositive = item.topBotPnlPct >= 0;

            return (
              <div
                key={item.asset}
                className="flex min-w-0 flex-col justify-between rounded-xl border border-white/[0.08] bg-[#050608]/80 p-3.5 shadow-[inset_0_1px_0_rgba(245,242,235,0.04)] transition-colors hover:border-[#F5A623]/35"
              >
                {/* Card Top: Symbol + Short Name + Live Mark Price */}
                <div>
                  <div className="flex min-w-0 items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-display text-sm font-semibold text-[#F5F2EB]">
                          {spec.shortName}
                        </span>
                        <span className="rounded border border-[#F5A623]/30 bg-[#F5A623]/10 px-1 py-0.5 font-mono text-[8.5px] leading-none font-semibold text-[#FFD166]">
                          HIP-3
                        </span>
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[10px] text-[#8F98AD]">
                        {item.asset} · {item.label}
                      </p>
                    </div>

                    <span className="shrink-0 whitespace-nowrap font-mono text-sm font-semibold tabular-nums text-[#F5F2EB]">
                      {item.markPrice !== null ? `$${formatAssetPrice(item.asset, item.markPrice)}` : '—'}
                    </span>
                  </div>

                  {/* Consensus Signal Block (Unlocked vs Strictly Non-Leaking Locked State) */}
                  <div className="mt-3 rounded-lg border border-white/[0.06] bg-[#0B0D12]/90 p-2.5">
                    {isUnlocked && dir ? (
                      <>
                        <div className="flex items-center justify-between gap-1.5">
                          <span
                            className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 font-mono text-[10px] leading-none font-semibold ${dir.tone}`}
                          >
                            <DirIcon className="h-2.5 w-2.5 shrink-0" />
                            {dir.label}
                          </span>
                          {showProBadge ? (
                            <span className="whitespace-nowrap rounded-full border border-[#F5A623]/40 bg-[#F5A623]/15 px-1.5 py-0.5 font-mono text-[8.5px] leading-none font-semibold text-[#FFD166]">
                              PRO UNLOCKED
                            </span>
                          ) : (
                            <span className="font-mono text-[10px] font-semibold tabular-nums text-[#C5CCD9]">
                              {item.convictionPct}% conv.
                            </span>
                          )}
                        </div>

                        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                          <div
                            className={`h-full rounded-full ${dir.barTone}`}
                            style={{ width: `${Math.max(4, item.convictionPct)}%` }}
                          />
                        </div>

                        <div className="mt-1.5 flex items-center justify-between gap-1 font-mono text-[10px] tabular-nums text-[#8F98AD]">
                          <span>
                            <strong className="text-[#2EE59D]">{item.bullishBots}</strong> Long ·{' '}
                            <strong className="text-[#FF4D6D]">{item.bearishBots}</strong> Short
                          </span>
                          {showProBadge && (
                            <span className="text-[#C5CCD9]">{item.convictionPct}%</span>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="flex flex-col gap-2">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-[#F5A623]/35 bg-[#F5A623]/12 px-2 py-0.5 font-mono text-[9.5px] leading-none font-semibold text-[#FFD166] backdrop-blur-sm">
                            <Lock className="h-2.5 w-2.5 shrink-0 text-[#F5A623]" />
                            STAKER SIGNAL · LOCKED
                          </span>
                        </div>
                        <div
                          aria-hidden="true"
                          className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]"
                        >
                          <div className="h-full w-1/2 rounded-full bg-gradient-to-r from-[#F5A623]/25 via-white/15 to-transparent" />
                        </div>
                        <span className="font-mono text-[10px] text-[#7D869B]">
                          Live AI direction &amp; vote split gated to $RDMA stakers
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Card Footer: Top Bot + FREE 1-Click Clone */}
                <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5">
                  <div className="min-w-0">
                    <span className="block truncate font-display text-[11px] font-medium text-[#C5CCD9]">
                      {item.topBotName ?? `${spec.shortName} Seed Bot`}
                    </span>
                    <span
                      className={`block font-mono text-[10.5px] font-semibold tabular-nums ${
                        item.topBotName
                          ? topPnlPositive
                            ? 'text-[#2EE59D]'
                            : 'text-[#FF4D6D]'
                          : 'text-[#8F98AD]'
                      }`}
                    >
                      {item.topBotName ? formatSignedPct(item.topBotPnlPct, 2) : 'Ready in Forge'}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => onCloneBot(item.topBotId, item.asset)}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#F5A623]/40 bg-[#F5A623]/12 px-2.5 py-1 font-mono text-[10.5px] leading-none font-semibold text-[#FFD166] transition-colors hover:border-[#F5A623]/75 hover:bg-[#F5A623]/24"
                  >
                    <Copy className="h-2.5 w-2.5 shrink-0" />
                    Clone
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Compact Staker Unlock Strip (shown when not yet staking) */}
      {!isStaker && (
        <div className="mt-4 flex flex-col gap-2.5 rounded-xl border border-[#F5A623]/30 bg-[#F5A623]/[0.07] px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-2 text-xs text-[#E6E3DC]">
            <Zap className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
            <span className="leading-snug">
              Stake any <strong className="font-mono text-[#FFD166]">$RDMA</strong> in Vault to unlock real-time{' '}
              <strong className="text-[#F5F2EB]">TSLA · S&amp;P 500 · Brent Oil</strong> AI Consensus →
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenEarnHype}
            className="inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-3 py-1.5 font-display text-xs font-semibold text-[#050608] transition-all hover:brightness-105"
          >
            Unlock in Vault
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </button>
        </div>
      )}
    </section>
  );
}
