'use client';

import { useMemo } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  Activity,
  Crown,
  Eye,
  Flag,
  Lock,
  Minus,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { AssetSymbol } from '@radema/engine';
import type { ArenaUnitMode } from '@/lib/api-types';
import type { LiveAnchor } from '@/lib/repo/types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';
import {
  BASE_NOTIONAL_USD,
  type BenchmarkLiveMetrics,
  type LiveAgentMetrics,
} from '@/lib/hooks/useLiveArenaMetrics';
import { formatSignedPct, formatSignedUsd } from '@/lib/format';
import { selectDistinctPublicLeaders } from '@/lib/arena-clarity';
import {
  AgentSigil,
  getAgentAccentColor,
  getAgentColorIndex,
  getAgentShortName,
} from './AgentSigil';
import { isSealedLiveUserAgent } from './TopPodium';

function shortGenomeTag(id: string): string {
  const seg = id.split('-').filter(Boolean).pop() ?? id;
  const clean = seg.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return (clean.slice(-4) || id.slice(-4).toUpperCase()).trim();
}

export interface RaceTrackRunner {
  id: string;
  name: string;
  shortName: string;
  asset: AssetSymbol;
  rank: number;
  accentColor: string;
  crestIndex: number;
  pct: number;
  dollarPnl: number;
  dollarValue: number;
  gapFromLeaderUsd: number;
  gapFromLeaderPct: number;
  livePosition: -1 | 0 | 1;
  trackPct: number;
  isProfitable: boolean;
  isLosing: boolean;
  strategy: PublicScoredStrategy;
}

export interface RaceTrackModel {
  runners: RaceTrackRunner[];
  startLinePct: number;
  domainMinPct: number;
  domainMaxPct: number;
  leaderId: string | null;
}

export interface ComputeRaceTrackParams {
  strategies: readonly PublicScoredStrategy[];
  metricsById: Record<string, LiveAgentMetrics>;
  liveRankedIds: readonly string[];
  liveAnchors?: Record<string, LiveAnchor>;
  focusAsset?: AssetSymbol | null;
  replayBarIdx?: number | null;
  maxRunners?: number;
}

const TRACK_MIN_PCT = 10;
const TRACK_MAX_PCT = 92;
const FLAT_EPSILON_PCT = 0.0005;

function toDirection(value: number | undefined): -1 | 0 | 1 {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  if (value > 0.05) return 1;
  if (value < -0.05) return -1;
  return 0;
}

/**
 * Pure deterministic solver for the Kinetic Live Race Track.
 * Strictly excludes sealed mid-epoch `origin === 'user'` strategies, anchors $10K break-even
 * at `startLinePct`, and maps profitable bots to the right and losing bots to the left.
 */
