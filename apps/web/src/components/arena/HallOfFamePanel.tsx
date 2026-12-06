'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  Crown,
  Flame,
  RefreshCw,
  Share2,
  Target,
  Trophy,
} from 'lucide-react';
import type {
  CloneTemplate,
  HallOfFameAgentEntry,
  HallOfFameApiResponse,
} from '@/lib/api-types';
import { formatSignedPct } from '@/lib/format';
import { AgentSigil } from './AgentSigil';

export interface HallOfFamePanelProps {
  data: HallOfFameApiResponse | undefined;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  onCloneAgent: (template: CloneTemplate) => void;
  onShareChampion: (agent: HallOfFameAgentEntry) => void;
  onSwitchToCards: () => void;
}

type HofSubView = 'agents' | 'predictors';

function formatOriginLabel(origin: HallOfFameAgentEntry['origin']): string {
  if (origin === 'user') return 'USER';
  if (origin === 'genesis') return 'GENESIS';
  return 'EVOLVED';
}

function renderRankBadge(rank: number) {
  if (rank === 1) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#F5A623]/45 bg-[#F5A623]/18 px-2 py-0.5 font-mono text-[11px] leading-none font-semibold tabular-nums text-[#FFD166]">
        <Crown className="h-3 w-3 shrink-0 text-[#F5A623]" />
        #1
      </span>
    );
  }
  if (rank === 2) {
    return (
      <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-white/20 bg-white/[0.08] px-2 py-0.5 font-mono text-[11px] leading-none font-semibold tabular-nums text-[#F5F2EB]">
        #2
      </span>
    );
  }
  if (rank === 3) {
    return (
      <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-[#F5A623]/25 bg-[#F5A623]/[0.08] px-2 py-0.5 font-mono text-[11px] leading-none font-semibold tabular-nums text-[#D99B3E]">
        #3
      </span>
    );
  }
  return (
    <span className="whitespace-nowrap font-mono text-xs font-medium tabular-nums text-[#8F98AD]">
      #{rank}
    </span>
  );
}

export function HallOfFamePanel({
  data,
  isLoading,
  isError,
  onRetry,
  onCloneAgent,
  onShareChampion,
  onSwitchToCards,
}: HallOfFamePanelProps) {
  const [view, setView] = useState<HofSubView>('agents');

  const topAgents = data?.topAgents ?? [];
  const topPredictors = data?.topPredictors ?? [];
  const roundsAnalyzed = data?.roundsAnalyzed ?? 0;

  return (
    <div className="flex flex-col gap-4">
      {/* Header Row: 2-Pill Toggle + Verified Rounds Metadata */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Hall of Fame Leaderboards"
          className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl border border-white/[0.08] bg-[#050608]/85 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={view === 'agents'}
            onClick={() => setView('agents')}
            className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3 py-1.5 font-display text-xs font-semibold transition-colors ${
              view === 'agents'
                ? 'border border-[#F5A623]/40 bg-[#F5A623]/18 text-[#FFD166]'
                : 'border border-transparent text-[#8F98AD] hover:text-[#F5F2EB]'
            }`}
          >
            <Trophy className="h-3.5 w-3.5 shrink-0" />
            <span>Champion Agents</span>
            <span
              className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums ${
                view === 'agents'
                  ? 'bg-[#F5A623]/25 text-[#FFD166]'
                  : 'bg-white/[0.06] text-[#9FA8BE]'
              }`}
            >
              {topAgents.length}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={view === 'predictors'}
            onClick={() => setView('predictors')}
            className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3 py-1.5 font-display text-xs font-semibold transition-colors ${
              view === 'predictors'
                ? 'border border-[#F5A623]/40 bg-[#F5A623]/18 text-[#FFD166]'
                : 'border border-transparent text-[#8F98AD] hover:text-[#F5F2EB]'
            }`}
          >
            <Target className="h-3.5 w-3.5 shrink-0" />
            <span>Top Predictors</span>
            <span
              className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums ${
                view === 'predictors'
                  ? 'bg-[#F5A623]/25 text-[#FFD166]'
                  : 'bg-white/[0.06] text-[#9FA8BE]'
              }`}
            >
              {topPredictors.length}
            </span>
          </button>
        </div>

        <span className="font-mono text-[11px] tabular-nums text-[#8F98AD]">
          {roundsAnalyzed > 0
            ? `Verified across ${roundsAnalyzed} settled 30m ${roundsAnalyzed === 1 ? 'round' : 'rounds'}`
            : 'Verified strictly from finalized 30m proofs'}
        </span>
      </div>

      {/* Loading Skeleton */}
      {isLoading && !data && (
        <div className="flex flex-col gap-2.5">
          {[0, 1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="radema-shimmer h-14 w-full rounded-xl border border-white/[0.06]"
            />
          ))}
        </div>
      )}

      {/* Error State */}
      {isError && !data && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-[#F43F5E]/30 bg-[#F43F5E]/[0.06] px-6 py-10 text-center">
          <AlertTriangle className="h-6 w-6 text-[#F43F5E]" />
          <h3 className="mt-3 font-display text-sm font-semibold text-[#F5F2EB]">
            Unable to load Hall of Fame
          </h3>
          <p className="mt-1 max-w-sm text-xs text-[#9FA8BE]">
            Could not fetch finalized round standings right now.
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.05] px-3 py-1.5 font-mono text-xs text-[#F5F2EB] transition-colors hover:border-[#F5A623]/45 hover:text-[#FFD166]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      {/* View 1: Champion Agents */}
      {data && view === 'agents' && (
        <>
          {topAgents.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-white/[0.07] bg-[#050608]/65 px-6 py-12 text-center">
              <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[#F5A623]/30 bg-[#F5A623]/12 text-[#F5A623]">
                <Award className="h-5 w-5" />
              </div>
              <h3 className="mt-4 font-display text-base font-semibold text-[#F5F2EB]">
                No Settled Rounds Yet
              </h3>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#9FA8BE]">
                Hall of Fame rankings aggregate exclusively from finalized 30-minute Merkle proofs so mid-epoch strategies stay sealed.
              </p>
            </div>
          ) : (
            <>
              {/* Mobile Stacked Obsidian Card List (Zero Horizontal Clipping on 390px) */}
              <div className="flex flex-col gap-2.5 md:hidden">
                {topAgents.map((agent) => {
                  const canClone = agent.canonicalDSL.trim().length > 0;
                  return (
                    <article
                      key={`mobile-agent-${agent.id}`}
                      className={`rounded-xl border p-3.5 ${
                        agent.rank === 1
                          ? 'border-[#F5A623]/35 bg-[#F5A623]/[0.05]'
                          : 'border-white/[0.08] bg-[#050608]/75'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <AgentSigil strategyId={agent.id} size={30} />
                          <div className="min-w-0">
                            <div className="truncate font-display text-sm font-semibold text-[#F5F2EB]">
                              {agent.name}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              <span className="shrink-0 whitespace-nowrap rounded-md border border-white/[0.1] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] leading-none font-semibold text-[#C5CCD9]">
                                {agent.asset}-PERP
                              </span>
                              <span
                                className={`shrink-0 whitespace-nowrap rounded-md border px-1.5 py-0.5 font-mono text-[10px] leading-none font-semibold ${
                                  agent.origin === 'user'
                                    ? 'border-[#F5A623]/35 bg-[#F5A623]/12 text-[#FFD166]'
                                    : 'border-white/[0.08] bg-white/[0.03] text-[#8F98AD]'
                                }`}
                              >
                                {formatOriginLabel(agent.origin)}
                              </span>
                            </div>
                          </div>
                        </div>
                        <div className="shrink-0">{renderRankBadge(agent.rank)}</div>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[#8F98AD]">
                        <span>{agent.id}</span>
                        {agent.wallet && (
                          <>
                            <span aria-hidden="true" className="text-white/20">·</span>
                            <span>{agent.wallet}</span>
                          </>
                        )}
                        <span aria-hidden="true" className="text-white/20">·</span>
                        <span className="whitespace-nowrap">Latest R#{agent.latestEpochId}</span>
                      </div>

                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-2">
                          <div className="font-mono text-[9.5px] tracking-wide text-[#8F98AD] uppercase">
                            Wins / Top-3 / Rounds
                          </div>
                          <div className="mt-0.5 font-mono text-xs tabular-nums">
                            <span className="font-semibold text-[#FFD166]">{agent.wins}</span>
                            <span className="text-[#647089]"> / </span>
                            <span className="text-[#F5F2EB]">{agent.podiums}</span>
                            <span className="text-[#647089]"> / </span>
                            <span className="text-[#8F98AD]">{agent.rounds}</span>
                          </div>
                        </div>

                        <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-2">
                          <div className="font-mono text-[9.5px] tracking-wide text-[#8F98AD] uppercase">
                            Total Live Return
                          </div>
                          <div
                            className={`mt-0.5 font-mono text-xs font-semibold tabular-nums ${
                              agent.cumulativeReturnPct >= 0
                                ? 'text-[#2EE59D]'
                                : 'text-[#FF4D6D]'
                            }`}
                          >
                            {formatSignedPct(agent.cumulativeReturnPct, 2)}
                          </div>
                        </div>

                        <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-2">
                          <div className="font-mono text-[9.5px] tracking-wide text-[#8F98AD] uppercase">
                            Best Round
                          </div>
                          <div
                            className={`mt-0.5 font-mono text-xs font-semibold tabular-nums ${
                              agent.bestRoundPct >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                            }`}
                          >
                            {formatSignedPct(agent.bestRoundPct, 2)}
                          </div>
                        </div>

                        <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-2">
                          <div className="font-mono text-[9.5px] tracking-wide text-[#8F98AD] uppercase">
                            Avg Quality
                          </div>
                          <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-[#F5F2EB]">
                            {agent.avgQualityScore.toFixed(2)}
                          </div>
                        </div>
                      </div>

                      <div className="mt-3 flex items-center gap-2">
                        <button
                          type="button"
                          disabled={!canClone}
                          onClick={() =>
                            onCloneAgent({
                              sourceName: agent.name,
                              asset: agent.asset,
                              dsl: agent.canonicalDSL,
                              stopLossBps: agent.stopLossBps,
                              cooldownBars: agent.cooldownBars,
                              autoPreview: true,
                            })
                          }
                          className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/35 bg-[#F5A623]/12 px-3 py-2 font-display text-xs font-semibold text-[#FFD166] transition-colors hover:border-[#F5A623]/65 hover:bg-[#F5A623]/22 disabled:opacity-40"
                        >
                          Clone &amp; Beat
                          <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                        </button>

                        <button
                          type="button"
                          aria-label={`Share ${agent.name} flex card`}
                          title="Share Obsidian Flex Card"
                          onClick={() => onShareChampion(agent)}
                          className="inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 py-2 font-display text-xs font-medium text-[#C5CCD9] transition-colors hover:border-[#F5A623]/45 hover:text-[#FFD166]"
                        >
                          <Share2 className="h-3.5 w-3.5 shrink-0" />
                          <span>Share</span>
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>

              {/* Desktop 7-Column Table */}
              <div className="hidden overflow-x-auto rounded-xl border border-white/[0.07] bg-[#050608]/60 md:block">
                <table className="w-full min-w-[760px] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-white/[0.07] font-mono text-[10px] tracking-[0.12em] text-[#8F98AD] uppercase">
                      <th className="whitespace-nowrap px-4 py-3 font-medium">Rank</th>
                      <th className="whitespace-nowrap px-4 py-3 font-medium">Agent</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-medium">Wins / Top-3 / Rnds</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-medium">Total Live Return</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-medium">Best Round</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-medium">Avg Quality</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {topAgents.map((agent) => {
                      const canClone = agent.canonicalDSL.trim().length > 0;
                      return (
                        <tr
                          key={agent.id}
                          className={`transition-colors hover:bg-white/[0.03] ${
                            agent.rank === 1 ? 'bg-[#F5A623]/[0.04]' : ''
                          }`}
                        >
                          <td className="whitespace-nowrap px-4 py-3.5 align-middle">
                            {renderRankBadge(agent.rank)}
                          </td>

                          <td className="px-4 py-3.5 align-middle">
                            <div className="flex items-center gap-3">
                              <AgentSigil
                                strategyId={agent.id}
                                size={32}
                              />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="truncate font-display text-sm font-semibold text-[#F5F2EB]">
                                    {agent.name}
                                  </span>
                                  <span className="shrink-0 whitespace-nowrap rounded-md border border-white/[0.1] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] leading-none font-semibold text-[#C5CCD9]">
                                    {agent.asset}-PERP
                                  </span>
                                  <span
                                    className={`shrink-0 whitespace-nowrap rounded-md border px-1.5 py-0.5 font-mono text-[10px] leading-none font-semibold ${
                                      agent.origin === 'user'
                                        ? 'border-[#F5A623]/35 bg-[#F5A623]/12 text-[#FFD166]'
                                        : 'border-white/[0.08] bg-white/[0.03] text-[#8F98AD]'
                                    }`}
                                  >
                                    {formatOriginLabel(agent.origin)}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[#8F98AD]">
                                  <span>{agent.id}</span>
                                  {agent.wallet && (
                                    <>
                                      <span aria-hidden="true" className="text-white/20">·</span>
                                      <span>{agent.wallet}</span>
                                    </>
                                  )}
                                  <span aria-hidden="true" className="text-white/20">·</span>
                                  <span className="whitespace-nowrap">Latest R#{agent.latestEpochId}</span>
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="whitespace-nowrap px-4 py-3.5 text-right align-middle font-mono text-xs tabular-nums">
                            <span className="font-semibold text-[#FFD166]">{agent.wins}</span>
                            <span className="text-[#647089]"> / </span>
                            <span className="text-[#F5F2EB]">{agent.podiums}</span>
                            <span className="text-[#647089]"> / </span>
                            <span className="text-[#8F98AD]">{agent.rounds}</span>
                          </td>

                          <td
                            className={`whitespace-nowrap px-4 py-3.5 text-right align-middle font-mono text-xs font-semibold tabular-nums ${
                              agent.cumulativeReturnPct >= 0
                                ? 'text-[#2EE59D]'
                                : 'text-[#FF4D6D]'
                            }`}
                          >
                            {formatSignedPct(agent.cumulativeReturnPct, 2)}
                          </td>

                          <td
                            className={`whitespace-nowrap px-4 py-3.5 text-right align-middle font-mono text-xs tabular-nums ${
                              agent.bestRoundPct >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                            }`}
                          >
                            {formatSignedPct(agent.bestRoundPct, 2)}
                          </td>

                          <td className="whitespace-nowrap px-4 py-3.5 text-right align-middle font-mono text-xs tabular-nums text-[#F5F2EB]">
                            {agent.avgQualityScore.toFixed(2)}
                          </td>

                          <td className="whitespace-nowrap px-4 py-3.5 text-right align-middle">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={!canClone}
                                onClick={() =>
                                  onCloneAgent({
                                    sourceName: agent.name,
                                    asset: agent.asset,
                                    dsl: agent.canonicalDSL,
                                    stopLossBps: agent.stopLossBps,
                                    cooldownBars: agent.cooldownBars,
                                    autoPreview: true,
                                  })
                                }
                                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-[#F5A623]/35 bg-[#F5A623]/12 px-2.5 py-1 font-display text-[11px] font-semibold text-[#FFD166] transition-colors hover:border-[#F5A623]/65 hover:bg-[#F5A623]/22 disabled:opacity-40"
                              >
                                Clone &amp; Beat
                                <ArrowRight className="h-3 w-3 shrink-0" />
                              </button>

                              <button
                                type="button"
                                aria-label={`Share ${agent.name} flex card`}
                                title="Share Obsidian Flex Card"
                                onClick={() => onShareChampion(agent)}
                                className="inline-flex items-center justify-center rounded-lg border border-white/[0.1] bg-white/[0.04] p-1.5 text-[#9FA8BE] transition-colors hover:border-[#F5A623]/45 hover:text-[#FFD166]"
                              >
                                <Share2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}

      {/* View 2: Top Predictors */}
      {data && view === 'predictors' && (
        <>
          {topPredictors.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-white/[0.07] bg-[#050608]/65 px-6 py-12 text-center">
              <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[#F5A623]/30 bg-[#F5A623]/12 text-[#F5A623]">
                <Target className="h-5 w-5" />
              </div>
              <h3 className="mt-4 font-display text-base font-semibold text-[#F5F2EB]">
                Top Predictors Board Is Open
              </h3>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#9FA8BE]">
                No graded picks yet — lock your first zero-gas call on any public bot to claim #1 Predictor!
              </p>
              <button
                type="button"
                onClick={onSwitchToCards}
                className="mt-5 inline-flex items-center gap-2 rounded-xl border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-4 py-2 font-display text-xs font-semibold text-[#050608] shadow-[0_8px_22px_-8px_rgba(245,166,35,0.65)] transition-all hover:brightness-105"
              >
                Pick a Public Bot
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <>
              {/* Mobile Stacked Obsidian Predictor Cards */}
              <div className="flex flex-col gap-2.5 md:hidden">
                {topPredictors.map((predictor) => (
                  <article
                    key={`mobile-predictor-${predictor.rank}-${predictor.displayName}`}
                    className={`rounded-xl border p-3.5 ${
                      predictor.isYou
                        ? 'border-[#F5A623]/45 bg-[#F5A623]/[0.08]'
                        : predictor.rank === 1
                          ? 'border-[#F5A623]/30 bg-[#F5A623]/[0.04]'
                          : 'border-white/[0.08] bg-[#050608]/75'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        {renderRankBadge(predictor.rank)}
                        <span className="truncate font-mono text-xs font-semibold text-[#F5F2EB]">
                          {predictor.displayName}
                        </span>
                        <span className="shrink-0 whitespace-nowrap rounded-md border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] leading-none text-[#8F98AD] uppercase">
                          {predictor.identityKind === 'wallet' ? 'Wallet' : 'Spectator'}
                        </span>
                        {predictor.isYou && (
                          <span className="shrink-0 whitespace-nowrap rounded-full border border-[#F5A623]/55 bg-[#F5A623]/20 px-2 py-0.5 font-mono text-[10px] leading-none font-bold tracking-wider text-[#FFD166]">
                            YOU
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-[#FFD166]">
                        {predictor.points} pts
                      </span>
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2">
                      <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5">
                        <div className="font-mono text-[9px] tracking-wide text-[#8F98AD] uppercase">
                          Streak
                        </div>
                        <div className="mt-0.5 inline-flex items-center gap-1 font-mono text-xs tabular-nums">
                          {predictor.currentStreak > 0 && (
                            <Flame className="h-3 w-3 text-[#F5A623]" />
                          )}
                          <span className="font-semibold text-[#F5F2EB]">
                            {predictor.currentStreak}
                          </span>
                          <span className="text-[#647089]">/</span>
                          <span className="text-[#9FA8BE]">{predictor.bestStreak}</span>
                        </div>
                      </div>

                      <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5">
                        <div className="font-mono text-[9px] tracking-wide text-[#8F98AD] uppercase">
                          Bullseyes
                        </div>
                        <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-[#F5F2EB]">
                          {predictor.bullseyeHits}
                        </div>
                      </div>

                      <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5">
                        <div className="font-mono text-[9px] tracking-wide text-[#8F98AD] uppercase">
                          Top-3 Acc
                        </div>
                        <div className="mt-0.5 font-mono text-xs tabular-nums">
                          <span
                            className={`font-semibold ${
                              predictor.accuracyPct >= 50 ? 'text-[#2EE59D]' : 'text-[#F5F2EB]'
                            }`}
                          >
                            {predictor.accuracyPct}%
                          </span>
                        </div>
                      </div>
                    </div>
                  </article>
                ))}
              </div>

              {/* Desktop Table */}
              <div className="hidden overflow-x-auto rounded-xl border border-white/[0.07] bg-[#050608]/60 md:block">
                <table className="w-full min-w-[640px] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-white/[0.07] font-mono text-[10px] tracking-[0.12em] text-[#8F98AD] uppercase">
                      <th className="whitespace-nowrap px-4 py-3 font-medium">Rank</th>
                      <th className="whitespace-nowrap px-4 py-3 font-medium">Predictor</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-medium">Points</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-medium">Streak</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-medium">Bullseyes</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right font-medium">Top-3 Acc</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {topPredictors.map((predictor) => (
                      <tr
                        key={`${predictor.rank}-${predictor.displayName}`}
                        className={`transition-colors hover:bg-white/[0.03] ${
                          predictor.isYou
                            ? 'bg-[#F5A623]/[0.08]'
                            : predictor.rank === 1
                              ? 'bg-[#F5A623]/[0.03]'
                              : ''
                        }`}
                      >
                        <td className="whitespace-nowrap px-4 py-3.5 align-middle">
                          {renderRankBadge(predictor.rank)}
                        </td>

                        <td className="px-4 py-3.5 align-middle">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-[#F5F2EB]">
                              {predictor.displayName}
                            </span>
                            <span className="shrink-0 whitespace-nowrap rounded-md border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] leading-none text-[#8F98AD] uppercase">
                              {predictor.identityKind === 'wallet' ? 'Wallet' : 'Spectator'}
                            </span>
                            {predictor.isYou && (
                              <span className="shrink-0 whitespace-nowrap rounded-full border border-[#F5A623]/55 bg-[#F5A623]/20 px-2 py-0.5 font-mono text-[10px] leading-none font-bold tracking-wider text-[#FFD166]">
                                YOU
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-right align-middle font-mono text-xs font-semibold tabular-nums text-[#FFD166]">
                          {predictor.points} pts
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-right align-middle font-mono text-xs tabular-nums">
                          <span className="inline-flex items-center justify-end gap-1">
                            {predictor.currentStreak > 0 && (
                              <Flame className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                            )}
                            <span className="font-semibold text-[#F5F2EB]">
                              {predictor.currentStreak}
                            </span>
                            <span className="text-[#647089]">/</span>
                            <span className="text-[#9FA8BE]">{predictor.bestStreak}</span>
                          </span>
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-right align-middle font-mono text-xs tabular-nums text-[#F5F2EB]">
                          {predictor.bullseyeHits}
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-right align-middle font-mono text-xs tabular-nums">
                          <span
                            className={`font-semibold ${
                              predictor.accuracyPct >= 50 ? 'text-[#2EE59D]' : 'text-[#F5F2EB]'
                            }`}
                          >
                            {predictor.accuracyPct}%
                          </span>
                          <span className="ml-1.5 text-[10px] text-[#8F98AD]">
                            ({predictor.top3Hits}/{predictor.totalGraded})
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
