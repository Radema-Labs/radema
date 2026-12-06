'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ChevronLeft, ChevronRight, Crown, Radio } from 'lucide-react';
import type { ArenaUnitMode } from '@/lib/api-types';
import type { BattleEvent, BattleEventType } from '@/lib/repo/types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';
import type { LiveAgentMetrics } from '@/lib/hooks/useLiveArenaMetrics';
import { formatRelativeTime, formatSignedPct, formatSignedUsd } from '@/lib/format';
import { RADEMA_EASE } from '@/lib/motion';
import { AgentSigil } from './AgentSigil';

export interface BroadcastTickerProps {
  battleEvents: readonly BattleEvent[];
  strategies: readonly PublicScoredStrategy[];
  metricsById: Record<string, LiveAgentMetrics>;
  liveRankedIds: readonly string[];
  unitMode: ArenaUnitMode;
  onHighlightGenome: (genomeId: string | null) => void;
  onInspectStrategy: (strategyId: string) => void;
  nowMs: number;
  mounted: boolean;
  isLoading: boolean;
}

interface OvertakeAlert {
  strategyId: string;
  name: string;
  pnlLabel: string;
  isPositive: boolean;
  timestampMs: number;
}

const CYCLE_INTERVAL_MS = 5_500;
const OVERTAKE_HOLD_MS = 6_000;

function getTickerBadge(type: BattleEventType): {
  label: string;
  className: string;
} {
  switch (type) {
    case 'OPEN_LONG':
      return {
        label: 'LONG',
        className: 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]',
      };
    case 'FLIP_LONG':
      return {
        label: 'FLIP LONG',
        className: 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]',
      };
    case 'OPEN_SHORT':
      return {
        label: 'SHORT',
        className: 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]',
      };
    case 'FLIP_SHORT':
      return {
        label: 'FLIP SHORT',
        className: 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]',
      };
    case 'CLOSE':
      return {
        label: 'EXIT',
        className: 'border-white/[0.14] bg-white/[0.06] text-[#F5F2EB]',
      };
    case 'MUTATION':
      return {
        label: 'EVOLVED',
        className: 'border-[#F5A623]/35 bg-[#F5A623]/12 text-[#FFD166]',
      };
    case 'USER_ENTRY':
      return {
        label: 'SEALED',
        className: 'border-[#F5A623]/35 bg-[#F5A623]/12 text-[#FFD166]',
      };
  }
}