export function computeRaceTrackRunners({
  strategies,
  metricsById,
  liveRankedIds,
  liveAnchors,
  focusAsset = null,
  replayBarIdx = null,
  maxRunners = 5,
}: ComputeRaceTrackParams): RaceTrackModel {
  const rankLookup = new Map<string, number>();
  liveRankedIds.forEach((id, idx) => {
    rankLookup.set(id, idx);
  });

  const eligible = strategies.filter((s) => {
    if (s.genome.origin === 'user') return false;
    if (focusAsset && s.genome.asset !== focusAsset) return false;
    return true;
  });

  if (eligible.length === 0) {
    return {
      runners: [],
      startLinePct: 38,
      domainMinPct: -0.25,
      domainMaxPct: 0.4,
      leaderId: null,
    };
  }

  const isReplay = replayBarIdx !== null && Number.isFinite(replayBarIdx);

  const rawEntries = eligible.map((strategy) => {
    const id = strategy.genome.id;
    const curve = strategy.simulation.equityCurve;
    const positions = strategy.simulation.positions;
    const live = metricsById[id];
    const anchor = liveAnchors?.[id];

    let pct: number;
    let livePosition: -1 | 0 | 1;

    if (isReplay && curve.length >= 1) {
      const clampedIdx = Math.max(0, Math.min(curve.length - 1, Math.floor(replayBarIdx)));
      const equityAtBar = curve[clampedIdx] ?? 1;
      pct = Number.isFinite(equityAtBar) ? (equityAtBar - 1) * 100 : 0;

      if (positions && clampedIdx < positions.length) {
        livePosition = toDirection(positions[clampedIdx]);
      } else if (clampedIdx > 0) {
        const prevEquity = curve[clampedIdx - 1] ?? equityAtBar;
        const delta = equityAtBar - prevEquity;
        livePosition = delta > 1e-6 ? 1 : delta < -1e-6 ? -1 : 0;
      } else {
        livePosition = 0;
      }
    } else {
      const rawPct =
        live && Number.isFinite(live.liveReturnPct)
          ? live.liveReturnPct
          : Number.isFinite(strategy.simulation.netReturnPct)
            ? strategy.simulation.netReturnPct
            : 0;
      pct = rawPct;

      if (live && live.hasLiveAnchor) {
        livePosition = live.livePosition;
      } else if (anchor) {
        livePosition = anchor.livePosition;
      } else if (positions && positions.length > 0) {
        livePosition = toDirection(positions[positions.length - 1]);
      } else {
        livePosition = 0;
      }
    }

    const dollarPnl = (pct / 100) * BASE_NOTIONAL_USD;
    const dollarValue = BASE_NOTIONAL_USD + dollarPnl;

    return {
      strategy,
      id,
      pct,
      dollarPnl,
      dollarValue,
      livePosition,
      liveRankOrder: rankLookup.get(id) ?? Number.MAX_SAFE_INTEGER,
    };
  });

  rawEntries.sort((a, b) => {
    if (isReplay) {
      if (Math.abs(b.pct - a.pct) > 1e-9) return b.pct - a.pct;
      if (a.liveRankOrder !== b.liveRankOrder) return a.liveRankOrder - b.liveRankOrder;
      return a.id.localeCompare(b.id);
    }
    if (a.liveRankOrder !== b.liveRankOrder) return a.liveRankOrder - b.liveRankOrder;
    if (Math.abs(b.pct - a.pct) > 1e-9) return b.pct - a.pct;
    return a.id.localeCompare(b.id);
  });

  const cap = Math.max(1, Math.floor(maxRunners));
  let selected: typeof rawEntries;
  if (!isReplay) {
    // Use shared single-source-of-truth public leader selector so #1/#2/#3 match Podium,
    // Duel Bar, LIVE CALL, and Equity Race 100%.
    const entryById = new Map(rawEntries.map((e) => [e.id, e]));
    const unified = selectDistinctPublicLeaders({
      strategies,
      liveRankedIds,
      metricsById,
      liveAnchors,
      focusAsset,
      limit: cap,
    });
    selected = unified
      .map((s) => entryById.get(s.genome.id))
      .filter((e): e is (typeof rawEntries)[number] => e !== undefined);
  } else {
    const seenBehaviorKeys = new Set<string>();
    const distinctEntries: typeof rawEntries = [];
    const duplicateEntries: typeof rawEntries = [];
    for (const entry of rawEntries) {
      const behaviorKey = `${entry.strategy.genome.asset}:${Math.round(entry.pct * 100)}:${entry.livePosition}`;
      if (!seenBehaviorKeys.has(behaviorKey)) {
        seenBehaviorKeys.add(behaviorKey);
        distinctEntries.push(entry);
      } else {
        duplicateEntries.push(entry);
      }
    }
    selected = [...distinctEntries, ...duplicateEntries].slice(0, cap);
  }

  const minRunnerPct = Math.min(0, ...selected.map((r) => r.pct));
  const maxRunnerPct = Math.max(0, ...selected.map((r) => r.pct));

  // Keep $10K break-even visually grounded while giving leaders an open runway toward Finish
  const negSpan = Math.max(0.22, Math.abs(minRunnerPct) * 1.28);
  const posSpan = Math.max(0.35, Math.abs(maxRunnerPct) * 1.2);
  const domainMinPct = -negSpan;
  const domainMaxPct = posSpan;
  const domainSpan = Math.max(0.1, domainMaxPct - domainMinPct);

  const project = (val: number): number => {
    const ratio = (val - domainMinPct) / domainSpan;
    const raw = TRACK_MIN_PCT + ratio * (TRACK_MAX_PCT - TRACK_MIN_PCT);
    return Math.max(TRACK_MIN_PCT, Math.min(TRACK_MAX_PCT, raw));
  };

  const startLinePct = project(0);
  const leaderDollarPnl = selected[0]?.dollarPnl ?? 0;
  const leaderPct = selected[0]?.pct ?? 0;

  const runners: RaceTrackRunner[] = selected.map((entry, idx) => {
    const isProfitable = entry.pct > FLAT_EPSILON_PCT;
    const isLosing = entry.pct < -FLAT_EPSILON_PCT;
    return {
      id: entry.id,
      name: entry.strategy.genome.name,
      shortName: getAgentShortName(entry.strategy.genome.name, 14),
      asset: entry.strategy.genome.asset,
      rank: idx + 1,
      accentColor: getAgentAccentColor(entry.id, idx),
      crestIndex: getAgentColorIndex(entry.id, idx),
      pct: entry.pct,
      dollarPnl: entry.dollarPnl,
      dollarValue: entry.dollarValue,
      gapFromLeaderUsd: idx === 0 ? 0 : entry.dollarPnl - leaderDollarPnl,
      gapFromLeaderPct: idx === 0 ? 0 : entry.pct - leaderPct,
      livePosition: entry.livePosition,
      trackPct: project(entry.pct),
      isProfitable,
      isLosing,
      strategy: entry.strategy,
    };
  });

  return {
    runners,
    startLinePct,
    domainMinPct,
    domainMaxPct,
    leaderId: runners[0]?.id ?? null,
  };
}

