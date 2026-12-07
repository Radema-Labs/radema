'use client';

import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Activity, ArrowRight, Crosshair, Eye, Lock, Radar, ShieldAlert } from 'lucide-react';
import type { AssetSymbol, EnsembleSignal } from '@radema/engine';
import type { ArenaUnitMode } from '@/lib/api-types';
import type { BattleEvent, BattleEventType, MarketSnapshotSummary } from '@/lib/repo/types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';
import type { AssetMidState } from '@/lib/hooks/useHyperCoreStream';
import type { LiveAgentMetrics } from '@/lib/hooks/useLiveArenaMetrics';
import { NAV_PILL_SPRING, PANEL_VARIANTS } from '@/lib/motion';
import {
  formatAssetPrice,
  formatRelativeTime,
  formatSignedPct,
  formatSignedUsd,
} from '@/lib/format';
import { AgentSigil } from './AgentSigil';
import { EnsembleDesk } from './EnsembleDesk';

type BattleRailTab = 'tape' | 'positions' | 'signals';

export interface LiveBattleRailProps {
  battleEvents: readonly BattleEvent[];
  strategies: readonly PublicScoredStrategy[];
  metricsById: Record<string, LiveAgentMetrics>;
  liveRankedIds: readonly string[];
  unitMode: ArenaUnitMode;
  signals: readonly EnsembleSignal[];
  unlocked: boolean;
  focusAsset: AssetSymbol | null;
  onToggleFocusAsset: (asset: AssetSymbol) => void;
  highlightedGenomeId: string | null;
  myUserAgentId?: string | null;
  myUserAgentSealed?: boolean;
  canVerifyOwner?: boolean;
  onHighlightGenome: (genomeId: string | null) => void;
  onInspectStrategy: (strategyId: string) => void;
  onOpenVault: () => void;
  canVerifyStaker?: boolean;
  isVerifyingStaker?: boolean;
  onVerifyStaker?: () => void;
  mids: Record<AssetSymbol, AssetMidState>;
  marketSnapshots: readonly MarketSnapshotSummary[];
  nowMs: number;
  mounted: boolean;
  isLoading: boolean;
}

function getEventAccent(type: BattleEventType): {
  barClass: string;
  badgeClass: string;
  badgeLabel: string;
} {
  switch (type) {
    case 'OPEN_LONG':
      return {
        barClass: 'bg-[#10B981]',
        badgeClass: 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]',
        badgeLabel: 'LONG',
      };
    case 'FLIP_LONG':
      return {
        barClass: 'bg-[#10B981]',
        badgeClass: 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]',
        badgeLabel: 'FLIP LONG',
      };
    case 'OPEN_SHORT':
      return {
        barClass: 'bg-[#FF4D6D]',
        badgeClass: 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]',
        badgeLabel: 'SHORT',
      };
    case 'FLIP_SHORT':
      return {
        barClass: 'bg-[#FF4D6D]',
        badgeClass: 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]',
        badgeLabel: 'FLIP SHORT',
      };
    case 'CLOSE':
      return {
        barClass: 'bg-[#FF4D6D]/75',
        badgeClass: 'border-white/[0.12] bg-white/[0.05] text-[#C5CCD9]',
        badgeLabel: 'CLOSED',
      };
    case 'MUTATION':
      return {
        barClass: 'bg-[#F5A623]',
        badgeClass: 'border-[#F5A623]/35 bg-[#F5A623]/12 text-[#FFD166]',
        badgeLabel: 'EVOLVED',
      };
    case 'USER_ENTRY':
      return {
        barClass: 'bg-[#F5A623]',
        badgeClass: 'border-[#F5A623]/35 bg-[#F5A623]/12 text-[#FFD166]',
        badgeLabel: 'SEALED ENTRY',
      };
  }
}

