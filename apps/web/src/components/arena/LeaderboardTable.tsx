'use client';

import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Activity,
  ArrowRight,
  ChevronRight,
  Crown,
  Lock,
  Minus,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  TrendingUp,
  User,
} from 'lucide-react';
import { ASSETS, type AssetSymbol } from '@radema/engine';
import type { ArenaUnitMode } from '@/lib/api-types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';
import type { LiveAgentMetrics } from '@/lib/hooks/useLiveArenaMetrics';
import { ROW_VARIANTS } from '@/lib/motion';
import { formatSignedPct, formatSignedUsd } from '@/lib/format';
import { AgentSigil } from './AgentSigil';
import { formatAgentCreator, isSealedLiveUserAgent } from './TopPodium';

export interface LeaderboardTableProps {
  strategies: readonly PublicScoredStrategy[];
  metricsById?: Record<string, LiveAgentMetrics>;
  liveRankedIds?: readonly string[];
  unitMode?: ArenaUnitMode;
  selectedGenomeId: string | null;
  highlightedGenomeId?: string | null;
  onHighlightGenome?: (genomeId: string | null) => void;
  onInspectStrategy: (strategyId: string) => void;
  originFilter?: 'all' | 'user';
  onOpenForge?: () => void;
  isLoading: boolean;
}

type AssetFilter = 'ALL' | AssetSymbol;

function getMarketSideDisplay(
  item: PublicScoredStrategy,
  liveMetrics?: LiveAgentMetrics,
): {
  direction: 'long' | 'short' | 'flat' | 'perp';
  label: string;
  tone: string;
  tooltip: string;
} {
  const asset = item.genome.asset;

  if (liveMetrics?.hasLiveAnchor) {
    if (liveMetrics.livePosition > 0) {
      return {
        direction: 'long',
        label: `LONG ${asset}`,
        tone: 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]',
        tooltip: 'Betting price goes UP',
      };
    }
    if (liveMetrics.livePosition < 0) {
      return {
        direction: 'short',
        label: `SHORT ${asset}`,
        tone: 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]',
        tooltip: 'Betting price goes DOWN',
      };
    }
    return {
      direction: 'flat',
      label: `FLAT ${asset}`,
      tone: 'border-white/[0.1] bg-white/[0.04] text-[#9FA8BE]',
      tooltip: 'Waiting in cash',
    };
  }

  const sig = item.simulation.lastSignal;
  if (typeof sig === 'number') {
    if (sig > 0.05) {
      return {
        direction: 'long',
        label: `LONG ${asset}`,
        tone: 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]',
        tooltip: 'Betting price goes UP',
      };
    }
    if (sig < -0.05) {
      return {
        direction: 'short',
        label: `SHORT ${asset}`,
        tone: 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]',
        tooltip: 'Betting price goes DOWN',
      };
    }
    return {
      direction: 'flat',
      label: `FLAT ${asset}`,
      tone: 'border-white/[0.1] bg-white/[0.04] text-[#9FA8BE]',
      tooltip: 'Waiting in cash',
    };
  }

  return {
    direction: 'perp',
    label: `${asset}-PERP`,
    tone: 'border-white/[0.1] bg-white/[0.04] text-[#C5CCD9]',
    tooltip: `Competing on ${asset} perpetual`,
  };
}