function formatCountdownMmSs(remainingMs: number): string {
  const safeSec = Math.max(0, Math.floor(remainingMs / 1000));
  const mins = Math.floor(safeSec / 60);
  const secs = safeSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface ArenaRaceTrackProps {
  strategies: readonly PublicScoredStrategy[];
  metricsById: Record<string, LiveAgentMetrics>;
  liveRankedIds: readonly string[];
  liveAnchors?: Record<string, LiveAnchor>;
  benchmarkLive: BenchmarkLiveMetrics | null;
  unitMode: ArenaUnitMode;
  focusAsset?: AssetSymbol | null;
  highlightedGenomeId?: string | null;
  selectedGenomeId?: string | null;
  myUserAgentId?: string | null;
  canVerifyOwner?: boolean;
  isVerifyingOwner?: boolean;
  onVerifyOwner?: () => void;
  onHighlightGenome?: (genomeId: string | null) => void;
  onInspectStrategy: (strategyId: string) => void;
  replayBarIdx?: number | null;
  maxReplayBars?: number;
  epochEndMs?: number | null;
  nowMs?: number;
  isLoading: boolean;
}

export function ArenaRaceTrack({
  strategies,
  metricsById,
  liveRankedIds,
  liveAnchors,
  benchmarkLive,
  unitMode,
  focusAsset = null,
  highlightedGenomeId = null,
  selectedGenomeId = null,
  myUserAgentId = null,
  canVerifyOwner = false,
  isVerifyingOwner = false,
  onVerifyOwner,
  onHighlightGenome,
  onInspectStrategy,
  replayBarIdx = null,
  maxReplayBars = 30,
  epochEndMs,
  nowMs,
  isLoading,
}: ArenaRaceTrackProps) {
  const prefersReducedMotion = useReducedMotion();

  const trackModel = useMemo(
    () =>
      computeRaceTrackRunners({
        strategies,
        metricsById,
        liveRankedIds,
        liveAnchors,
        focusAsset,
        replayBarIdx,
        maxRunners: 5,
      }),
    [focusAsset, liveAnchors, liveRankedIds, metricsById, replayBarIdx, strategies],
  );

  const isReplayActive = replayBarIdx !== null;
  const remainingMs =
    typeof epochEndMs === 'number' && typeof nowMs === 'number'
      ? Math.max(0, epochEndMs - nowMs)
      : null;

  const hasHighlight = Boolean(highlightedGenomeId);

  const springTransition = prefersReducedMotion
    ? { duration: 0 }
    : { type: 'spring' as const, stiffness: 135, damping: 24, mass: 0.9 };

  const { runners, startLinePct, domainMinPct, domainMaxPct } = trackModel;

  const myUserStrategy = useMemo(
    () => (myUserAgentId ? (strategies.find((s) => s.genome.id === myUserAgentId) ?? null) : null),
    [myUserAgentId, strategies],
  );
  const isMyAgentSealed = myUserStrategy ? isSealedLiveUserAgent(myUserStrategy) : false;

  const myPrivateRunner = useMemo(() => {
    if (!myUserStrategy || isMyAgentSealed) return null;
    const id = myUserStrategy.genome.id;
    const curve = myUserStrategy.simulation.equityCurve;
    const positions = myUserStrategy.simulation.positions;
    const live = metricsById[id];
    const anchor = liveAnchors?.[id];

    let pct: number;
    let livePosition: -1 | 0 | 1;
    if (isReplayActive && replayBarIdx !== null && curve.length >= 1) {
      const clampedIdx = Math.max(0, Math.min(curve.length - 1, Math.floor(replayBarIdx)));
      const equityAtBar = curve[clampedIdx] ?? 1;
      pct = Number.isFinite(equityAtBar) ? (equityAtBar - 1) * 100 : 0;
      livePosition =
        positions && clampedIdx < positions.length
          ? toDirection(positions[clampedIdx])
          : 0;
    } else {
      pct =
        live && Number.isFinite(live.liveReturnPct)
          ? live.liveReturnPct
          : Number.isFinite(myUserStrategy.simulation.netReturnPct)
            ? myUserStrategy.simulation.netReturnPct
            : 0;
      livePosition =
        live && live.hasLiveAnchor
          ? live.livePosition
          : anchor
            ? anchor.livePosition
            : positions && positions.length > 0
              ? toDirection(positions[positions.length - 1])
              : 0;
    }

    const domainSpan = Math.max(0.1, domainMaxPct - domainMinPct);
    const trackPct = Math.max(
      TRACK_MIN_PCT,
      Math.min(
        TRACK_MAX_PCT,
        TRACK_MIN_PCT + ((pct - domainMinPct) / domainSpan) * (TRACK_MAX_PCT - TRACK_MIN_PCT),
      ),
    );
    const dollarPnl = (pct / 100) * BASE_NOTIONAL_USD;
    const leaderDollarPnl = runners[0]?.dollarPnl ?? 0;
    const leaderPct = runners[0]?.pct ?? 0;

    return {
      id,
      name: myUserStrategy.genome.name,
      asset: myUserStrategy.genome.asset,
      pct,
      dollarPnl,
      gapFromLeaderUsd: dollarPnl - leaderDollarPnl,
      gapFromLeaderPct: pct - leaderPct,
      livePosition,
      trackPct,
      isProfitable: pct > FLAT_EPSILON_PCT,
      isLosing: pct < -FLAT_EPSILON_PCT,
    };
  }, [
    domainMaxPct,
    domainMinPct,
    isMyAgentSealed,
    isReplayActive,
    liveAnchors,
    metricsById,
    myUserStrategy,
    replayBarIdx,
    runners,
  ]);

  if (isLoading) {
    return (
      <div className="mt-4 space-y-2.5">
        {[0, 1, 2, 3, 4].map((idx) => (
          <div
            key={idx}
            className="radema-shimmer h-[58px] w-full rounded-xl border border-white/[0.05]"
          />
        ))}
      </div>
    );
  }

  if (runners.length === 0) {
    return (
      <div className="mt-4 flex h-[304px] flex-col items-center justify-center rounded-xl border border-white/[0.06] bg-[#050608]/60 text-center">
        <Activity className="h-5 w-5 text-[#F5A623]/70" />
        <p className="mt-2 font-display text-sm text-[#F5F2EB]">
          {focusAsset ? `No Public ${focusAsset} Bots In Current Round` : 'Awaiting Live Race Telemetry'}
        </p>
        <p className="mt-1 max-w-sm text-xs text-[#8F98AD]">
          {focusAsset
            ? 'Clear the asset focus pill above to watch all top bots racing live across HYPE, BTC, ETH, SOL, NVDA, TSLA, SP500, and OIL.'
            : 'Live race lanes populate automatically as soon as the current 30-minute Hyperliquid window syncs.'}
        </p>
      </div>
    );
  }

  const duplicateRunnerNames = new Set<string>();
  const runnerNameCounts = new Map<string, number>();
  for (const r of runners) {
    runnerNameCounts.set(r.name, (runnerNameCounts.get(r.name) ?? 0) + 1);
  }
  for (const [name, count] of runnerNameCounts) {
    if (count > 1) duplicateRunnerNames.add(name);
  }

  return (
    <div className="mt-4 select-none">
      {/* Subtle F1-Telemetry Track Calibration Strip */}
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.05] bg-[#06070B]/80 px-3 py-1.5">
        <div className="flex items-center gap-3 font-mono text-[10px] leading-none text-[#8F98AD]">
          <span className="inline-flex items-center gap-1.5 text-[#C5CCD9]">
            <span className="h-2 w-0.5 rounded-full bg-white/40" />
            START $10,000
          </span>
          <span className="hidden text-white/20 sm:inline">|</span>
          <span className="hidden items-center gap-1 text-[#2EE59D]/90 sm:inline-flex">
            Right = Profit
          </span>
          <span className="hidden items-center gap-1 text-[#FF4D6D]/90 md:inline-flex">
            Left = Loss
          </span>
        </div>

        <div className="flex items-center gap-2 font-mono text-[10px] leading-none">
          {benchmarkLive && !isReplayActive && (
            <span className="hidden items-center gap-1 rounded-full border border-white/[0.07] bg-white/[0.02] px-2 py-0.5 text-[#9FA8BE] sm:inline-flex">
              HYPE Hold
              <span
                className={
                  benchmarkLive.returnPct > 0
                    ? 'text-[#2EE59D]'
                    : benchmarkLive.returnPct < 0
                      ? 'text-[#FF4D6D]'
                      : 'text-[#C5CCD9]'
                }
              >
                {formatSignedPct(benchmarkLive.returnPct, 2)}
              </span>
            </span>
          )}
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#F5A623]/30 bg-[#F5A623]/10 px-2.5 py-0.5 font-semibold tabular-nums text-[#FFD166]">
            <Flag className="h-2.5 w-2.5 shrink-0" />
            {isReplayActive
              ? `REPLAY M${String((replayBarIdx ?? 0) + 1).padStart(2, '0')} / ${maxReplayBars}`
              : remainingMs !== null
                ? `${formatCountdownMmSs(remainingMs)} TO FINISH`
                : '30M FINISH LINE'}
          </span>
        </div>
      </div>

      {/* 5 Sleek Kinetic Racing Lanes */}
      <div className="space-y-2">
        {runners.map((runner) => {
          const isLeader = runner.rank === 1;
          const isHighlighted = highlightedGenomeId === runner.id;
          const isSelected = selectedGenomeId === runner.id;
          const isDimmed = hasHighlight && !isHighlighted;

          const ribbonLeft = Math.min(startLinePct, runner.trackPct);
          const ribbonWidth = Math.abs(runner.trackPct - startLinePct);
          const showShimmer = ribbonWidth >= 2.2;

          const formattedPnl =
            unitMode === 'usd'
              ? formatSignedUsd(runner.dollarPnl, Math.abs(runner.dollarPnl) >= 100 ? 0 : 2)
              : formatSignedPct(runner.pct, 2);

          const pnlTextClass = runner.isProfitable
            ? isLeader
              ? 'text-[#FFD166]'
              : 'text-[#2EE59D]'
            : runner.isLosing
              ? 'text-[#FF4D6D]'
              : 'text-[#9FA8BE]';

          const ribbonGradientClass = runner.isProfitable
            ? isLeader
              ? 'bg-gradient-to-r from-[#2EE59D]/18 via-[#2EE59D]/55 to-[#F5A623]'
              : 'bg-gradient-to-r from-[#2EE59D]/12 via-[#2EE59D]/42 to-[#2EE59D]'
            : runner.isLosing
              ? 'bg-gradient-to-l from-[#FF4D6D]/14 via-[#FF4D6D]/45 to-[#FF4D6D]'
              : 'bg-white/20';

          const orbColor = runner.isProfitable
            ? isLeader
              ? '#FFD166'
              : '#2EE59D'
            : runner.isLosing
              ? '#FF4D6D'
              : '#8F98AD';

          const orbHalo = runner.isProfitable
            ? isLeader
              ? '0 0 16px 3px rgba(245, 166, 35, 0.65), 0 0 6px rgba(255, 209, 102, 0.9)'
              : '0 0 12px 2px rgba(46, 229, 157, 0.55)'
            : runner.isLosing
              ? '0 0 12px 2px rgba(255, 77, 109, 0.55)'
              : '0 0 8px 1px rgba(143, 152, 173, 0.35)';

          const directionBadge =
            runner.livePosition > 0
              ? {
                  desktop: 'Betting UP',
                  mobile: 'UP',
                  Icon: TrendingUp,
                  cls: 'border-[#2EE59D]/30 bg-[#2EE59D]/10 text-[#2EE59D]',
                }
              : runner.livePosition < 0
                ? {
                    desktop: 'Betting DOWN',
                    mobile: 'DOWN',
                    Icon: TrendingDown,
                    cls: 'border-[#FF4D6D]/30 bg-[#FF4D6D]/10 text-[#FF4D6D]',
                  }
                : {
                    desktop: 'Waiting',
                    mobile: 'WAIT',
                    Icon: Minus,
                    cls: 'border-white/[0.08] bg-white/[0.03] text-[#8F98AD]',
                  };
          const DirIcon = directionBadge.Icon;

          const displayName = duplicateRunnerNames.has(runner.name)
            ? `${runner.name} · ${shortGenomeTag(runner.id)}`
            : runner.name;

          return (
            <button
              key={runner.id}
              type="button"
              onClick={() => onInspectStrategy(runner.id)}
              onMouseEnter={() => onHighlightGenome?.(runner.id)}
              onMouseLeave={() => onHighlightGenome?.(null)}
              onFocus={() => onHighlightGenome?.(runner.id)}
              onBlur={() => onHighlightGenome?.(null)}
              aria-label={`Inspect ${displayName}, rank #${runner.rank}, ${formattedPnl}, ${directionBadge.desktop}`}
              className={`group relative w-full rounded-xl border text-left transition-all duration-200 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#F5A623]/70 ${
                isLeader
                  ? 'border-[#F5A623]/30 bg-gradient-to-r from-[#17161E]/95 via-[#0E1017]/95 to-[#15131B]/95 shadow-[inset_0_1px_0_rgba(255,209,102,0.16),0_10px_28px_-18px_rgba(245,166,35,0.45)] hover:border-[#F5A623]/55'
                  : isSelected || isHighlighted
                    ? 'border-[#F5A623]/40 bg-[#12151F]/95 hover:border-[#F5A623]/55'
                    : 'border-white/[0.065] bg-[#0B0D13]/90 hover:border-white/[0.18] hover:bg-[#10131C]/95'
              } ${isDimmed ? 'opacity-45' : 'opacity-100'}`}
            >
              {/* Desktop Single-Row + Mobile Clean 2-Row Layout */}
              <div className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3 sm:py-2">
                {/* Identity Cluster (Row 1 Left on Mobile, Left Column on Desktop) */}
                <div className="flex items-center justify-between gap-2 sm:w-[186px] sm:shrink-0 sm:justify-start">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`inline-flex h-5 w-6 shrink-0 items-center justify-center rounded-md font-mono text-[10.5px] leading-none font-bold tabular-nums ${
                        isLeader
                          ? 'border border-[#F5A623]/45 bg-[#F5A623]/18 text-[#FFD166]'
                          : 'border border-white/[0.08] bg-white/[0.03] text-[#9FA8BE]'
                      }`}
                    >
                      {isLeader ? <Crown className="h-3 w-3 text-[#FFD166]" /> : `#${runner.rank}`}
                    </span>

                    <AgentSigil strategyId={runner.id} index={runner.crestIndex} size={24} />

                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-display text-[12.5px] font-semibold tracking-tight text-[#F5F2EB] group-hover:text-[#FFD166]">
                          {displayName}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[9.5px] leading-none text-[#8F98AD]">
                        <span className="rounded bg-white/[0.05] px-1 py-0.5 text-[#C5CCD9]">
                          {runner.asset}
                        </span>
                        {isLeader ? (
                          <span className="text-[#FFD166]/90">Leading</span>
                        ) : Math.abs(runner.gapFromLeaderPct) < 0.005 ? (
                          <span className="text-[#8F98AD]">Tied with #1</span>
                        ) : (
                          <span className="tabular-nums text-[#7C859B]">
                            {unitMode === 'usd'
                              ? formatSignedUsd(
                                  runner.gapFromLeaderUsd,
                                  Math.abs(runner.gapFromLeaderUsd) >= 100 ? 0 : 1,
                                )
                              : formatSignedPct(runner.gapFromLeaderPct, 2)}{' '}
                            vs #1
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Mobile-Only Compact PnL + Direction Readout */}
                  <div className="flex shrink-0 items-center gap-1.5 sm:hidden">
                    <span
                      className={`font-mono text-[12px] font-semibold tabular-nums whitespace-nowrap ${pnlTextClass}`}
                    >
                      {formattedPnl}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 font-mono text-[9.5px] leading-none font-semibold whitespace-nowrap ${directionBadge.cls}`}
                    >
                      <DirIcon className="h-2.5 w-2.5 shrink-0" />
                      {directionBadge.mobile}
                    </span>
                  </div>
                </div>

                {/* Center Kinetic Track Groove */}
                <div
                  className={`relative h-7 w-full min-w-0 overflow-hidden rounded-lg border sm:h-9 sm:flex-1 ${
                    isLeader
                      ? 'border-[#F5A623]/20 bg-[#06070B]/95'
                      : 'border-white/[0.055] bg-[#06070B]/90'
                  }`}
                >
                  {/* Faint Telemetry Quarter Calibration Ticks */}
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-1 left-1/4 border-l border-white/[0.03]"
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-1 left-1/2 border-l border-white/[0.03]"
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-1 left-3/4 border-l border-white/[0.03]"
                  />

                  {/* Right-Edge Molten-Amber Finish Gate */}
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-gradient-to-l from-[#F5A623]/[0.09] to-transparent"
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 right-2 border-r border-dashed border-[#F5A623]/35"
                  />

                  {/* $10K Break-Even Start Reference Line */}
                  <span
                    aria-hidden="true"
                    style={{ left: `${startLinePct}%` }}
                    className="pointer-events-none absolute inset-y-0 border-l border-dashed border-white/[0.22]"
                  />

                  {/* Animated Kinetic Energy Ribbon (Start -> Runner Head) */}
                  <motion.div
                    aria-hidden="true"
                    initial={false}
                    animate={{
                      left: `${ribbonLeft}%`,
                      width: `${Math.max(0.6, ribbonWidth)}%`,
                    }}
                    transition={springTransition}
                    className={`pointer-events-none absolute top-1/2 h-2 -translate-y-1/2 overflow-hidden rounded-full sm:h-2.5 ${ribbonGradientClass}`}
                  >
                    {showShimmer && (
                      <span
                        className={`radema-track-shimmer absolute inset-0 ${
                          runner.isLosing ? 'radema-track-shimmer-rev' : ''
                        }`}
                      />
                    )}
                  </motion.div>

                  {/* Glowing Runner Head Node */}
                  <motion.div
                    aria-hidden="true"
                    initial={false}
                    animate={{ left: `${runner.trackPct}%` }}
                    transition={springTransition}
                    className="pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
                  >
                    {isLeader && !prefersReducedMotion && (
                      <span className="absolute -inset-1.5 rounded-full bg-[#F5A623]/25 blur-[3px]" />
                    )}
                    <span
                      style={{
                        backgroundColor: orbColor,
                        boxShadow: orbHalo,
                      }}
                      className={`relative block rounded-full border border-white/75 ${
                        isLeader ? 'h-3 w-3 sm:h-3.5 sm:w-3.5' : 'h-2.5 w-2.5 sm:h-3 sm:w-3'
                      }`}
                    />
                  </motion.div>
                </div>

                {/* Desktop Right Telemetry Readout */}
                <div className="hidden shrink-0 items-center justify-end gap-2 sm:flex sm:w-[178px]">
                  <span
                    className={`font-mono text-[12.5px] font-semibold tabular-nums whitespace-nowrap ${pnlTextClass}`}
                  >
                    {formattedPnl}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] leading-none font-semibold whitespace-nowrap ${directionBadge.cls}`}
                  >
                    <DirIcon className="h-2.5 w-2.5 shrink-0" />
                    {directionBadge.desktop}
                  </span>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Private Owner Lane — Visible ONLY to the connected owner (1-click free EIP-191 sign) */}
      {myPrivateRunner && (
        <div className="mt-3 border-t border-[#F5A623]/25 pt-2.5">
          <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5 font-mono text-[9.5px] tracking-[0.12em] uppercase">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#FFD166]">
              <Eye className="h-3 w-3 text-[#F5A623]" />
              Your Private Agent · Only You See This
            </span>
            <span className="text-[#8F98AD]">Sealed from public until settlement</span>
          </div>
          {(() => {
            const ribbonLeft = Math.min(startLinePct, myPrivateRunner.trackPct);
            const ribbonWidth = Math.abs(myPrivateRunner.trackPct - startLinePct);
            const formattedPnl =
              unitMode === 'usd'
                ? formatSignedUsd(
                    myPrivateRunner.dollarPnl,
                    Math.abs(myPrivateRunner.dollarPnl) >= 100 ? 0 : 2,
                  )
                : formatSignedPct(myPrivateRunner.pct, 2);
            const pnlTextClass = myPrivateRunner.isProfitable
              ? 'text-[#2EE59D]'
              : myPrivateRunner.isLosing
                ? 'text-[#FF4D6D]'
                : 'text-[#C5CCD9]';
            const ribbonGradientClass = myPrivateRunner.isProfitable
              ? 'bg-gradient-to-r from-[#F5A623]/55 via-[#FFD166]/85 to-[#2EE59D]'
              : myPrivateRunner.isLosing
                ? 'bg-gradient-to-l from-[#F5A623]/45 via-[#FF4D6D]/75 to-[#FF4D6D]'
                : 'bg-[#F5A623]/55';
            const dirLabel =
              myPrivateRunner.livePosition > 0
                ? 'Betting UP'
                : myPrivateRunner.livePosition < 0
                  ? 'Betting DOWN'
                  : 'Waiting';
            const dirCls =
              myPrivateRunner.livePosition > 0
                ? 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]'
                : myPrivateRunner.livePosition < 0
                  ? 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]'
                  : 'border-white/[0.1] bg-white/[0.04] text-[#9FA8BE]';
            const DirIcon =
              myPrivateRunner.livePosition > 0
                ? TrendingUp
                : myPrivateRunner.livePosition < 0
                  ? TrendingDown
                  : Minus;
            return (
              <button
                type="button"
                onClick={() => onInspectStrategy(myPrivateRunner.id)}
                onMouseEnter={() => onHighlightGenome?.(myPrivateRunner.id)}
                onMouseLeave={() => onHighlightGenome?.(null)}
                className="group relative w-full rounded-xl border border-[#F5A623]/45 bg-gradient-to-r from-[#1B160C]/95 via-[#101119]/95 to-[#17130C]/95 text-left shadow-[inset_0_1px_0_rgba(255,209,102,0.22),0_10px_28px_-18px_rgba(245,166,35,0.5)] transition-all hover:border-[#F5A623]/75 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#F5A623]"
              >
                <div className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3 sm:py-2">
                  <div className="flex items-center justify-between gap-2 sm:w-[186px] sm:shrink-0 sm:justify-start">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="inline-flex h-5 shrink-0 items-center justify-center rounded-md border border-[#F5A623]/55 bg-[#F5A623]/22 px-1.5 font-mono text-[9.5px] leading-none font-bold text-[#FFD166]">
                        YOU
                      </span>
                      <AgentSigil strategyId={myPrivateRunner.id} size={24} colorOverride="#F5A623" />
                      <div className="min-w-0">
                        <div className="truncate font-display text-[12.5px] font-semibold text-[#F5F2EB] group-hover:text-[#FFD166]">
                          {myPrivateRunner.name}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[9.5px] leading-none text-[#8F98AD]">
                          <span className="rounded bg-[#F5A623]/15 px-1 py-0.5 text-[#FFD166]">
                            {myPrivateRunner.asset}
                          </span>
                          <span className="tabular-nums text-[#C5CCD9]">
                            {unitMode === 'usd'
                              ? formatSignedUsd(
                                  myPrivateRunner.gapFromLeaderUsd,
                                  Math.abs(myPrivateRunner.gapFromLeaderUsd) >= 100 ? 0 : 1,
                                )
                              : formatSignedPct(myPrivateRunner.gapFromLeaderPct, 2)}{' '}
                            vs #1
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 sm:hidden">
                      <span className={`font-mono text-[12px] font-semibold tabular-nums ${pnlTextClass}`}>
                        {formattedPnl}
                      </span>
                      <span className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 font-mono text-[9.5px] leading-none font-semibold ${dirCls}`}>
                        <DirIcon className="h-2.5 w-2.5 shrink-0" />
                        {myPrivateRunner.livePosition > 0 ? 'UP' : myPrivateRunner.livePosition < 0 ? 'DOWN' : 'FLAT'}
                      </span>
                    </div>
                  </div>

                  <div className="relative h-7 w-full min-w-0 overflow-hidden rounded-lg border border-[#F5A623]/25 bg-[#06070B]/95 sm:h-9 sm:flex-1">
                    <span
                      aria-hidden="true"
                      style={{ left: `${startLinePct}%` }}
                      className="pointer-events-none absolute inset-y-0 border-l border-dashed border-white/[0.22]"
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 right-2 border-r border-dashed border-[#F5A623]/35"
                    />
                    <motion.div
                      aria-hidden="true"
                      initial={false}
                      animate={{ left: `${ribbonLeft}%`, width: `${Math.max(0.8, ribbonWidth)}%` }}
                      transition={springTransition}
                      className={`pointer-events-none absolute top-1/2 h-2 -translate-y-1/2 rounded-full sm:h-2.5 ${ribbonGradientClass}`}
                    />
                    <motion.div
                      aria-hidden="true"
                      initial={false}
                      animate={{ left: `${myPrivateRunner.trackPct}%` }}
                      transition={springTransition}
                      className="pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
                    >
                      <span className="relative block h-3 w-3 rounded-full border border-white/85 bg-[#FFD166] shadow-[0_0_12px_rgba(255,209,102,0.9)] sm:h-3.5 sm:w-3.5" />
                    </motion.div>
                  </div>

                  <div className="hidden shrink-0 items-center justify-end gap-2 sm:flex sm:w-[178px]">
                    <span className={`font-mono text-[12.5px] font-semibold tabular-nums whitespace-nowrap ${pnlTextClass}`}>
                      {formattedPnl}
                    </span>
                    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] leading-none font-semibold whitespace-nowrap ${dirCls}`}>
                      <DirIcon className="h-2.5 w-2.5 shrink-0" />
                      {dirLabel}
                    </span>
                  </div>
                </div>
              </button>
            );
          })()}
        </div>
      )}

      {myUserStrategy && isMyAgentSealed && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/[0.07] px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#F5A623]/45 bg-[#F5A623]/18 px-2 py-0.5 font-mono text-[9.5px] font-semibold text-[#FFD166]">
              <Lock className="h-2.5 w-2.5" />
              YOUR AGENT
            </span>
            <span className="truncate text-xs text-[#E6E3DC]">
              <strong className="font-display text-[#F5F2EB]">{myUserStrategy.genome.name}</strong>{' '}
              <span className="font-mono text-[11px] text-[#9FA8BE]">
                ({myUserStrategy.genome.asset}) · Racing privately (sealed from public)
              </span>
            </span>
          </div>
          {canVerifyOwner && onVerifyOwner && (
            <button
              type="button"
              disabled={isVerifyingOwner}
              onClick={onVerifyOwner}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-3 py-1.5 font-display text-[11px] font-semibold text-[#050608] transition-all hover:brightness-105 disabled:opacity-60"
            >
              <Eye className="h-3.5 w-3.5" />
              {isVerifyingOwner ? 'Signing…' : 'Reveal My Live Race (Free Sign)'}
            </button>
          )}
        </div>
      )}

      {/* Calm Plain-English Footnote */}
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 px-0.5 text-[11px] text-[#7F889E]">
        <span>
          Top {runners.length} public bots racing on $10,000 paper portfolios ($0 risk) · Click any
          lane to open X-Ray AI Brain
        </span>
        <span className="font-mono text-[10px] text-[#8F98AD]">
          Private user bots stay sealed until round end
        </span>
      </div>
    </div>
  );
}
