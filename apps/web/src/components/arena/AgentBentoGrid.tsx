'use client';

import { useMemo, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  ArrowRight,
  Check,
  Cpu,
  Eye,
  Loader2,
  Lock,
  Minus,
  Share2,
  Sparkles,
  Target,
  TrendingDown,
  TrendingUp,
  User,
} from 'lucide-react';
import { ASSETS, type AssetSymbol } from '@radema/engine';
import {
  REDACTED_USER_DSL,
  type ArenaUnitMode,
  type CloneTemplate,
  type PickemApiResponse,
} from '@/lib/api-types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';
import type { LiveAgentMetrics } from '@/lib/hooks/useLiveArenaMetrics';
import { RADEMA_EASE } from '@/lib/motion';
import { formatAssetPrice, formatSignedPct, formatSignedUsd } from '@/lib/format';
import { AgentSigil, getAgentAccentColor, getAgentPlainBio } from './AgentSigil';
import { isSealedLiveUserAgent } from './TopPodium';

export interface AgentBentoGridProps {
  strategies: readonly PublicScoredStrategy[];
  metricsById: Record<string, LiveAgentMetrics>;
  liveRankedIds: readonly string[];
  unitMode: ArenaUnitMode;
  selectedGenomeId: string | null;
  highlightedGenomeId: string | null;
  onHighlightGenome: (genomeId: string | null) => void;
  onInspectStrategy: (strategyId: string) => void;
  onCloneAgent: (template: CloneTemplate) => void;
  onShareAgent?: (strategy: PublicScoredStrategy) => void;
  pickem?: PickemApiResponse | undefined;
  pickingStrategyId?: string | null;
  onPickAgent?: (strategyId: string) => void;
  isLoading: boolean;
}

type AssetFilter = 'ALL' | AssetSymbol;