export function LeaderboardTable({
  strategies,
  metricsById = {},
  liveRankedIds,
  unitMode = 'usd',
  selectedGenomeId,
  highlightedGenomeId = null,
  onHighlightGenome,
  onInspectStrategy,
  originFilter = 'all',
  onOpenForge,
  isLoading,
}: LeaderboardTableProps) {
  const [assetFilter, setAssetFilter] = useState<AssetFilter>('ALL');

  const rankedAll = useMemo(() => {
    if (liveRankedIds && liveRankedIds.length > 0) {
      const byId = new Map(strategies.map((s) => [s.genome.id, s]));
      const ordered: PublicScoredStrategy[] = [];
      for (const id of liveRankedIds) {
        const match = byId.get(id);
        if (match) ordered.push(match);
      }
      for (const s of strategies) {
        if (!ordered.some((x) => x.genome.id === s.genome.id)) ordered.push(s);
      }
      return ordered;
    }

    return [...strategies].sort((a, b) => {
      if (a.passedGate !== b.passedGate) return a.passedGate ? -1 : 1;
      if (b.qualityScore !== a.qualityScore) return b.qualityScore - a.qualityScore;
      return b.simulation.netReturnPct - a.simulation.netReturnPct;
    });
  }, [liveRankedIds, strategies]);

  const globalRankById = useMemo(() => {
    const map = new Map<string, number>();
    rankedAll.forEach((item, idx) => {
      map.set(item.genome.id, idx + 1);
    });
    return map;
  }, [rankedAll]);

  const rows = useMemo(() => {
    return rankedAll.filter((s) => {
      if (originFilter === 'user' && s.genome.origin !== 'user') return false;
      if (assetFilter !== 'ALL' && s.genome.asset !== assetFilter) return false;
      return true;
    });
  }, [assetFilter, originFilter, rankedAll]);

  const hasAnyUserAgents = useMemo(
    () => strategies.some((s) => s.genome.origin === 'user'),
    [strategies],
  );

  if (!isLoading && originFilter === 'user' && !hasAnyUserAgents) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-white/[0.07] bg-[#050608]/65 px-6 py-12 text-center">
        <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[#F5A623]/30 bg-[#F5A623]/12 text-[#F5A623]">
          <User className="h-5 w-5" />
        </div>
        <h3 className="mt-4 font-display text-base font-semibold text-[#F5F2EB]">
          No user agents competing in this round yet
        </h3>
        <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#9FA8BE]">
          Build an agent in 60 seconds to claim the 55% HYPE arena pool. Every qualifying user agent splits live Hyperliquid rewards with zero cut taken by protocol AI.
        </p>
        {onOpenForge && (
          <button
            type="button"
            onClick={onOpenForge}
            className="mt-5 inline-flex items-center gap-2 rounded-xl border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-4 py-2.5 font-display text-xs font-semibold text-[#050608] shadow-[0_8px_22px_-8px_rgba(245,166,35,0.65)] transition-all hover:brightness-105"
          >
            Build Your Agent
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3.5">
      {/* Lightweight Asset Filter Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-[#8F98AD]">
          {originFilter === 'user'
            ? 'User-built agents competing for the 55% HYPE arena prize pool.'
            : 'All active agents ranked on live 30-minute Hyperliquid performance. Hover to spotlight on chart.'}
        </p>

        <div className="flex flex-wrap items-center gap-1">
          {(['ALL', ...ASSETS] as const).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setAssetFilter(item)}
              className={`whitespace-nowrap rounded-lg border px-2.5 py-1 font-mono text-[10px] transition-colors ${
                assetFilter === item
                  ? 'border-[#F5A623]/40 bg-[#F5A623]/15 text-[#FFD166]'
                  : 'border-white/[0.06] bg-white/[0.02] text-[#8F98AD] hover:border-white/[0.14] hover:text-[#F5F2EB]'
              }`}
            >
              {item === 'ALL' ? 'All Markets' : item}
            </button>
          ))}
        </div>
      </div>

      {/* Clean 6-Column Human-Readable Battle Table */}
      <div className="overflow-x-auto rounded-xl border border-white/[0.06] bg-[#050608]/75">
        {isLoading ? (
          <div className="space-y-2 p-3.5">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="radema-shimmer h-12 w-full rounded-lg" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <div className="flex h-36 items-center justify-center text-xs text-[#8F98AD]">
            No agents currently trading {assetFilter}.
          </div>
        ) : (
          <table className="w-full min-w-[660px] border-collapse text-left">
            <thead>
              <tr className="border-b border-white/[0.07] font-mono text-[10px] tracking-[0.1em] text-[#8F98AD] uppercase">
                <th className="whitespace-nowrap py-3 pr-2 pl-4 font-medium">Rank</th>
                <th className="whitespace-nowrap px-3 py-3 font-medium">Agent &amp; Creator</th>
                <th className="whitespace-nowrap px-3 py-3 font-medium">Market &amp; Side</th>
                <th className="whitespace-nowrap px-3 py-3 text-right font-medium">30m Live PnL</th>
                <th className="whitespace-nowrap px-3 py-3 font-medium">Status</th>
                <th className="whitespace-nowrap py-3 pr-4 pl-3 text-right font-medium">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.045] text-xs">
              {rows.map((item, idx) => {
                const rank = globalRankById.get(item.genome.id) ?? idx + 1;
                const isSelected = selectedGenomeId === item.genome.id;
                const isHighlighted = highlightedGenomeId === item.genome.id;
                const isUser = item.genome.origin === 'user';
                const isSealedLive = isSealedLiveUserAgent(item);
                const live = metricsById[item.genome.id];
                const side = getMarketSideDisplay(item, live);
                const creator = formatAgentCreator(item);
                const isLeading = !isSealedLive && item.passedGate && rank <= 3;
                const pnlPct = live ? live.liveReturnPct : item.simulation.netReturnPct;
                const pnlUsd = live ? live.liveDollarPnl : (pnlPct / 100) * 10_000;

                return (
                  <motion.tr
                    key={item.genome.id}
                    custom={idx}
                    variants={ROW_VARIANTS}
                    initial="hidden"
                    animate="visible"
                    onMouseEnter={() => onHighlightGenome?.(item.genome.id)}
                    onMouseLeave={() => onHighlightGenome?.(null)}
                    onClick={() => onInspectStrategy(item.genome.id)}
                    className={`group cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-[#F5A623]/[0.1]'
                        : isHighlighted
                          ? 'bg-white/[0.045]'
                          : 'hover:bg-white/[0.03]'
                    }`}
                  >
                    {/* Rank */}
                    <td className="whitespace-nowrap py-3.5 pr-2 pl-4 font-mono tabular-nums">
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          rank === 1 ? 'text-[#FFD166]' : 'text-[#9FA8BE]'
                        }`}
                      >
                        #{rank}
                      </span>
                    </td>

                    {/* Agent & Creator */}
                    <td className="px-3 py-3.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <AgentSigil strategyId={item.genome.id} index={idx} size={30} />
                        <div className="min-w-0">
                          <div className="flex min-w-0 flex-nowrap items-center gap-2">
                            <span className="max-w-[220px] truncate font-display text-[13px] font-medium text-[#F5F2EB] transition-colors group-hover:text-[#FFD166]">
                              {item.genome.name}
                            </span>
                            <span
                              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[9.5px] leading-none font-medium ${
                                isUser
                                  ? 'border-[#F5A623]/35 bg-[#F5A623]/12 text-[#FFD166]'
                                  : 'border-white/[0.09] bg-white/[0.03] text-[#9FA8BE]'
                              }`}
                            >
                              {isUser ? (
                                <User className="h-2.5 w-2.5 shrink-0 text-[#F5A623]" />
                              ) : (
                                <Sparkles className="h-2.5 w-2.5 shrink-0 text-[#8F98AD]" />
                              )}
                              {isUser ? 'User Agent' : 'Protocol AI'}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-[#8F98AD]">
                            {creator}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Market & Side */}
                    <td className="whitespace-nowrap px-3 py-3.5">
                      <span
                        title={side.tooltip}
                        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 font-mono text-[10.5px] leading-none font-semibold tracking-wide ${side.tone}`}
                      >
                        {side.direction === 'long' ? (
                          <TrendingUp className="h-2.5 w-2.5 shrink-0" />
                        ) : side.direction === 'short' ? (
                          <TrendingDown className="h-2.5 w-2.5 shrink-0" />
                        ) : side.direction === 'flat' ? (
                          <Minus className="h-2.5 w-2.5 shrink-0" />
                        ) : (
                          <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#8F98AD]" />
                        )}
                        {side.label}
                      </span>
                    </td>

                    {/* 30m Live PnL */}
                    <td
                      className={`whitespace-nowrap px-3 py-3.5 text-right font-mono text-[13px] font-semibold tabular-nums ${
                        isSealedLive
                          ? 'text-[#FFD166]'
                          : pnlPct >= 0
                            ? 'text-[#2EE59D]'
                            : 'text-[#FF4D6D]'
                      }`}
                    >
                      {isSealedLive ? (
                        <span
                          title="PnL stays hidden during the 30m round and unlocks at settlement"
                          className="inline-flex items-center justify-end gap-1 text-xs font-medium text-[#FFD166]"
                        >
                          <Lock className="h-3 w-3 shrink-0 text-[#F5A623]" />
                          Sealed
                        </span>
                      ) : unitMode === 'usd' ? (
                        formatSignedUsd(pnlUsd, Math.abs(pnlUsd) >= 100 ? 0 : 2)
                      ) : (
                        formatSignedPct(pnlPct, 2)
                      )}
                    </td>

                    {/* Status */}
                    <td className="whitespace-nowrap px-3 py-3.5">
                      {isSealedLive ? (
                        <span
                          title="Running live in this 30m round — metrics & survival checks unlock at settlement"
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#F5A623]/40 bg-[#F5A623]/15 px-2.5 py-0.5 font-mono text-[10.5px] leading-none font-medium text-[#FFD166]"
                        >
                          <Lock className="h-3 w-3 shrink-0 text-[#F5A623]" />
                          Sealed · Running Live
                        </span>
                      ) : isLeading ? (
                        <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#F5A623]/35 bg-[#F5A623]/12 px-2.5 py-0.5 font-mono text-[10.5px] leading-none font-medium text-[#FFD166]">
                          <Crown className="h-3 w-3 shrink-0 text-[#F5A623]" />
                          Leading
                        </span>
                      ) : item.passedGate ? (
                        <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#2EE59D]/30 bg-[#2EE59D]/10 px-2.5 py-0.5 font-mono text-[10.5px] leading-none font-medium text-[#2EE59D]">
                          <ShieldCheck className="h-3 w-3 shrink-0" />
                          Qualified
                        </span>
                      ) : (
                        <span
                          title="Still racing in the live 30m round — final survival gate is evaluated at settlement"
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-0.5 font-mono text-[10.5px] leading-none font-medium text-[#9FA8BE]"
                        >
                          <Activity className="h-3 w-3 shrink-0 text-[#8F98AD]" />
                          Tracking
                        </span>
                      )}
                    </td>

                    {/* Inspect */}
                    <td className="whitespace-nowrap py-3.5 pr-4 pl-3 text-right">
                      <span className="inline-flex items-center gap-1 whitespace-nowrap font-mono text-[11px] text-[#8F98AD] transition-colors group-hover:text-[#FFD166]">
                        Inspect
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 transition-transform group-hover:translate-x-0.5" />
                      </span>
                    </td>
                  </motion.tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
