'use client';

import { useMemo } from 'react';
import {
  CheckCircle2,
  Clock,
  Flame,
  Lock,
  Share2,
  Target,
  Trophy,
  Users,
} from 'lucide-react';
import type { PickemApiResponse } from '@/lib/api-types';
import type { PickemRecord } from '@/lib/repo/types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';

export interface PickemStripProps {
  pickem: PickemApiResponse | undefined;
  strategies: readonly PublicScoredStrategy[];
  liveRankedIds: readonly string[];
  nowMs: number;
  mounted: boolean;
  isLoading: boolean;
  onInspectStrategy: (strategyId: string) => void;
  onSharePick: (pick: PickemRecord) => void;
  onOpenForge: () => void;
}

function formatShortCountdown(remainingMs: number): string {
  const safeSec = Math.max(0, Math.floor(remainingMs / 1000));
  const mins = Math.floor(safeSec / 60);
  const secs = safeSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function PickemStrip({
  pickem,
  strategies,
  liveRankedIds,
  nowMs,
  mounted,
  isLoading,
  onInspectStrategy,
  onSharePick,
  onOpenForge,
}: PickemStripProps) {
  const publicLiveRankMap = useMemo(() => {
    const publicIds = new Set(
      strategies
        .filter((s) => s.genome.origin !== 'user')
        .map((s) => s.genome.id),
    );
    const map = new Map<string, number>();
    let rank = 1;
    for (const id of liveRankedIds) {
      if (!publicIds.has(id)) continue;
      map.set(id, rank);
      rank += 1;
    }
    return map;
  }, [liveRankedIds, strategies]);

  if (isLoading && !pickem) {
    return (
      <div className="radema-shimmer h-[70px] w-full rounded-2xl border border-white/[0.06]" />
    );
  }

  if (!pickem || !pickem.ready || !pickem.window) {
    return null;
  }

  const { window, activeRoundPick, targetRoundPick, targetCrowd, stats, lastGraded } =
    pickem;

  const lockRemainingMs = window.locksAtMs - nowMs;
  const isLockedAwaitingRollover = !window.isOpen || (mounted && lockRemainingMs <= 0);
  const countdownText = mounted ? formatShortCountdown(lockRemainingMs) : '--:--';
  const lockLabel = isLockedAwaitingRollover
    ? 'Locked'
    : `Locks in ${countdownText}`;

  const crowdLabel =
    targetCrowd.totalPicks > 0
      ? `${targetCrowd.totalPicks} ${targetCrowd.totalPicks === 1 ? 'pick' : 'picks'}`
      : 'Be first to pick';

  const activeLiveRank = activeRoundPick
    ? (publicLiveRankMap.get(activeRoundPick.strategyId) ?? activeRoundPick.liveRank)
    : null;

  const showSeparateTargetPick =
    targetRoundPick !== null &&
    (!activeRoundPick || targetRoundPick.epochId !== activeRoundPick.epochId);

  const shareablePick = targetRoundPick ?? activeRoundPick;

  return (
    <section
      aria-label="Zero-Gas Arena Pick'em"
      className="radema-card flex flex-wrap items-center justify-between gap-3.5 rounded-2xl px-4 py-3.5 sm:px-5"
    >
      {/* Left: Round Pill + Lock Countdown + Real Crowd Count */}
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[#F5A623]/40 bg-[#F5A623]/14 px-2.5 py-1 font-mono text-[10px] leading-none font-semibold tracking-wider text-[#FFD166]">
          <Target className="h-3 w-3 shrink-0 text-[#F5A623]" />
          ROUND #{window.targetEpochId} PICK&apos;EM · ZERO GAS
        </span>

        <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.08] bg-[#050608]/80 px-2.5 py-1 font-mono text-[11px] leading-none tabular-nums text-[#D8DCE6]">
          <Clock className="h-3 w-3 shrink-0 text-[#F5A623]" />
          {lockLabel}
        </span>

        <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-mono text-[11px] leading-none text-[#8F98AD]">
          <Users className="h-3 w-3 shrink-0 text-[#8F98AD]" />
          {crowdLabel}
        </span>
      </div>

      {/* Middle: Active Live Pick Tracker & Queued Next-Round Pick */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5 lg:justify-center">
        {activeRoundPick && (
          <button
            type="button"
            onClick={() => onInspectStrategy(activeRoundPick.strategyId)}
            className="inline-flex max-w-full items-center gap-2 rounded-lg border border-[#F5A623]/40 bg-[#F5A623]/10 px-3 py-1 text-left transition-colors hover:border-[#F5A623]/70 hover:bg-[#F5A623]/18"
          >
            <span className="shrink-0 whitespace-nowrap font-mono text-[10px] leading-none font-semibold text-[#FFD166]">
              ACTIVE R#{activeRoundPick.epochId}
            </span>
            <span className="truncate font-display text-xs font-semibold text-[#F5F2EB]">
              {activeRoundPick.strategyName}
            </span>
            {activeLiveRank !== null && (
              <span
                className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[10px] leading-none font-bold tabular-nums ${
                  activeLiveRank === 1
                    ? 'bg-[#F5A623]/25 text-[#FFD166]'
                    : activeLiveRank <= 3
                      ? 'bg-[#10B981]/20 text-[#2EE59D]'
                      : 'bg-white/[0.08] text-[#C5CCD9]'
                }`}
              >
                Live #{activeLiveRank}
              </span>
            )}
          </button>
        )}

        {showSeparateTargetPick && targetRoundPick && (
          <button
            type="button"
            onClick={() => onInspectStrategy(targetRoundPick.strategyId)}
            className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 py-1 text-left transition-colors hover:border-[#F5A623]/45 hover:bg-[#F5A623]/10"
          >
            <Lock className="h-3 w-3 shrink-0 text-[#F5A623]" />
            <span className="shrink-0 whitespace-nowrap font-mono text-[10px] leading-none text-[#9FA8BE]">
              Locked for R#{targetRoundPick.epochId}:
            </span>
            <span className="truncate font-display text-xs font-semibold text-[#F5F2EB]">
              {targetRoundPick.strategyName}
            </span>
          </button>
        )}

        {!activeRoundPick && !targetRoundPick && (
          <p className="text-xs text-[#9FA8BE]">
            Pick any public bot below — Top-3 builds streak, #1 scores Bullseye.
          </p>
        )}
      </div>

      {/* Right: Verified Streak + Last Graded Result + 1-Click Share My Pick */}
      <div className="flex flex-wrap items-center gap-2">
        {stats.totalGraded > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[#F5A623]/35 bg-[#F5A623]/12 px-2.5 py-1 font-mono text-[10.5px] leading-none font-semibold tabular-nums text-[#FFD166]">
            <Flame className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
            {stats.currentStreak} Streak · {stats.accuracyPct}% Top-3 · {stats.points} pts
          </span>
        )}

        {lastGraded && lastGraded.status === 'BULLSEYE' && (
          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#F5A623]/45 bg-[#F5A623]/18 px-2.5 py-1 font-mono text-[10px] leading-none font-semibold text-[#FFD166]">
            <Trophy className="h-3 w-3 shrink-0 text-[#F5A623]" />
            R#{lastGraded.epochId}: BULLSEYE #1
          </span>
        )}

        {lastGraded && lastGraded.status === 'TOP3' && (
          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#10B981]/35 bg-[#10B981]/14 px-2.5 py-1 font-mono text-[10px] leading-none font-semibold text-[#2EE59D]">
            <CheckCircle2 className="h-3 w-3 shrink-0 text-[#2EE59D]" />
            R#{lastGraded.epochId}: TOP-3 HIT
          </span>
        )}

        {lastGraded && lastGraded.status === 'MISS' && (
          <button
            type="button"
            onClick={onOpenForge}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-white/[0.1] bg-white/[0.04] px-2.5 py-1 font-mono text-[10px] leading-none text-[#9FA8BE] transition-colors hover:border-[#F5A623]/40 hover:text-[#FFD166]"
          >
            R#{lastGraded.epochId}: Missed · Beat #1 in Forge
          </button>
        )}

        {shareablePick && (
          <button
            type="button"
            onClick={() => onSharePick(shareablePick)}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/45 bg-[#F5A623]/15 px-3 py-1.5 font-display text-xs leading-none font-semibold text-[#FFD166] transition-colors hover:border-[#F5A623]/75 hover:bg-[#F5A623]/24"
          >
            <Share2 className="h-3.5 w-3.5 shrink-0" />
            Share My Pick
          </button>
        )}
      </div>
    </section>
  );
}
