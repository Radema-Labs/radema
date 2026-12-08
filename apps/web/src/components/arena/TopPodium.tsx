'use client';

import { useMemo } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, ArrowUpRight, Copy, Crown, Lock, Minus, Sparkles, TrendingDown, TrendingUp, User } from 'lucide-react';
import { REDACTED_USER_DSL, type ArenaUnitMode, type CloneTemplate } from '@/lib/api-types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';
import type { LiveAgentMetrics } from '@/lib/hooks/useLiveArenaMetrics';
import { RADEMA_EASE } from '@/lib/motion';
import { selectDistinctPublicLeaders } from '@/lib/arena-clarity';
import { formatSignedPct, formatSignedUsd, truncateAddress } from '@/lib/format';
import { buildWallStreetShareOnXUrl } from '@/lib/wall-street-analytics';
import { AgentSigil } from './AgentSigil';

function shortGenomeTag(id: string): string {
  const seg = id.split('-').filter(Boolean).pop() ?? id;
  const clean = seg.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return (clean.slice(-4) || id.slice(-4).toUpperCase()).trim();
}

export interface TopPodiumProps {
  strategies: readonly PublicScoredStrategy[];
  metricsById: Record<string, LiveAgentMetrics>;
  liveRankedIds: readonly string[];
  unitMode: ArenaUnitMode;
  highlightedGenomeId: string | null;
  onHighlightGenome: (genomeId: string | null) => void;
  onInspectGenome: (genomeId: string) => void;
  onCloneAgent?: (template: CloneTemplate) => void;
  isLoading: boolean;
}

export function formatMarketSide(
  item: PublicScoredStrategy,
  liveMetrics?: LiveAgentMetrics,
): {
  label: string;
  direction: 'long' | 'short' | 'flat' | 'perp';
  tone: string;
  tooltip: string;
} {
  const asset = item.genome.asset;

  if (liveMetrics?.hasLiveAnchor) {
    if (liveMetrics.livePosition > 0) {
      return {
        label: `LONG ${asset}`,
        direction: 'long',
        tone: 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]',
        tooltip: 'Betting price goes UP',
      };
    }
    if (liveMetrics.livePosition < 0) {
      return {
        label: `SHORT ${asset}`,
        direction: 'short',
        tone: 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]',
        tooltip: 'Betting price goes DOWN',
      };
    }
    return {
      label: `FLAT ${asset}`,
      direction: 'flat',
      tone: 'border-white/[0.1] bg-white/[0.04] text-[#9FA8BE]',
      tooltip: 'Waiting in cash',
    };
  }

  const sig = item.simulation.lastSignal;
  if (typeof sig === 'number') {
    if (sig > 0.05) {
      return {
        label: `LONG ${asset}`,
        direction: 'long',
        tone: 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]',
        tooltip: 'Betting price goes UP',
      };
    }
    if (sig < -0.05) {
      return {
        label: `SHORT ${asset}`,
        direction: 'short',
        tone: 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]',
        tooltip: 'Betting price goes DOWN',
      };
    }
    return {
      label: `FLAT ${asset}`,
      direction: 'flat',
      tone: 'border-white/[0.1] bg-white/[0.04] text-[#9FA8BE]',
      tooltip: 'Waiting in cash',
    };
  }

  return {
    label: `${asset}-PERP`,
    direction: 'perp',
    tone: 'border-white/[0.1] bg-white/[0.04] text-[#C5CCD9]',
    tooltip: `Competing on ${asset} perpetual`,
  };
}

export function isSealedLiveUserAgent(item: PublicScoredStrategy): boolean {
  if (item.genome.origin !== 'user') return false;
  const dsl = item.genome.dsl;
  return (
    dsl === REDACTED_USER_DSL ||
    dsl.includes('REDACTED') ||
    dsl.startsWith('[SEALED') ||
    (item.simulation.equityCurve.length === 0 && item.simulation.activeBars === 0)
  );
}

export function formatAgentCreator(item: PublicScoredStrategy): string {
  if (item.genome.origin === 'user') {
    return item.genome.wallet ? truncateAddress(item.genome.wallet) : 'User Strategist';
  }
  if (item.genome.origin === 'genesis') {
    return 'Genesis Seed';
  }
  return `Evolved Gen ${item.genome.generation}`;
}