export function BroadcastTicker({
  battleEvents,
  strategies,
  metricsById,
  liveRankedIds,
  unitMode,
  onHighlightGenome,
  onInspectStrategy,
  nowMs,
  mounted,
  isLoading,
}: BroadcastTickerProps) {
  const prefersReducedMotion = useReducedMotion();
  const [activeIndex, setActiveIndex] = useState(0);
  const [isHovered, setIsHovered] = useState(false);
  const [overtakeAlert, setOvertakeAlert] = useState<OvertakeAlert | null>(null);

  const prevLeaderIdRef = useRef<string | null>(null);
  const overtakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const strategyById = useMemo(() => {
    const map = new Map<string, PublicScoredStrategy>();
    for (const s of strategies) {
      map.set(s.genome.id, s);
    }
    return map;
  }, [strategies]);

  // Detect live #1 leader overtakes from WebSocket MtM ticks
  const currentLeaderId = liveRankedIds[0] ?? null;
  useEffect(() => {
    if (!currentLeaderId) return;

    if (prevLeaderIdRef.current === null) {
      prevLeaderIdRef.current = currentLeaderId;
      return;
    }

    if (prevLeaderIdRef.current !== currentLeaderId) {
      prevLeaderIdRef.current = currentLeaderId;
      const leaderStrat = strategyById.get(currentLeaderId);
      const leaderMetrics = metricsById[currentLeaderId];
      const name = leaderStrat?.genome.name ?? currentLeaderId;
      const retPct = leaderMetrics?.liveReturnPct ?? leaderStrat?.simulation.netReturnPct ?? 0;
      const usdPnl = leaderMetrics?.liveDollarPnl ?? (retPct / 100) * 10_000;
      const pnlLabel =
        unitMode === 'usd'
          ? formatSignedUsd(usdPnl, Math.abs(usdPnl) >= 100 ? 0 : 2)
          : formatSignedPct(retPct, 2);

      setOvertakeAlert({
        strategyId: currentLeaderId,
        name,
        pnlLabel,
        isPositive: retPct >= 0,
        timestampMs: Date.now(),
      });

      if (overtakeTimerRef.current !== null) {
        clearTimeout(overtakeTimerRef.current);
      }
      overtakeTimerRef.current = setTimeout(() => {
        overtakeTimerRef.current = null;
        setOvertakeAlert(null);
      }, OVERTAKE_HOLD_MS);
    }
  }, [currentLeaderId, metricsById, strategyById, unitMode]);

  useEffect(() => {
    return () => {
      if (overtakeTimerRef.current !== null) {
        clearTimeout(overtakeTimerRef.current);
      }
    };
  }, []);

  const eventCount = battleEvents.length;
  const safeIndex = eventCount > 0 ? activeIndex % eventCount : 0;

  // Cycle smoothly through real battleEvents every 5.5s (pauses on hover or active overtake alert)
  useEffect(() => {
    if (eventCount <= 1 || isHovered || overtakeAlert !== null) return;
    const interval = setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % eventCount);
    }, CYCLE_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [eventCount, isHovered, overtakeAlert]);

  const activeEvent = eventCount > 0 ? battleEvents[safeIndex] ?? null : null;

  const handleStep = (delta: number) => {
    if (eventCount <= 1) return;
    setActiveIndex((prev) => (prev + delta + eventCount) % eventCount);
  };

  if (isLoading) {
    return <div className="radema-shimmer h-11 w-full rounded-xl border border-white/[0.06]" />;
  }

  if (overtakeAlert) {
    return (
      <div
        role="status"
        aria-live="polite"
        onMouseEnter={() => {
          setIsHovered(true);
          onHighlightGenome(overtakeAlert.strategyId);
        }}
        onMouseLeave={() => {
          setIsHovered(false);
          onHighlightGenome(null);
        }}
        className="flex min-h-[44px] items-center justify-between gap-2 overflow-hidden rounded-xl border border-[#F5A623]/55 bg-gradient-to-r from-[#F5A623]/16 via-[#0B0D12]/95 to-[#F5A623]/10 px-3 py-2 shadow-[0_0_28px_-10px_rgba(245,166,35,0.55)] sm:gap-3 sm:px-3.5"
      >
        <button
          type="button"
          onClick={() => {
            onHighlightGenome(overtakeAlert.strategyId);
            onInspectStrategy(overtakeAlert.strategyId);
          }}
          className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-left sm:gap-2.5"
        >
          <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[#F5A623]/60 bg-[#F5A623]/20 px-2 py-1 font-mono text-[10px] leading-none font-semibold tracking-wider text-[#FFD166]">
            <Crown className="h-3 w-3 shrink-0 text-[#FFD166]" />
            LEAD CHANGE
          </span>
          <AgentSigil strategyId={overtakeAlert.strategyId} size={22} />
          <span className="truncate font-display text-xs font-semibold text-[#F5F2EB]">
            OVERTAKE · {overtakeAlert.name} takes #1{' '}
            <span
              className={`font-mono tabular-nums ${
                overtakeAlert.isPositive ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
              }`}
            >
              ({overtakeAlert.pnlLabel})
            </span>
          </span>
        </button>

        <span className="hidden shrink-0 font-mono text-[10px] tracking-wider text-[#FFD166]/90 uppercase sm:inline">
          LIVE TICK
        </span>
      </div>
    );
  }

  return (
    <div
      onMouseEnter={() => {
        setIsHovered(true);
        if (activeEvent?.strategyId) onHighlightGenome(activeEvent.strategyId);
      }}
      onMouseLeave={() => {
        setIsHovered(false);
        onHighlightGenome(null);
      }}
      className="radema-card flex min-h-[44px] items-center justify-between gap-2 overflow-hidden rounded-xl px-2.5 py-2 sm:gap-3 sm:px-3.5"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden sm:gap-2.5">
        <span
          aria-label="Play-by-play"
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-white/[0.09] bg-[#050608]/85 px-1.5 py-1 font-mono text-[9.5px] leading-none font-semibold tracking-wider text-[#FFD166] sm:gap-1.5 sm:px-2 sm:text-[10px]"
        >
          <Radio
            className={`h-3 w-3 shrink-0 text-[#F5A623] ${prefersReducedMotion ? '' : 'animate-pulse'}`}
          />
          <span className="hidden sm:inline">PLAY-BY-PLAY</span>
        </span>

        {activeEvent ? (
          <motion.button
            key={activeEvent.id}
            type="button"
            initial={prefersReducedMotion ? false : { opacity: 0.45, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: RADEMA_EASE }}
            onClick={() => {
              if (activeEvent.strategyId) {
                onHighlightGenome(activeEvent.strategyId);
                onInspectStrategy(activeEvent.strategyId);
              }
            }}
            className={`flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-left sm:gap-2 ${
              activeEvent.strategyId ? 'cursor-pointer hover:opacity-95' : 'cursor-default'
            }`}
          >
            {activeEvent.strategyId && (
              <span className="hidden shrink-0 sm:inline-flex">
                <AgentSigil strategyId={activeEvent.strategyId} size={20} />
              </span>
            )}
            <span
              className={`inline-flex shrink-0 items-center whitespace-nowrap rounded border px-1.5 py-1 font-mono text-[9px] leading-none font-semibold tracking-wide sm:text-[9.5px] ${
                getTickerBadge(activeEvent.type).className
              }`}
            >
              {getTickerBadge(activeEvent.type).label}
            </span>
            <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden">
              <span className="max-w-[140px] shrink-0 truncate font-display text-xs leading-snug font-semibold text-[#F5F2EB] sm:max-w-none">
                {activeEvent.strategyName}
              </span>
              <span aria-hidden="true" className="shrink-0 text-xs leading-snug text-white/25">
                ·
              </span>
              <span className="min-w-0 truncate font-mono text-[11px] leading-snug text-[#9FA8BE]">
                {activeEvent.detail}
              </span>
            </span>
          </motion.button>
        ) : (
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[#8F98AD]">
            Monitoring live HyperCore 1m candles and autonomous protocol agent executions.
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {activeEvent && mounted && (
          <span className="hidden font-mono text-[10px] tabular-nums text-[#8F98AD] sm:inline">
            {formatRelativeTime(activeEvent.timestampMs, nowMs)}
          </span>
        )}

        {eventCount > 1 && (
          <div className="flex items-center gap-1 border-l border-white/[0.08] pl-2">
            <span className="font-mono text-[10px] tabular-nums text-[#8F98AD]">
              {safeIndex + 1}/{eventCount}
            </span>
            <button
              type="button"
              onClick={() => handleStep(-1)}
              aria-label="Previous broadcast event"
              className="rounded border border-white/[0.08] bg-white/[0.03] p-0.5 text-[#8F98AD] transition-colors hover:border-[#F5A623]/40 hover:text-[#F5F2EB]"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleStep(1)}
              aria-label="Next broadcast event"
              className="rounded border border-white/[0.08] bg-white/[0.03] p-0.5 text-[#8F98AD] transition-colors hover:border-[#F5A623]/40 hover:text-[#F5F2EB]"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