export function LiveBattleRail({
  battleEvents,
  strategies,
  metricsById,
  liveRankedIds,
  unitMode,
  signals,
  unlocked,
  focusAsset,
  onToggleFocusAsset,
  highlightedGenomeId,
  myUserAgentId = null,
  myUserAgentSealed = false,
  canVerifyOwner = false,
  onHighlightGenome,
  onInspectStrategy,
  onOpenVault,
  canVerifyStaker = false,
  isVerifyingStaker = false,
  onVerifyStaker,
  mids,
  marketSnapshots,
  nowMs,
  mounted,
  isLoading,
}: LiveBattleRailProps) {
  const [activeTab, setActiveTab] = useState<BattleRailTab>('tape');

  const strategyById = useMemo(
    () => new Map(strategies.map((s) => [s.genome.id, s])),
    [strategies],
  );

  const openPositions = useMemo(() => {
    const items: Array<{ strategy: PublicScoredStrategy; metrics: LiveAgentMetrics }> = [];
    const visited = new Set<string>();

    for (const id of liveRankedIds) {
      const strategy = strategyById.get(id);
      const metrics = metricsById[id];
      if (!strategy || !metrics || !metrics.hasLiveAnchor || metrics.livePosition === 0) continue;
      items.push({ strategy, metrics });
      visited.add(id);
    }

    for (const strategy of strategies) {
      if (visited.has(strategy.genome.id)) continue;
      const metrics = metricsById[strategy.genome.id];
      if (!metrics || !metrics.hasLiveAnchor || metrics.livePosition === 0) continue;
      items.push({ strategy, metrics });
    }

    // Pin the verified owner's live open position at the very top of Positions.
    if (myUserAgentId) {
      const idx = items.findIndex((entry) => entry.strategy.genome.id === myUserAgentId);
      if (idx > 0) {
        const [owned] = items.splice(idx, 1);
        items.unshift(owned!);
      }
    }

    return items;
  }, [liveRankedIds, metricsById, myUserAgentId, strategies, strategyById]);

  const tabs: ReadonlyArray<{
    id: BattleRailTab;
    label: string;
    shortLabel: string;
    count?: number;
  }> = [
    { id: 'tape', label: 'Live Tape', shortLabel: 'Tape', count: battleEvents.length },
    { id: 'positions', label: 'Positions', shortLabel: 'Open', count: openPositions.length },
    { id: 'signals', label: 'AI Signals', shortLabel: 'Signals' },
  ];

  return (
    <motion.section
      variants={PANEL_VARIANTS}
      className="radema-card flex h-full flex-col rounded-2xl p-5"
    >
      {/* 3-Tab Header with Framer Motion LayoutId Pill */}
      <div
        role="tablist"
        aria-label="Live Battle Telemetry"
        className="grid grid-cols-3 gap-1 rounded-xl border border-white/[0.07] bg-[#050608]/85 p-1"
      >
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`relative flex items-center justify-center gap-1 rounded-lg px-1.5 py-1.5 font-display text-[11px] font-medium whitespace-nowrap transition-colors focus:outline-none xl:gap-1.5 xl:px-2 xl:text-xs ${
                isActive ? 'text-[#F5F2EB]' : 'text-[#8F98AD] hover:text-[#F5F2EB]'
              }`}
            >
              {isActive && (
                <motion.span
                  layoutId="radema-battle-rail-tab"
                  transition={NAV_PILL_SPRING}
                  className="absolute inset-0 rounded-lg border border-[#F5A623]/40 bg-gradient-to-b from-[#F5A623]/20 to-[#F5A623]/[0.08] shadow-[inset_0_1px_0_rgba(255,209,102,0.22)]"
                />
              )}
              <span className="relative z-10 whitespace-nowrap sm:hidden lg:inline xl:hidden">
                {tab.shortLabel}
              </span>
              <span className="relative z-10 hidden whitespace-nowrap sm:inline lg:hidden xl:inline">
                {tab.label}
              </span>
              {tab.count !== undefined && (
                <span
                  className={`relative z-10 shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[9.5px] leading-none tabular-nums ${
                    isActive
                      ? 'bg-[#F5A623]/25 text-[#FFD166]'
                      : 'bg-white/[0.06] text-[#8F98AD]'
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Scrollable Rail Body Matched to Chart Stage Height */}
      <div className="mt-4 flex-1 overflow-y-auto pr-1 lg:max-h-[510px]">
        {activeTab === 'tape' && (
          <>
            {myUserAgentSealed && canVerifyOwner && onVerifyStaker && (
              <div className="mb-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/[0.07] px-3 py-2">
                <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-[#FFD166]">
                  <Lock className="h-3 w-3 shrink-0 text-[#F5A623]" />
                  <span className="truncate">Your agent trades are private</span>
                </span>
                <button
                  type="button"
                  disabled={isVerifyingStaker}
                  onClick={onVerifyStaker}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#F5A623]/55 bg-[#F5A623]/18 px-2 py-1 font-mono text-[10px] font-semibold text-[#FFD166] transition-colors hover:bg-[#F5A623]/30 disabled:opacity-60"
                >
                  <Eye className="h-3 w-3" />
                  {isVerifyingStaker ? 'Signing…' : 'View Mine'}
                </button>
              </div>
            )}
            {isLoading ? (
              <div className="space-y-2.5">
                {[0, 1, 2, 3, 4].map((i) => (
                  <div key={i} className="radema-shimmer h-[66px] w-full rounded-xl" />
                ))}
              </div>
            ) : battleEvents.length === 0 ? (
              <div className="flex h-[320px] flex-col items-center justify-center rounded-xl border border-white/[0.06] bg-[#050608]/60 px-5 text-center">
                <Activity className="h-5 w-5 text-[#F5A623]/75" />
                <p className="mt-2 font-display text-sm font-medium text-[#F5F2EB]">
                  Awaiting Live Arena Events
                </p>
                <p className="mt-1 text-xs text-[#8F98AD]">
                  Protocol trades, AI mutations, and sealed round entries stream here as 1m bars close.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {battleEvents.map((evt) => {
                  const accent = getEventAccent(evt.type);
                  const isClickable = Boolean(evt.strategyId);
                  const isHighlighted = Boolean(
                    evt.strategyId && highlightedGenomeId === evt.strategyId,
                  );
                  const isMineEvt = Boolean(
                    myUserAgentId && evt.strategyId === myUserAgentId,
                  );

                  return (
                    <div
                      key={evt.id}
                      role={isClickable ? 'button' : undefined}
                      tabIndex={isClickable ? 0 : undefined}
                      onMouseEnter={() => {
                        if (evt.strategyId) onHighlightGenome(evt.strategyId);
                      }}
                      onMouseLeave={() => {
                        if (evt.strategyId) onHighlightGenome(null);
                      }}
                      onClick={() => {
                        if (evt.strategyId) onInspectStrategy(evt.strategyId);
                      }}
                      onKeyDown={(e) => {
                        if (isClickable && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          if (evt.strategyId) onInspectStrategy(evt.strategyId);
                        }
                      }}
                      className={`relative overflow-hidden rounded-xl border p-3 pl-3.5 transition-colors ${
                        isClickable ? 'cursor-pointer' : ''
                      } ${
                        isMineEvt
                          ? 'border-[#F5A623]/45 bg-[#F5A623]/[0.07] hover:border-[#F5A623]/65'
                          : isHighlighted
                            ? 'border-[#F5A623]/45 bg-[#141824]'
                            : 'border-white/[0.07] bg-[#050608]/78 hover:border-white/[0.15] hover:bg-[#0D1119]'
                      }`}
                    >
                      {/* 2px Colored Left Accent Bar */}
                      <span
                        aria-hidden="true"
                        className={`absolute top-0 bottom-0 left-0 w-[2.5px] ${accent.barClass}`}
                      />

                      <div className="flex items-start gap-2.5">
                        <AgentSigil
                          strategyId={evt.strategyId ?? evt.id}
                          size={28}
                          colorOverride={
                            evt.type === 'USER_ENTRY' ? '#F5A623' : undefined
                          }
                        />

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-display text-xs font-semibold text-[#F5F2EB]">
                              {evt.strategyName}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] tabular-nums text-[#8F98AD]">
                              {mounted ? formatRelativeTime(evt.timestampMs, nowMs) : '—'}
                            </span>
                          </div>

                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            {isMineEvt && (
                              <span className="whitespace-nowrap rounded border border-[#F5A623]/45 bg-[#F5A623]/18 px-1.5 py-0.5 font-mono text-[9px] leading-none font-semibold text-[#FFD166]">
                                ONLY YOU
                              </span>
                            )}
                            <span
                              className={`whitespace-nowrap rounded border px-1.5 py-0.5 font-mono text-[9px] leading-none font-semibold tracking-wide ${accent.badgeClass}`}
                            >
                              {accent.badgeLabel}
                            </span>
                            <span className="whitespace-nowrap rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[9.5px] leading-none text-[#C5CCD9]">
                              {evt.asset}
                            </span>
                            {typeof evt.price === 'number' && evt.price > 0 && (
                              <span className="font-mono text-[10px] tabular-nums text-[#9FA8BE]">
                                ${formatAssetPrice(evt.asset, evt.price)}
                              </span>
                            )}
                          </div>

                          <p className="mt-1.5 line-clamp-2 text-[11px] leading-snug text-[#9FA8BE]">
                            {evt.detail}
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {activeTab === 'positions' && (
          <>
            {myUserAgentSealed && canVerifyOwner && onVerifyStaker && (
              <div className="mb-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/[0.07] px-3 py-2">
                <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-[#FFD166]">
                  <Lock className="h-3 w-3 shrink-0 text-[#F5A623]" />
                  <span className="truncate">Your live position is private</span>
                </span>
                <button
                  type="button"
                  disabled={isVerifyingStaker}
                  onClick={onVerifyStaker}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#F5A623]/55 bg-[#F5A623]/18 px-2 py-1 font-mono text-[10px] font-semibold text-[#FFD166] transition-colors hover:bg-[#F5A623]/30 disabled:opacity-60"
                >
                  <Eye className="h-3 w-3" />
                  {isVerifyingStaker ? 'Signing…' : 'View Mine'}
                </button>
              </div>
            )}
            {isLoading ? (
              <div className="space-y-2.5">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="radema-shimmer h-[92px] w-full rounded-xl" />
                ))}
              </div>
            ) : openPositions.length === 0 ? (
              <div className="flex h-[320px] flex-col items-center justify-center rounded-xl border border-white/[0.06] bg-[#050608]/60 px-5 text-center">
                <Crosshair className="h-5 w-5 text-[#8F98AD]" />
                <p className="mt-2 font-display text-sm font-medium text-[#F5F2EB]">
                  All Active Agents Flat
                </p>
                <p className="mt-1 max-w-xs text-xs text-[#8F98AD]">
                  Every visible agent is currently flat and waiting for its next Hyperliquid 1m entry trigger.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {openPositions.map(({ strategy, metrics }) => {
                  const isLong = metrics.livePosition > 0;
                  const isMinePos = Boolean(myUserAgentId && strategy.genome.id === myUserAgentId);
                  const isHighlighted = highlightedGenomeId === strategy.genome.id;
                  const isPosProfit =
                    unitMode === 'usd'
                      ? metrics.unrealizedDollar >= 0
                      : metrics.unrealizedPct >= 0;
                  const stopBuf = metrics.stopBufferPct ?? 100;
                  const stopBarColor =
                    stopBuf <= 20
                      ? 'bg-[#FF4D6D]'
                      : stopBuf <= 45
                        ? 'bg-[#F5A623]'
                        : 'bg-[#10B981]';
                  const pnlToneClass = isPosProfit ? 'text-[#2EE59D]' : 'text-[#FF4D6D]';

                  return (
                    <div
                      key={strategy.genome.id}
                      role="button"
                      tabIndex={0}
                      onMouseEnter={() => onHighlightGenome(strategy.genome.id)}
                      onMouseLeave={() => onHighlightGenome(null)}
                      onClick={() => onInspectStrategy(strategy.genome.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onInspectStrategy(strategy.genome.id);
                        }
                      }}
                      className={`cursor-pointer rounded-xl border p-3.5 transition-colors ${
                        isMinePos
                          ? 'border-[#F5A623]/50 bg-[#F5A623]/[0.08] hover:border-[#F5A623]/75'
                          : isHighlighted
                            ? 'border-[#F5A623]/45 bg-[#141824]'
                            : 'border-white/[0.07] bg-[#050608]/80 hover:border-white/[0.16] hover:bg-[#0D1119]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <AgentSigil
                            strategyId={strategy.genome.id}
                            size={28}
                            colorOverride={isMinePos ? '#F5A623' : undefined}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-display text-xs font-semibold text-[#F5F2EB]">
                                {strategy.genome.name}
                              </span>
                              {isMinePos && (
                                <span className="shrink-0 whitespace-nowrap rounded border border-[#F5A623]/45 bg-[#F5A623]/18 px-1.5 py-0.5 font-mono text-[8.5px] leading-none font-semibold text-[#FFD166]">
                                  ONLY YOU
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px]">
                                <span
                                  className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 leading-none font-semibold ${
                                    isLong
                                      ? 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]'
                                      : 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]'
                                  }`}
                                >
                                  {isLong ? 'LONG' : 'SHORT'} {strategy.genome.asset}
                                </span>
                                <span className="tabular-nums text-[#8F98AD]">
                                  {Math.round(Math.abs(metrics.positionWeight) * 100)}% ·{' '}
                                  {metrics.barsHeld > 0 ? `${metrics.barsHeld}m held` : '<1m held'}
                                </span>
                            </div>
                          </div>
                        </div>

                        <div className="shrink-0 text-right font-mono tabular-nums">
                          <div className={`text-xs font-semibold transition-colors ${pnlToneClass}`}>
                            {unitMode === 'usd'
                              ? formatSignedUsd(metrics.unrealizedDollar, 2)
                              : formatSignedPct(metrics.unrealizedPct, 2)}
                          </div>
                          <div className="text-[10px] text-[#8F98AD]">
                            {unitMode === 'usd'
                              ? formatSignedPct(metrics.unrealizedPct, 2)
                              : formatSignedUsd(metrics.unrealizedDollar, 2)}
                          </div>
                        </div>
                      </div>

                      {/* Entry -> Live Mark Strip */}
                      <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-white/[0.05] bg-white/[0.02] px-2.5 py-1.5 font-mono text-[10.5px] tabular-nums">
                        <span className="whitespace-nowrap text-[#8F98AD]">
                          Entry{' '}
                          <span className="text-[#C5CCD9]">
                            ${formatAssetPrice(strategy.genome.asset, metrics.entryPx)}
                          </span>
                        </span>
                        <ArrowRight className="h-3 w-3 shrink-0 text-[#8F98AD]/70" />
                        <span className="whitespace-nowrap text-[#8F98AD]">
                          Mark{' '}
                          <span className="font-medium text-[#F5F2EB]">
                            ${formatAssetPrice(strategy.genome.asset, metrics.markPx)}
                          </span>
                        </span>
                      </div>

                      {/* Stop-Loss Safety Buffer Bar */}
                      {metrics.stopPrice !== null && (
                        <div className="mt-2">
                          <div className="flex items-center justify-between font-mono text-[9.5px] tabular-nums text-[#8F98AD]">
                            <span className="inline-flex items-center gap-1">
                              <ShieldAlert className="h-2.5 w-2.5 text-[#F5A623]" />
                              Stop ${formatAssetPrice(strategy.genome.asset, metrics.stopPrice)}
                            </span>
                            <span>{Math.round(stopBuf)}% buffer</span>
                          </div>
                          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
                            <div
                              className={`h-full rounded-full transition-all duration-200 ${stopBarColor}`}
                              style={{ width: `${Math.max(4, Math.min(100, stopBuf))}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {activeTab === 'signals' && (
          <EnsembleDesk
            embedded
            signals={signals}
            unlocked={unlocked}
            focusAsset={focusAsset}
            onToggleFocusAsset={onToggleFocusAsset}
            onInspectStrategy={onInspectStrategy}
            onOpenVault={onOpenVault}
            canVerifyStaker={canVerifyStaker}
            isVerifyingStaker={isVerifyingStaker}
            onVerifyStaker={onVerifyStaker}
            mids={mids}
            marketSnapshots={marketSnapshots}
            isLoading={isLoading}
          />
        )}
      </div>

      {/* Subtle Footer Context Hint */}
      <div className="mt-3 flex items-center justify-between border-t border-white/[0.06] pt-2.5 font-mono text-[10px] text-[#8F98AD]">
        <span className="inline-flex items-center gap-1.5">
          <Radar className="h-3 w-3 text-[#F5A623]" />
          {activeTab === 'tape'
            ? 'Derived from closed HyperCore 1m bars'
            : activeTab === 'positions'
              ? '$10,000 simulated notional per agent'
              : 'Click any asset card to filter chart'}
        </span>
      </div>
    </motion.section>
  );
}