function MiniSparkline({
  equityCurve,
  liveEquity,
  strokeColor,
  gradientId,
}: {
  equityCurve: readonly number[];
  liveEquity: number;
  strokeColor: string;
  gradientId: string;
}) {
  const points = useMemo(() => {
    const raw = equityCurve.length > 0 ? [...equityCurve, liveEquity] : [1, liveEquity];
    let min = raw[0] ?? 1;
    let max = raw[0] ?? 1;
    for (const v of raw) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const span = Math.max(0.002, max - min);
    const w = 104;
    const h = 36;
    const padY = 4;
    const denom = Math.max(1, raw.length - 1);

    const coords: string[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      const x = (i / denom) * w;
      const y = padY + ((max - (raw[i] ?? 1)) / span) * (h - padY * 2);
      coords.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    const linePath = coords.join(' ');
    const areaPath = `${linePath} L${w},${h} L0,${h} Z`;
    const lastY = padY + ((max - (raw[raw.length - 1] ?? 1)) / span) * (h - padY * 2);

    return { linePath, areaPath, lastX: w, lastY };
  }, [equityCurve, liveEquity]);

  return (
    <svg width="104" height="36" viewBox="0 0 104 36" aria-hidden="true" className="shrink-0 overflow-visible">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
          <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={points.areaPath} fill={`url(#${gradientId})`} />
      <path
        d={points.linePath}
        fill="none"
        stroke={strokeColor}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={points.lastX} cy={points.lastY} r="2.3" fill={strokeColor} />
    </svg>
  );
}

export function AgentBentoGrid({
  strategies,
  metricsById,
  liveRankedIds,
  unitMode,
  selectedGenomeId,
  highlightedGenomeId,
  onHighlightGenome,
  onInspectStrategy,
  onCloneAgent,
  onShareAgent,
  pickem,
  pickingStrategyId = null,
  onPickAgent,
  isLoading,
}: AgentBentoGridProps) {
  const [assetFilter, setAssetFilter] = useState<AssetFilter>('ALL');
  const prefersReducedMotion = useReducedMotion();

  const ordered = useMemo(() => {
    const byId = new Map(strategies.map((s) => [s.genome.id, s]));
    const list: PublicScoredStrategy[] = [];
    for (const id of liveRankedIds) {
      const match = byId.get(id);
      if (match) list.push(match);
    }
    for (const s of strategies) {
      if (!list.some((x) => x.genome.id === s.genome.id)) list.push(s);
    }
    return list;
  }, [liveRankedIds, strategies]);

  const filtered = useMemo(() => {
    if (assetFilter === 'ALL') return ordered;
    return ordered.filter((s) => s.genome.asset === assetFilter);
  }, [assetFilter, ordered]);

  return (
    <div className="flex flex-col gap-4">
      {/* Lightweight Market Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-[#8F98AD]">
          Live autonomous agents ranked on 30-minute Hyperliquid live paper-simulated performance. Clone any public agent to customize and enter the next round.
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

      {isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((idx) => (
            <div
              key={idx}
              className="radema-shimmer h-[228px] rounded-2xl border border-white/[0.06]"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex h-40 items-center justify-center rounded-xl border border-white/[0.06] bg-[#050608]/65 text-xs text-[#8F98AD]">
          No agents currently trading {assetFilter}.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((strategy, idx) => {
            const id = strategy.genome.id;
            const live = metricsById[id];
            const isUser = strategy.genome.origin === 'user';
            const isSealedLive = isSealedLiveUserAgent(strategy);
            const isSealed = isSealedLive || isUser || strategy.genome.dsl === REDACTED_USER_DSL;
            const isSelected = selectedGenomeId === id;
            const isHighlighted = highlightedGenomeId === id;
            const accent = getAgentAccentColor(id, idx);

            const liveRetPct = live ? live.liveReturnPct : strategy.simulation.netReturnPct;
            const liveUsdPnl = live ? live.liveDollarPnl : (liveRetPct / 100) * 10_000;
            const liveEq = live ? live.liveEquity : 1 + liveRetPct / 100;
            const isPositive = unitMode === 'usd' ? liveUsdPnl >= 0 : liveRetPct >= 0;

            const hasAnchor = Boolean(live?.hasLiveAnchor);
            const livePos = live?.livePosition ?? 0;

            let statusDirection: 'sealed' | 'long' | 'short' | 'flat' = 'flat';
            let statusLabel = 'FLAT';
            let statusTooltip = 'Waiting in cash';
            let statusPillClass = 'border-white/[0.1] bg-white/[0.04] text-[#9FA8BE]';
            if (!hasAnchor && isUser) {
              statusDirection = 'sealed';
              statusLabel = strategy.genome.asset;
              statusTooltip = `Sealed position competing on ${strategy.genome.asset}`;
              statusPillClass = 'border-[#F5A623]/30 bg-[#F5A623]/10 text-[#FFD166]';
            } else if (livePos > 0) {
              statusDirection = 'long';
              statusLabel = `LONG ${strategy.genome.asset}`;
              statusTooltip = 'Betting price goes UP';
              statusPillClass = 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]';
            } else if (livePos < 0) {
              statusDirection = 'short';
              statusLabel = `SHORT ${strategy.genome.asset}`;
              statusTooltip = 'Betting price goes DOWN';
              statusPillClass = 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]';
            }

            // Keep positive PnL strictly Surgical Emerald even on intra-tick pullbacks
            const pnlColorClass = isPositive ? 'text-[#2EE59D]' : 'text-[#FF4D6D]';

            const flashBgClass =
              live?.flash === 'up'
                ? 'bg-[#2EE59D]/10'
                : live?.flash === 'down'
                  ? isPositive
                    ? 'bg-white/[0.06]'
                    : 'bg-[#FF4D6D]/10'
                  : '';

            const bio = getAgentPlainBio(strategy);
            const safeGradientId = `bento-spark-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`;

            const targetEpochId = pickem?.ready ? (pickem.window?.targetEpochId ?? null) : null;
            const targetPick = pickem?.targetRoundPick ?? null;
            const activePick = pickem?.activeRoundPick ?? null;
            const isPickedForTarget = !isSealed && targetPick?.strategyId === id;
            const isPickedForActive = !isSealed && activePick?.strategyId === id;
            const hasTargetPick = targetPick !== null;
            const crowdShare = !isSealed ? pickem?.targetCrowd.byStrategyId[id] : undefined;
            const showCrowdPct =
              !isSealed &&
              (pickem?.targetCrowd.totalPicks ?? 0) > 0 &&
              crowdShare !== undefined &&
              crowdShare.count > 0;
            const isSubmittingThis = pickingStrategyId === id;

            return (
              <motion.article
                key={id}
                whileHover={prefersReducedMotion ? undefined : { y: -2 }}
                transition={{ duration: 0.2, ease: RADEMA_EASE }}
                onMouseEnter={() => onHighlightGenome(id)}
                onMouseLeave={() => onHighlightGenome(null)}
                className={`radema-card flex h-full flex-col gap-3.5 rounded-2xl p-5 transition-all ${
                  isPickedForTarget || isPickedForActive
                    ? 'border-[#F5A623]/60 shadow-[inset_0_1px_0_rgba(255,209,102,0.28),0_18px_40px_-24px_rgba(245,166,35,0.34)]'
                    : isSelected || isHighlighted
                      ? 'border-[#F5A623]/50 shadow-[inset_0_1px_0_rgba(255,209,102,0.22),0_18px_40px_-24px_rgba(245,166,35,0.28)]'
                      : ''
                }`}
              >
                <div className="flex flex-col gap-3.5">
                  {/* Element 1: Header (Sigil + Name + Origin Badge + Live Status Pill) */}
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <AgentSigil strategyId={id} index={idx} size={36} />
                      <div className="min-w-0">
                        <h3 className="truncate font-display text-sm font-semibold tracking-tight text-[#F5F2EB]">
                          {strategy.genome.name}
                        </h3>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1 whitespace-nowrap font-mono text-[10px] leading-none ${
                              isUser ? 'text-[#FFD166]' : 'text-[#8F98AD]'
                            }`}
                          >
                            {isUser ? (
                              <User className="h-2.5 w-2.5 text-[#F5A623]" />
                            ) : (
                              <Sparkles className="h-2.5 w-2.5 text-[#8F98AD]" />
                            )}
                            {isUser ? 'User Agent' : 'Protocol AI'}
                          </span>
                          {showCrowdPct && crowdShare && (
                            <span className="whitespace-nowrap rounded bg-[#F5A623]/12 px-1.5 py-0.5 font-mono text-[9.5px] leading-none font-medium tabular-nums text-[#FFD166]">
                              {crowdShare.pct}% crowd
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <span
                      title={statusTooltip}
                      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[9.5px] leading-none font-semibold tracking-wide ${statusPillClass}`}
                    >
                      {statusDirection === 'long' ? (
                        <TrendingUp className="h-2.5 w-2.5 shrink-0" />
                      ) : statusDirection === 'short' ? (
                        <TrendingDown className="h-2.5 w-2.5 shrink-0" />
                      ) : statusDirection === 'sealed' ? (
                        <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#F5A623]" />
                      ) : (
                        <Minus className="h-2.5 w-2.5 shrink-0" />
                      )}
                      {statusLabel}
                    </span>
                  </div>

                  {/* Element 2: Hero Live PnL + Mini Sparkline */}
                  <div className="flex items-end justify-between gap-3">
                    {isSealedLive ? (
                      <div className="min-w-0 flex-1">
                        <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#F5A623]/35 bg-[#F5A623]/12 px-2.5 py-1.5 font-mono text-sm font-semibold tracking-tight text-[#FFD166]">
                          <Lock className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                          Sealed · Running Live
                        </div>
                        <p
                          className="mt-1.5 truncate text-[11px] text-[#C5CCD9]"
                          title="PnL & formula stay private until this 30m round settles."
                        >
                          PnL &amp; formula stay private until this 30m round settles.
                        </p>
                      </div>
                    ) : (
                      <>
                        <div className="min-w-0">
                          <div
                            className={`inline-block rounded-md px-1 -ml-1 font-mono text-2xl font-semibold tracking-tight tabular-nums transition-colors duration-200 ${pnlColorClass} ${flashBgClass}`}
                          >
                            {unitMode === 'usd'
                              ? formatSignedUsd(liveUsdPnl, Math.abs(liveUsdPnl) >= 100 ? 0 : 2)
                              : formatSignedPct(liveRetPct, 2)}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10.5px] tabular-nums text-[#8F98AD]">
                            <span title="Live forward test on real HyperCore prices — never backtested">
                              {unitMode === 'usd'
                                ? `${formatSignedPct(liveRetPct, 2)} · 30m live`
                                : `${formatSignedUsd(liveUsdPnl, 2)} · $10K sim`}
                            </span>
                            {Number.isFinite(strategy.qualityScore) && (
                              <span
                                title="Quality Score: Rewards steady, original profit — penalizes wild swings & copycats"
                                className="cursor-help border-b border-dotted border-white/20 text-[#9FA8BE]"
                              >
                                Q {strategy.qualityScore.toFixed(2)}
                              </span>
                            )}
                            {Number.isFinite(strategy.epochSharpe) && (
                              <span
                                title="Sharpe Ratio: Consistency of returns per unit of risk"
                                className="cursor-help border-b border-dotted border-white/20 text-[#9FA8BE]"
                              >
                                Sharpe {strategy.epochSharpe.toFixed(1)}
                              </span>
                            )}
                          </div>
                        </div>

                        {isUser || strategy.simulation.equityCurve.length === 0 ? (
                          <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/25 bg-[#F5A623]/[0.07] px-2.5 py-1.5 font-mono text-[10px] leading-none font-medium text-[#FFD166]">
                            <Lock className="h-3 w-3 shrink-0 text-[#F5A623]" />
                            Sealed during live round
                          </span>
                        ) : (
                          <MiniSparkline
                            equityCurve={strategy.simulation.equityCurve}
                            liveEquity={liveEq}
                            strokeColor={accent}
                            gradientId={safeGradientId}
                          />
                        )}
                      </>
                    )}
                  </div>

                  {/* Element 3: Compact Live Position Strip */}
                  <div className="rounded-lg border border-white/[0.06] bg-[#050608]/80 px-3 py-1.5 font-mono text-[10.5px] tabular-nums text-[#9FA8BE]">
                    {!hasAnchor && isUser ? (
                      <span className="inline-flex items-center gap-1.5 text-[#FFD166]/90">
                        <Lock className="h-3 w-3 shrink-0 text-[#F5A623]" />
                        Sealed live position · Competing on {strategy.genome.asset}
                      </span>
                    ) : live && livePos !== 0 ? (
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="inline-flex min-w-0 items-center gap-1 truncate"
                          title={livePos > 0 ? 'Betting price goes UP' : 'Betting price goes DOWN'}
                        >
                          <strong
                            className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap leading-none ${
                              livePos > 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                            }`}
                          >
                            {livePos > 0 ? (
                              <TrendingUp className="h-2.5 w-2.5 shrink-0" />
                            ) : (
                              <TrendingDown className="h-2.5 w-2.5 shrink-0" />
                            )}
                            {livePos > 0 ? 'LONG' : 'SHORT'} {Math.round(Math.abs(live.positionWeight) * 100)}%{' '}
                            {strategy.genome.asset}
                          </strong>
                          <span className="truncate">
                            · ${formatAssetPrice(strategy.genome.asset, live.markPx)}
                          </span>
                        </span>
                        <span
                          className={`shrink-0 whitespace-nowrap font-semibold ${
                            live.unrealizedDollar >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                          }`}
                        >
                          {unitMode === 'usd'
                            ? `${formatSignedUsd(live.unrealizedDollar, 2)} open`
                            : `${formatSignedPct(live.unrealizedPct, 2)} open`}
                        </span>
                      </div>
                    ) : (
                      <span title="Waiting in cash" className="inline-flex items-center gap-1.5 leading-none">
                        <Minus className="h-2.5 w-2.5 shrink-0" />
                        <span>FLAT · Scanning {strategy.genome.asset} 1m bars</span>
                      </span>
                    )}
                  </div>

                  {/* Element 4: 1-Line Plain-English Bio */}
                  <p className="truncate text-xs text-[#9FA8BE]" title={bio}>
                    {bio}
                  </p>
                </div>

                <div className="mt-auto flex flex-col gap-3 pt-1">
                  {/* Element 4.5: Zero-Gas Pick'em Selector (Public Protocol Bots Only) */}
                  {!isSealed && targetEpochId !== null && onPickAgent && (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#050608]/65 px-2.5 py-1.5">
                      <span className="truncate font-mono text-[10px] text-[#8F98AD]">
                        {isPickedForActive && activePick && !isPickedForTarget
                          ? `Active R#${activePick.epochId} pick`
                          : showCrowdPct && crowdShare
                            ? `${crowdShare.pct}% crowd · ${crowdShare.count} ${crowdShare.count === 1 ? 'pick' : 'picks'}`
                            : 'Zero-gas pick'}
                      </span>

                      {isPickedForTarget ? (
                        <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#F5A623]/50 bg-[#F5A623]/20 px-2 py-0.5 font-mono text-[10px] leading-none font-semibold text-[#FFD166]">
                          <Check className="h-3 w-3 shrink-0 text-[#F5A623]" />
                          PICKED · R#{targetEpochId}
                        </span>
                      ) : hasTargetPick ? (
                        <span
                          title={
                            targetPick
                              ? `You already locked ${targetPick.strategyName} for Round #${targetEpochId}`
                              : 'Pick already locked for this round'
                          }
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-white/[0.07] bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] leading-none text-[#7D869B]"
                        >
                          <Lock className="h-2.5 w-2.5 shrink-0" />
                          Locked
                        </span>
                      ) : !pickem?.window?.isOpen ? (
                        <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-white/[0.07] bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] leading-none text-[#7D869B]">
                          <Lock className="h-2.5 w-2.5 shrink-0" />
                          Rollover
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(pickingStrategyId)}
                          onClick={() => onPickAgent(id)}
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#F5A623]/40 bg-[#F5A623]/12 px-2 py-0.5 font-mono text-[10px] leading-none font-semibold text-[#FFD166] transition-colors hover:border-[#F5A623]/75 hover:bg-[#F5A623]/22 disabled:opacity-50"
                        >
                          {isSubmittingThis ? (
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                          ) : (
                            <Target className="h-3 w-3 shrink-0" />
                          )}
                          Pick R#{targetEpochId}
                        </button>
                      )}
                    </div>
                  )}

                  {/* Element 5: Action Row (X-Ray Brain + Clone & Beat) */}
                  <div className="flex items-center gap-2 border-t border-white/[0.06] pt-3">
                    <button
                      type="button"
                      onClick={() => onInspectStrategy(id)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.09] bg-white/[0.03] px-3 py-1.5 font-display text-xs font-medium text-[#C5CCD9] transition-colors hover:border-[#F5A623]/40 hover:bg-[#F5A623]/10 hover:text-[#FFD166]"
                    >
                      {isSealed ? (
                        <>
                          <Eye className="h-3.5 w-3.5 shrink-0" />
                          Inspect
                        </>
                      ) : (
                        <>
                          <Cpu className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                          X-Ray Brain
                        </>
                      )}
                    </button>

                    {isSealed ? (
                      <button
                        type="button"
                        disabled
                        title="User agent formulas are sealed on-chain until the round settles"
                        className="inline-flex flex-1 cursor-not-allowed items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-1.5 font-display text-xs font-medium text-[#8F98AD]/70"
                      >
                        <Lock className="h-3 w-3 shrink-0" />
                        Sealed
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            onCloneAgent({
                              sourceName: strategy.genome.name,
                              asset: strategy.genome.asset,
                              dsl: strategy.genome.dsl,
                              stopLossBps: strategy.genome.stopLossBps,
                              cooldownBars: strategy.genome.cooldownBars,
                            })
                          }
                          className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/40 bg-[#F5A623]/12 px-3 py-1.5 font-display text-xs font-semibold text-[#FFD166] transition-all hover:border-[#F5A623]/70 hover:bg-[#F5A623]/22"
                        >
                          Clone &amp; Beat
                          <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                        </button>

                        {onShareAgent && (
                          <button
                            type="button"
                            onClick={() => onShareAgent(strategy)}
                            aria-label={`Share ${strategy.genome.name} flex card`}
                            title="Share verified flex card"
                            className="inline-flex shrink-0 items-center justify-center rounded-lg border border-white/[0.09] bg-white/[0.03] p-1.5 text-[#9FA8BE] transition-colors hover:border-[#F5A623]/45 hover:bg-[#F5A623]/12 hover:text-[#FFD166]"
                          >
                            <Share2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </motion.article>
            );
          })}
        </div>
      )}
    </div>
  );
}