export function TopPodium({
  strategies,
  metricsById,
  liveRankedIds,
  unitMode,
  highlightedGenomeId,
  onHighlightGenome,
  onInspectGenome,
  onCloneAgent,
  isLoading,
}: TopPodiumProps) {
  const prefersReducedMotion = useReducedMotion();

  const podium = useMemo(
    () =>
      selectDistinctPublicLeaders({
        strategies,
        liveRankedIds,
        metricsById,
        limit: 3,
      }),
    [liveRankedIds, metricsById, strategies],
  );

  const duplicatePodiumNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of podium) {
      counts.set(s.genome.name, (counts.get(s.genome.name) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [name, count] of counts) {
      if (count > 1) dups.add(name);
    }
    return dups;
  }, [podium]);

  if (isLoading) {
    return (
      <section aria-label="Top 3 Live Agents" className="grid grid-cols-1 gap-5 md:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="radema-shimmer h-[196px] rounded-2xl border border-white/[0.06]"
          />
        ))}
      </section>
    );
  }

  if (podium.length === 0) {
    return null;
  }

  return (
    <section aria-label="Top 3 Live Agents">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-sm font-semibold tracking-wide text-[#F5F2EB]">
            Live Round Podium
          </h2>
          <p className="mt-0.5 text-xs text-[#8F98AD]">
            Top 3 live bots on simulated $10,000 paper portfolios ($0 deposit · Protocol AI takes 0% of HYPE prizes).
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
        {(() => {
          const leaderItem = podium[0]!;
          const leaderLive = metricsById[leaderItem.genome.id];
          const leaderPct = leaderLive ? leaderLive.liveReturnPct : leaderItem.simulation.netReturnPct;
          const leaderUsd = leaderLive ? leaderLive.liveDollarPnl : (leaderPct / 100) * 10_000;
          const runnerUpItem = podium[1];
          const runnerUpLive = runnerUpItem ? metricsById[runnerUpItem.genome.id] : undefined;
          const runnerUpPct = runnerUpItem
            ? runnerUpLive
              ? runnerUpLive.liveReturnPct
              : runnerUpItem.simulation.netReturnPct
            : leaderPct;
          const runnerUpUsd = runnerUpItem
            ? runnerUpLive
              ? runnerUpLive.liveDollarPnl
              : (runnerUpPct / 100) * 10_000
            : leaderUsd;

          return podium.map((item, idx) => {
          const rank = idx + 1;
          const isFirst = rank === 1;
          const isUser = item.genome.origin === 'user';
          const isSealedLive = isSealedLiveUserAgent(item);
          const isHighlighted = highlightedGenomeId === item.genome.id;
          const live = metricsById[item.genome.id];
          const side = formatMarketSide(item, live);
          const creator = formatAgentCreator(item);
          const pnlPct = live ? live.liveReturnPct : item.simulation.netReturnPct;
          const pnlUsd = live ? live.liveDollarPnl : (pnlPct / 100) * 10_000;
          const isPositive = unitMode === 'usd' ? pnlUsd >= 0 : pnlPct >= 0;

          // Keep positive PnL strictly Surgical Emerald even on minor intra-tick pullbacks
          const pnlTone = isPositive ? 'text-[#2EE59D]' : 'text-[#FF4D6D]';

          // Visual Lead-Gap / Chase Progress Bar relative to #1
          const spreadFromLeaderPct = leaderPct - pnlPct;
          const spreadFromLeaderUsd = leaderUsd - pnlUsd;
          const chaseFillPct = isFirst
            ? 100
            : spreadFromLeaderPct <= 0
              ? 98
              : Math.max(12, Math.min(96, Math.round(100 * Math.exp(-spreadFromLeaderPct / 1.2))));

          let gapSummary: string;
          if (isFirst) {
            const leadDeltaUsd = leaderUsd - runnerUpUsd;
            const leadDeltaPct = leaderPct - runnerUpPct;
            if (!runnerUpItem) {
              gapSummary = 'Leading the round';
            } else if (Math.abs(leadDeltaUsd) < 0.5 && Math.abs(leadDeltaPct) < 0.01) {
              gapSummary = 'Neck & neck with #2';
            } else if (leadDeltaPct < 0) {
              gapSummary = 'Leading #2 on quality';
            } else {
              gapSummary =
                unitMode === 'usd'
                  ? `${formatSignedUsd(leadDeltaUsd, Math.abs(leadDeltaUsd) >= 100 ? 0 : 2)} ahead of #2`
                  : `${formatSignedPct(leadDeltaPct, 2)} ahead of #2`;
            }
          } else if (Math.abs(spreadFromLeaderUsd) < 0.5 && Math.abs(spreadFromLeaderPct) < 0.01) {
            gapSummary = 'Tied with #1';
          } else if (spreadFromLeaderPct < 0) {
            gapSummary = 'Ahead on PnL · trailing quality';
          } else {
            gapSummary =
              unitMode === 'usd'
                ? `${formatSignedUsd(-spreadFromLeaderUsd, Math.abs(spreadFromLeaderUsd) >= 100 ? 0 : 2)} behind #1`
                : `${formatSignedPct(-spreadFromLeaderPct, 2)} behind #1`;
          }

          const canClone =
            Boolean(onCloneAgent) &&
            item.genome.origin !== 'user' &&
            item.genome.dsl.trim().length > 0 &&
            item.genome.dsl !== REDACTED_USER_DSL;

          const shareOnXUrl =
            !isSealedLive && item.genome.origin !== 'user'
              ? buildWallStreetShareOnXUrl({
                  title: `${item.genome.name} is #${rank} live on RADEMA`,
                  asset: item.genome.asset,
                  pnlPct,
                })
              : null;

          return (
            <motion.div
              key={item.genome.id}
              role="button"
              tabIndex={0}
              whileHover={prefersReducedMotion ? undefined : { y: -2 }}
              transition={{ duration: 0.2, ease: RADEMA_EASE }}
              onMouseEnter={() => onHighlightGenome(item.genome.id)}
              onMouseLeave={() => onHighlightGenome(null)}
              onFocus={() => onHighlightGenome(item.genome.id)}
              onBlur={() => onHighlightGenome(null)}
              onClick={() => onInspectGenome(item.genome.id)}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  onInspectGenome(item.genome.id);
                }
              }}
              className={`group flex h-full cursor-pointer flex-col rounded-2xl p-5 text-left transition-all focus:outline-none focus-visible:ring-1 focus-visible:ring-[#F5A623] ${
                isFirst ? 'radema-card-amber' : 'radema-card'
              } ${
                isHighlighted
                  ? 'border-[#F5A623]/55 shadow-[inset_0_1px_0_rgba(255,209,102,0.28),0_20px_48px_-24px_rgba(245,166,35,0.32)]'
                  : ''
              }`}
            >
              {/* Top Row: Rank + Origin + Market/Side */}
              <div className="flex flex-nowrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-0.5 font-mono text-xs leading-none font-semibold tabular-nums ${
                      isFirst
                        ? 'border-[#F5A623]/45 bg-[#F5A623]/18 text-[#FFD166]'
                        : 'border-white/[0.1] bg-white/[0.04] text-[#F5F2EB]'
                    }`}
                  >
                    {isFirst && <Crown className="h-3 w-3 shrink-0 text-[#F5A623]" />}
                    #{rank}
                  </span>

                  <span
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px] leading-none font-medium ${
                      isUser
                        ? 'border-[#F5A623]/35 bg-[#F5A623]/12 text-[#FFD166]'
                        : 'border-white/[0.1] bg-white/[0.04] text-[#C5CCD9]'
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

                <span
                  title={side.tooltip}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 font-mono text-[10px] leading-none font-semibold tracking-wide ${side.tone}`}
                >
                  {side.direction === 'long' && <TrendingUp className="h-2.5 w-2.5 shrink-0" />}
                  {side.direction === 'short' && <TrendingDown className="h-2.5 w-2.5 shrink-0" />}
                  {side.direction === 'flat' && <Minus className="h-2.5 w-2.5 shrink-0" />}
                  {side.label}
                </span>
              </div>

              {/* Middle: Sigil + Name + Creator + Big Live PnL */}
              <div className="mt-4 flex-1">
                <div className="flex items-center gap-2.5">
                  <AgentSigil strategyId={item.genome.id} index={idx} size={34} />
                  <div className="min-w-0">
                    <div className="truncate font-display text-base font-semibold tracking-tight text-[#F5F2EB] transition-colors group-hover:text-[#FFD166]">
                      {duplicatePodiumNames.has(item.genome.name)
                        ? `${item.genome.name} · ${shortGenomeTag(item.genome.id)}`
                        : item.genome.name}
                    </div>
                    <div className="truncate font-mono text-[11px] text-[#8F98AD]">{creator}</div>
                  </div>
                </div>

                <div className="mt-4 flex items-baseline justify-between gap-2">
                  {isSealedLive ? (
                    <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#F5A623]/35 bg-[#F5A623]/12 px-2.5 py-1 font-mono text-sm font-semibold text-[#FFD166]">
                      <Lock className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                      Sealed · Running Live
                    </span>
                  ) : (
                    <>
                      <span
                        className={`font-mono text-3xl leading-none font-semibold tracking-tight whitespace-nowrap tabular-nums transition-colors duration-200 ${pnlTone}`}
                      >
                        {unitMode === 'usd'
                          ? formatSignedUsd(pnlUsd, Math.abs(pnlUsd) >= 100 ? 0 : 2)
                          : formatSignedPct(pnlPct, 2)}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] leading-none whitespace-nowrap tabular-nums text-[#8F98AD]">
                        {unitMode === 'usd'
                          ? formatSignedPct(pnlPct, 2)
                          : formatSignedUsd(pnlUsd, 2)}
                      </span>
                    </>
                  )}
                </div>

                {/* Visual Lead-Gap / Chase Progress Bar */}
                <div className="mt-3 flex flex-col gap-1">
                  <div className="flex min-w-0 items-center justify-between gap-2 font-mono text-[10px] tabular-nums text-[#8F98AD]">
                    <span className="shrink-0 whitespace-nowrap">
                      {isFirst ? 'Round Pace' : 'Chase vs #1'}
                    </span>
                    <span
                      title={
                        gapSummary.toLowerCase().includes('quality')
                          ? 'Ranked by steady risk-adjusted return, not lucky swings'
                          : undefined
                      }
                      className={`min-w-0 truncate text-right ${
                        isFirst ? 'text-[#FFD166]' : 'text-[#9FA8BE]'
                      } ${gapSummary.toLowerCase().includes('quality') ? 'cursor-help' : ''}`}
                    >
                      {gapSummary}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                    <div
                      className={`h-full rounded-full ${
                        prefersReducedMotion ? '' : 'transition-all duration-300'
                      } ${
                        isFirst
                          ? 'bg-gradient-to-r from-[#F5A623] via-[#FFD166] to-[#2EE59D]'
                          : 'bg-gradient-to-r from-[#8F98AD]/60 to-[#F5A623]/80'
                      }`}
                      style={{ width: `${chaseFillPct}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Footer: Prize Eligibility + Inspect */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-[11px]">
                <span
                  className={`min-w-0 truncate ${
                    isUser
                      ? isSealedLive || item.passedGate
                        ? 'font-medium text-[#FFD166]'
                        : 'text-[#8F98AD]'
                      : 'text-[#8F98AD]'
                  }`}
                >
                  {isUser
                    ? isSealedLive
                      ? 'Sealed · Running Live'
                      : item.passedGate
                        ? 'Est. Share of HYPE Pool'
                        : 'Below Survival Gate'
                    : 'Benchmark AI · 0% Prize Cut'}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {shareOnXUrl && (
                    <a
                      href={shareOnXUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      title={`Share ${item.genome.name} on X`}
                      className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md border border-white/[0.1] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium text-[#C5CCD9] transition-colors hover:border-[#F5A623]/50 hover:text-[#FFD166]"
                    >
                      Share
                      <ArrowUpRight className="h-2.5 w-2.5 shrink-0" />
                    </a>
                  )}
                  {canClone && onCloneAgent && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloneAgent({
                          sourceName: item.genome.name,
                          asset: item.genome.asset,
                          dsl: item.genome.dsl,
                          stopLossBps: item.genome.stopLossBps,
                          cooldownBars: item.genome.cooldownBars,
                          autoPreview: true,
                        });
                      }}
                      title={`Clone ${item.genome.name} into Build Agent`}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#F5A623]/40 bg-[#F5A623]/12 px-2 py-0.5 font-mono text-[10.5px] leading-none font-semibold text-[#FFD166] transition-colors hover:border-[#F5A623]/75 hover:bg-[#F5A623]/25"
                    >
                      <Copy className="h-2.5 w-2.5 shrink-0" />
                      Clone
                    </button>
                  )}
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[11px] text-[#9FA8BE] transition-colors group-hover:text-[#FFD166]">
                    Inspect
                    <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
                  </span>
                </div>
              </div>
            </motion.div>
          );
        });
        })()}
      </div>
    </section>
  );
}
