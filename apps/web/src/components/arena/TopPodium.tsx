'use client';

import { useMemo } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, Crown, Sparkles, User } from 'lucide-react';
import type { ArenaUnitMode } from '@/lib/api-types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';
import type { LiveAgentMetrics } from '@/lib/hooks/useLiveArenaMetrics';
import { RADEMA_EASE } from '@/lib/motion';
import { formatSignedPct, formatSignedUsd, truncateAddress } from '@/lib/format';
import { AgentSigil } from './AgentSigil';

export interface TopPodiumProps {
  strategies: readonly PublicScoredStrategy[];
  metricsById: Record<string, LiveAgentMetrics>;
  liveRankedIds: readonly string[];
  unitMode: ArenaUnitMode;
  highlightedGenomeId: string | null;
  onHighlightGenome: (genomeId: string | null) => void;
  onInspectGenome: (genomeId: string) => void;
  isLoading: boolean;
}

export function formatMarketSide(
  item: PublicScoredStrategy,
  liveMetrics?: LiveAgentMetrics,
): {
  label: string;
  tone: string;
} {
  const asset = item.genome.asset;

  if (liveMetrics?.hasLiveAnchor) {
    if (liveMetrics.livePosition > 0) {
      return {
        label: `LONG ${asset}`,
        tone: 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]',
      };
    }
    if (liveMetrics.livePosition < 0) {
      return {
        label: `SHORT ${asset}`,
        tone: 'border-[#F43F5E]/35 bg-[#F43F5E]/12 text-[#FF4D6D]',
      };
    }
    return {
      label: `FLAT ${asset}`,
      tone: 'border-white/[0.1] bg-white/[0.04] text-[#9FA8BE]',
    };
  }

  const sig = item.simulation.lastSignal;
  if (typeof sig === 'number') {
    if (sig > 0.05) {
      return {
        label: `LONG ${asset}`,
        tone: 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]',
      };
    }
    if (sig < -0.05) {
      return {
        label: `SHORT ${asset}`,
        tone: 'border-[#F43F5E]/35 bg-[#F43F5E]/12 text-[#FF4D6D]',
      };
    }
    return {
      label: `FLAT ${asset}`,
      tone: 'border-white/[0.1] bg-white/[0.04] text-[#9FA8BE]',
    };
  }

  return {
    label: `${asset}-PERP`,
    tone: 'border-white/[0.1] bg-white/[0.04] text-[#C5CCD9]',
  };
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
  isLoading,
}: TopPodiumProps) {
  const prefersReducedMotion = useReducedMotion();

  const podium = useMemo(() => {
    const byId = new Map(strategies.map((s) => [s.genome.id, s]));
    const ordered: PublicScoredStrategy[] = [];
    for (const id of liveRankedIds) {
      const match = byId.get(id);
      if (match) ordered.push(match);
      if (ordered.length >= 3) break;
    }
    if (ordered.length < 3) {
      for (const s of strategies) {
        if (!ordered.some((x) => x.genome.id === s.genome.id)) {
          ordered.push(s);
        }
        if (ordered.length >= 3) break;
      }
    }
    return ordered;
  }, [liveRankedIds, strategies]);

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
            Top 3 performing agents right now — ticking live on Hyperliquid mid prices.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
        {podium.map((item, idx) => {
          const rank = idx + 1;
          const isFirst = rank === 1;
          const isUser = item.genome.origin === 'user';
          const isHighlighted = highlightedGenomeId === item.genome.id;
          const live = metricsById[item.genome.id];
          const side = formatMarketSide(item, live);
          const creator = formatAgentCreator(item);
          const pnlPct = live ? live.liveReturnPct : item.simulation.netReturnPct;
          const pnlUsd = live ? live.liveDollarPnl : (pnlPct / 100) * 10_000;

          const pnlTone =
            live?.flash === 'up'
              ? 'text-[#2EE59D]'
              : live?.flash === 'down'
                ? 'text-[#F43F5E]'
                : pnlPct >= 0
                  ? 'text-[#2EE59D]'
                  : 'text-[#F43F5E]';

          return (
            <motion.button
              key={item.genome.id}
              type="button"
              whileHover={prefersReducedMotion ? undefined : { y: -2 }}
              transition={{ duration: 0.2, ease: RADEMA_EASE }}
              onMouseEnter={() => onHighlightGenome(item.genome.id)}
              onMouseLeave={() => onHighlightGenome(null)}
              onFocus={() => onHighlightGenome(item.genome.id)}
              onBlur={() => onHighlightGenome(null)}
              onClick={() => onInspectGenome(item.genome.id)}
              className={`group flex flex-col justify-between rounded-2xl p-5 text-left transition-all focus:outline-none focus-visible:ring-1 focus-visible:ring-[#F5A623] ${
                isFirst ? 'radema-card-amber' : 'radema-card'
              } ${
                isHighlighted
                  ? 'border-[#F5A623]/55 shadow-[inset_0_1px_0_rgba(255,209,102,0.28),0_20px_48px_-24px_rgba(245,166,35,0.32)]'
                  : ''
              }`}
            >
              {/* Top Row: Rank + Origin + Market/Side */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-mono text-xs font-semibold tabular-nums ${
                      isFirst
                        ? 'border-[#F5A623]/45 bg-[#F5A623]/18 text-[#FFD166]'
                        : 'border-white/[0.1] bg-white/[0.04] text-[#F5F2EB]'
                    }`}
                  >
                    {isFirst && <Crown className="h-3 w-3 text-[#F5A623]" />}
                    #{rank}
                  </span>

                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-medium ${
                      isUser
                        ? 'border-[#F5A623]/35 bg-[#F5A623]/12 text-[#FFD166]'
                        : 'border-white/[0.1] bg-white/[0.04] text-[#C5CCD9]'
                    }`}
                  >
                    {isUser ? (
                      <User className="h-2.5 w-2.5 text-[#F5A623]" />
                    ) : (
                      <Sparkles className="h-2.5 w-2.5 text-[#8F98AD]" />
                    )}
                    {isUser ? 'User Agent' : 'Protocol AI'}
                  </span>
                </div>

                <span
                  className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wide ${side.tone}`}
                >
                  {side.label}
                </span>
              </div>

              {/* Middle: Sigil + Name + Creator + Big Live PnL */}
              <div className="mt-4">
                <div className="flex items-center gap-2.5">
                  <AgentSigil strategyId={item.genome.id} index={idx} size={34} />
                  <div className="min-w-0">
                    <div className="truncate font-display text-base font-semibold tracking-tight text-[#F5F2EB] transition-colors group-hover:text-[#FFD166]">
                      {item.genome.name}
                    </div>
                    <div className="font-mono text-[11px] text-[#8F98AD]">{creator}</div>
                  </div>
                </div>

                <div className="mt-4 flex items-baseline justify-between gap-2">
                  <span
                    className={`font-mono text-3xl font-semibold tracking-tight tabular-nums transition-colors duration-200 ${pnlTone}`}
                  >
                    {unitMode === 'usd'
                      ? formatSignedUsd(pnlUsd, Math.abs(pnlUsd) >= 100 ? 0 : 2)
                      : formatSignedPct(pnlPct, 2)}
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-[#8F98AD]">
                    {unitMode === 'usd'
                      ? formatSignedPct(pnlPct, 2)
                      : formatSignedUsd(pnlUsd, 2)}
                  </span>
                </div>
              </div>

              {/* Footer: Prize Eligibility + Inspect */}
              <div className="mt-4 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-[11px]">
                <span
                  className={
                    isUser
                      ? item.passedGate
                        ? 'font-medium text-[#FFD166]'
                        : 'text-[#8F98AD]'
                      : 'text-[#8F98AD]'
                  }
                >
                  {isUser
                    ? item.passedGate
                      ? 'Est. Share of HYPE Pool'
                      : 'Below Survival Gate'
                    : 'Benchmark AI · 0% Prize Cut'}
                </span>
                <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[#9FA8BE] transition-colors group-hover:text-[#FFD166]">
                  Inspect
                  <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
                </span>
              </div>
            </motion.button>
          );
        })}
      </div>
    </section>
  );
}
