'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { motion, useReducedMotion } from 'framer-motion';
import { useAccount } from 'wagmi';
import {
  ArrowRight,
  Clock,
  Lock,
  Radio,
  Sparkles,
  User,
} from 'lucide-react';
import {
  ASSETS,
  CRYPTO_ASSETS,
  GENESIS_GENOMES,
  getMarketCategory,
  WALL_STREET_ASSETS,
  type AssetSymbol,
} from '@radema/engine';
import {
  REDACTED_USER_DSL,
  type ArenaApiResponse,
  type ArenaRosterTab,
  type ArenaStageMode,
  type ArenaUnitMode,
  type CloneTemplate,
  type HallOfFameAgentEntry,
  type HallOfFameApiResponse,
  type PickemApiResponse,
  type TerminalTab,
} from '@/lib/api-types';
import type { PickemRecord } from '@/lib/repo/types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';
import type { AssetMidState, OrderbookMicrostructure } from '@/lib/hooks/useHyperCoreStream';
import type { LiveArenaMetricsResult } from '@/lib/hooks/useLiveArenaMetrics';
import { NAV_PILL_SPRING, PANEL_CONTAINER_VARIANTS } from '@/lib/motion';
import {
  formatCountdown,
  formatSignedPct,
  formatSignedUsd,
  truncateAddress,
  truncateHash,
} from '@/lib/format';
import { buildFlexShareUrl, buildOgCardImagePath } from '@/lib/og/share-urls';
import { buildLiveRaceNarration, computeMarketPulseSummary } from '@/lib/arena-clarity';
import { computeWallStreetOverview } from '@/lib/wall-street-analytics';
import { playArenaSound } from '@/lib/audio-fx';
import { ShareFlexModal } from '@/components/ShareFlexModal';
import { isSealedLiveUserAgent, TopPodium } from './TopPodium';
import {
  WallStreetArenaPanel,
  type MarketCategoryFilter,
} from './WallStreetArenaPanel';
import { BroadcastTicker } from './BroadcastTicker';
import { MarketPulseRadar } from './MarketPulseRadar';
import { PickemStrip } from './PickemStrip';
import { EquityCurveChart } from './EquityCurveChart';
import { LiveBattleRail } from './LiveBattleRail';
import { AgentBentoGrid } from './AgentBentoGrid';
import { GenomeInspectorDrawer, PhyloTreePanel } from './PhyloTreePanel';
import { LeaderboardTable } from './LeaderboardTable';
import { MapElitesGrid } from './MapElitesGrid';
import { HallOfFamePanel } from './HallOfFamePanel';

export interface ArenaViewProps {
  arena: ArenaApiResponse | undefined;
  isLoading: boolean;
  activeAsset: AssetSymbol;
  onSelectAsset: (asset: AssetSymbol) => void;
  selectedGenomeId: string | null;
  onSelectGenome: (genomeId: string | null) => void;
  rosterTab: ArenaRosterTab;
  onSelectRosterTab: (tab: ArenaRosterTab) => void;
  currentEpochId: number;
  epochEndMs: number | null;
  onOpenForge: () => void;
  onOpenVault: () => void;
  onNavigateTab?: (tab: TerminalTab) => void;
  isStaker?: boolean;
  canVerifyStaker?: boolean;
  isVerifyingStaker?: boolean;
  onVerifyStaker?: () => void;
  onCloneAgent: (template: CloneTemplate) => void;
  pickem?: PickemApiResponse | undefined;
  isPickemLoading?: boolean;
  pickingStrategyId?: string | null;
  onPickAgent?: (strategyId: string) => void;
  mids: Record<AssetSymbol, AssetMidState>;
  orderbook: OrderbookMicrostructure | null;
  liveMetrics: LiveArenaMetricsResult;
  nowMs: number;
  mounted: boolean;
}

export function ArenaView({
  arena,
  isLoading,
  activeAsset,
  onSelectAsset,
  selectedGenomeId,
  onSelectGenome,
  rosterTab,
  onSelectRosterTab,
  currentEpochId,
  epochEndMs,
  onOpenForge,
  onOpenVault,
  onNavigateTab,
  isStaker = false,
  canVerifyStaker = false,
  isVerifyingStaker = false,
  onVerifyStaker,
  onCloneAgent,
  pickem,
  isPickemLoading = false,
  pickingStrategyId = null,
  onPickAgent,
  mids,
  orderbook,
  liveMetrics,
  nowMs,
  mounted,
}: ArenaViewProps) {
  const [unitMode, setUnitMode] = useState<ArenaUnitMode>('usd');
  const [stageMode, setStageMode] = useState<ArenaStageMode>('track');
  const [marketFilter, setMarketFilter] = useState<MarketCategoryFilter>('all');
  const [pinnedOverlayBotId, setPinnedOverlayBotId] = useState<string | null>(null);
  const [highlightedGenomeId, setHighlightedGenomeId] = useState<string | null>(null);
  const [focusAsset, setFocusAsset] = useState<AssetSymbol | null>(null);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(false);
  const [replayBarIdx, setReplayBarIdx] = useState<number | null>(null);
  const prevTopPublicLeaderRef = useRef<string | null>(null);
  const [shareAgent, setShareAgent] = useState<{
    id: string;
    name: string;
    asset: AssetSymbol;
    returnPct: number;
    pickEpochId?: number;
    settledEpochId?: number;
  } | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const prefersReducedMotion = useReducedMotion();

  const { address } = useAccount();

  const hallOfFameQuery = useQuery<HallOfFameApiResponse>({
    queryKey: [
      'radema-hall-of-fame',
      address ?? 'public',
      arena?.sessionWallet ?? 'anon',
      pickem?.identityKind ?? 'none',
    ],
    queryFn: async () => {
      const res = await fetch('/api/hall-of-fame', { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as HallOfFameApiResponse;
    },
    enabled: rosterTab === 'hof',
    staleTime: 30_000,
  });

  const { metricsById, liveRankedIds, benchmarkLive } = liveMetrics;

  const scoredStrategies = arena?.scoredStrategies ?? [];
  const queuedStrategies = arena?.queuedStrategies ?? [];
  const marketSnapshots = arena?.marketSnapshots ?? [];
  const lineageNodes = arena?.lineageNodes ?? [];
  const lineageEdges = arena?.lineageEdges ?? [];
  const ensembleSignals = arena?.ensembleSignals ?? [];
  const battleEvents = arena?.battleEvents ?? [];
  const recentCandles = arena?.recentCandles ?? {};
  const agentBrains = arena?.agentBrains ?? {};
  const liveAnchors = arena?.liveAnchors ?? {};

  const handleHighlightGenome = useCallback(
    (genomeId: string | null) => {
      setHighlightedGenomeId(genomeId);
      if (genomeId && stageMode === 'candles') {
        const strat = scoredStrategies.find((s) => s.genome.id === genomeId);
        if (strat && strat.genome.origin !== 'user') {
          onSelectAsset(strat.genome.asset);
          setPinnedOverlayBotId(strat.genome.id);
        }
      }
    },
    [onSelectAsset, scoredStrategies, stageMode],
  );

  const handleViewLiveCandles = useCallback(
    (asset: AssetSymbol, botId: string) => {
      onSelectGenome(null);
      onSelectAsset(asset);
      setPinnedOverlayBotId(botId);
      setStageMode('candles');
      stageRef.current?.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'nearest',
      });
    },
    [onSelectAsset, onSelectGenome, prefersReducedMotion],
  );

  const nextEpochId = currentEpochId + 1;
  const countdownLabel =
    mounted && epochEndMs !== null && epochEndMs > 0
      ? formatCountdown(epochEndMs - nowMs)
      : '--:--:--';

  const userAgentCount = useMemo(
    () => scoredStrategies.filter((s) => s.genome.origin === 'user').length,
    [scoredStrategies],
  );

  // Reset replay scrubber cleanly whenever a new 30-minute round starts
  useEffect(() => {
    setReplayBarIdx(null);
  }, [currentEpochId]);

  const handleToggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev;
      if (next) playArenaSound('tick', true);
      return next;
    });
  }, []);

  // Subtle chime on #1 public leader overtake (strictly muted unless soundEnabled === true)
  const topPublicLeaderId = useMemo(() => {
    const publicIds = new Set(
      scoredStrategies.filter((s) => s.genome.origin !== 'user').map((s) => s.genome.id),
    );
    for (const id of liveRankedIds) {
      if (publicIds.has(id)) return id;
    }
    return null;
  }, [liveRankedIds, scoredStrategies]);

  useEffect(() => {
    const prev = prevTopPublicLeaderRef.current;
    if (prev !== null && topPublicLeaderId !== null && prev !== topPublicLeaderId) {
      playArenaSound('overtake', soundEnabled);
    }
    prevTopPublicLeaderRef.current = topPublicLeaderId;
  }, [soundEnabled, topPublicLeaderId]);

  const handleSelectMarketFilter = useCallback(
    (next: MarketCategoryFilter) => {
      setMarketFilter(next);
      if (next !== 'all') {
        if (focusAsset && getMarketCategory(focusAsset) !== next) {
          setFocusAsset(null);
        }
        if (getMarketCategory(activeAsset) !== next) {
          onSelectAsset(next === 'wallstreet' ? 'NVDA' : 'HYPE');
        }
      }
    },
    [activeAsset, focusAsset, onSelectAsset],
  );

  const handleCloneWallStreetBot = useCallback(
    (botId: string | null, asset: AssetSymbol) => {
      if (botId) {
        const liveMatch = scoredStrategies.find(
          (s) =>
            s.genome.id === botId &&
            s.genome.origin !== 'user' &&
            s.genome.dsl.trim().length > 0 &&
            s.genome.dsl !== REDACTED_USER_DSL,
        );
        if (liveMatch) {
          onCloneAgent({
            sourceName: liveMatch.genome.name,
            asset: liveMatch.genome.asset,
            dsl: liveMatch.genome.dsl,
            stopLossBps: liveMatch.genome.stopLossBps,
            cooldownBars: liveMatch.genome.cooldownBars,
            autoPreview: true,
          });
          return;
        }
      }
      const genesisMatch = GENESIS_GENOMES.find((g) => g.asset === asset);
      if (genesisMatch) {
        onCloneAgent({
          sourceName: genesisMatch.name,
          asset: genesisMatch.asset,
          dsl: genesisMatch.dsl,
          stopLossBps: genesisMatch.stopLossBps,
          cooldownBars: genesisMatch.cooldownBars,
          autoPreview: true,
        });
        return;
      }
      onSelectAsset(asset);
      onOpenForge();
    },
    [onCloneAgent, onOpenForge, onSelectAsset, scoredStrategies],
  );

  const filteredStrategies = useMemo(() => {
    if (marketFilter === 'all') return scoredStrategies;
    return scoredStrategies.filter((s) => getMarketCategory(s.genome.asset) === marketFilter);
  }, [marketFilter, scoredStrategies]);

  const filteredLiveRankedIds = useMemo(() => {
    if (marketFilter === 'all') return liveRankedIds;
    const allowed = new Set(filteredStrategies.map((s) => s.genome.id));
    return liveRankedIds.filter((id) => allowed.has(id));
  }, [filteredStrategies, liveRankedIds, marketFilter]);

  const minuteBucketMs = mounted ? Math.floor(nowMs / 60_000) * 60_000 : null;
  const wallStreetOverview = useMemo(
    () =>
      computeWallStreetOverview({
        agents: scoredStrategies,
        liveMids: mids,
        liveAnchors,
        metricsById,
        marketSnapshots,
        nowMs: mounted ? minuteBucketMs : null,
      }),
    [liveAnchors, marketSnapshots, metricsById, mids, minuteBucketMs, mounted, scoredStrategies],
  );

  const marketPulse = useMemo(
    () =>
      computeMarketPulseSummary({
        strategies: scoredStrategies,
        marketSnapshots,
        mids,
        liveAnchors,
      }),
    [liveAnchors, marketSnapshots, mids, scoredStrategies],
  );

  const filteredMarketPulse = useMemo(() => {
    if (marketFilter === 'all') return marketPulse;
    return marketPulse.filter((item) => getMarketCategory(item.asset) === marketFilter);
  }, [marketFilter, marketPulse]);

  const replayTotalMinutes = useMemo(() => {
    if (stageMode === 'candles') {
      return recentCandles[activeAsset]?.length ?? 0;
    }
    const samplePublic = scoredStrategies.find(
      (s) => s.genome.origin !== 'user' && s.simulation.equityCurve.length >= 2,
    );
    return samplePublic?.simulation.equityCurve.length ?? 0;
  }, [activeAsset, recentCandles, scoredStrategies, stageMode]);

  const isReplayModeActive = replayBarIdx !== null && replayTotalMinutes >= 2;

  useEffect(() => {
    if (replayBarIdx !== null && replayTotalMinutes < 2) {
      setReplayBarIdx(null);
    }
  }, [replayBarIdx, replayTotalMinutes]);

  const raceNarration = useMemo(
    () =>
      buildLiveRaceNarration({
        activeAsset,
        marketPulse: filteredMarketPulse,
        strategies: filteredStrategies,
        metricsById,
        liveRankedIds: filteredLiveRankedIds,
        liveAnchors,
        remainingMs: mounted && epochEndMs !== null ? Math.max(0, epochEndMs - nowMs) : null,
        replayMinute: isReplayModeActive && replayBarIdx !== null ? replayBarIdx + 1 : null,
        replayTotalMinutes,
      }),
    [
      activeAsset,
      epochEndMs,
      filteredLiveRankedIds,
      filteredMarketPulse,
      filteredStrategies,
      isReplayModeActive,
      liveAnchors,
      metricsById,
      mounted,
      nowMs,
      replayBarIdx,
      replayTotalMinutes,
    ],
  );

  // Connected wallet's active or queued agent for pinned "Your Agent" banner
  const myActiveAgent = useMemo(() => {
    if (!mounted || !address) return null;
    const lower = address.toLowerCase();
    const byId = new Map(scoredStrategies.map((s) => [s.genome.id, s]));
    for (let i = 0; i < liveRankedIds.length; i += 1) {
      const strat = byId.get(liveRankedIds[i]!);
      if (strat && strat.genome.origin === 'user' && strat.genome.wallet?.toLowerCase() === lower) {
        return { item: strat, rank: i + 1 };
      }
    }
    return null;
  }, [address, liveRankedIds, mounted, scoredStrategies]);

  const myQueuedAgent = useMemo(() => {
    if (!mounted || !address) return null;
    const lower = address.toLowerCase();
    return queuedStrategies.find((q) => q.wallet.toLowerCase() === lower) ?? null;
  }, [address, mounted, queuedStrategies]);

  const handleShareAgent = useCallback(
    (strategy: PublicScoredStrategy) => {
      if (
        strategy.genome.origin === 'user' ||
        strategy.genome.dsl.trim().length === 0 ||
        strategy.genome.dsl === REDACTED_USER_DSL
      ) {
        return;
      }
      const live = metricsById[strategy.genome.id];
      const returnPct = live ? live.liveReturnPct : strategy.simulation.netReturnPct;
      setShareAgent({
        id: strategy.genome.id,
        name: strategy.genome.name,
        asset: strategy.genome.asset,
        returnPct,
      });
    },
    [metricsById],
  );

  const handleSharePick = useCallback(
    (pick: PickemRecord) => {
      const live = metricsById[pick.strategyId];
      const strat = scoredStrategies.find((s) => s.genome.id === pick.strategyId);
      const returnPct = live
        ? live.liveReturnPct
        : (strat?.simulation.netReturnPct ?? 0);
      setShareAgent({
        id: pick.strategyId,
        name: pick.strategyName,
        asset: pick.asset,
        returnPct,
        pickEpochId: pick.epochId,
      });
    },
    [metricsById, scoredStrategies],
  );

  const handleShareChampion = useCallback((agent: HallOfFameAgentEntry) => {
    setShareAgent({
      id: agent.id,
      name: agent.name,
      asset: agent.asset,
      returnPct: agent.cumulativeReturnPct,
      settledEpochId: agent.latestEpochId,
    });
  }, []);

  const handleToggleFocusAsset = (asset: AssetSymbol) => {
    onSelectAsset(asset);
    setFocusAsset((prev) => (prev === asset ? null : asset));
  };

  const rosterTabs: ReadonlyArray<{
    id: ArenaRosterTab;
    label: string;
    mobileLabel: string;
    badge?: number;
  }> = [
    { id: 'cards', label: 'Agent Cards', mobileLabel: 'Agents' },
    { id: 'users', label: 'User Agents', mobileLabel: 'Users', badge: userAgentCount },
    { id: 'queue', label: 'Next Round', mobileLabel: 'Queue', badge: queuedStrategies.length },
    { id: 'hof', label: 'Hall of Fame', mobileLabel: 'Hall of Fame' },
    { id: 'table', label: 'Table', mobileLabel: 'Table' },
    { id: 'tree', label: 'Evolution Tree', mobileLabel: 'Tree' },
    { id: 'grid', label: 'Strategy Grid', mobileLabel: 'Grid' },
  ];

  const myActiveMetrics = myActiveAgent ? metricsById[myActiveAgent.item.genome.id] : undefined;
  const myActiveIsSealed = myActiveAgent ? isSealedLiveUserAgent(myActiveAgent.item) : false;
  const isOwnerSessionVerified = Boolean(
    mounted &&
      address &&
      arena?.sessionWallet &&
      arena.sessionWallet.toLowerCase() === address.toLowerCase(),
  );
  const canVerifyOwner = Boolean(mounted && address && !isOwnerSessionVerified && onVerifyStaker);
  const myActiveReturnPct = myActiveMetrics
    ? myActiveMetrics.liveReturnPct
    : (myActiveAgent?.item.simulation.netReturnPct ?? 0);
  const myActiveDollarPnl = myActiveMetrics
    ? myActiveMetrics.liveDollarPnl
    : (myActiveReturnPct / 100) * 10_000;

  return (
    <>
      <motion.div
        variants={PANEL_CONTAINER_VARIANTS}
        initial="hidden"
        animate="visible"
        className="flex flex-col gap-6"
      >
        {/* Market Universe Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div
            role="tablist"
            aria-label="Market Category Filter"
            className="inline-flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-xl border border-white/[0.08] bg-[#0B0D12]/90 p-1"
          >
            {(
              [
                { id: 'all', label: `All Markets (${ASSETS.length})` },
                { id: 'crypto', label: `Crypto (${CRYPTO_ASSETS.length})` },
                { id: 'wallstreet', label: `Wall Street 24/7 (${WALL_STREET_ASSETS.length})` },
              ] as const
            ).map((tab) => {
              const isActive = marketFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={isActive}
                  type="button"
                  onClick={() => handleSelectMarketFilter(tab.id)}
                  className={`relative shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 font-display text-xs font-medium transition-colors focus:outline-none ${
                    isActive ? 'text-[#F5F2EB]' : 'text-[#8F98AD] hover:text-[#F5F2EB]'
                  }`}
                >
                  {isActive && (
                    <motion.span
                      layoutId="radema-market-category-tab"
                      transition={NAV_PILL_SPRING}
                      className="absolute inset-0 rounded-lg border border-[#F5A623]/40 bg-gradient-to-b from-[#F5A623]/22 to-[#F5A623]/[0.08] shadow-[inset_0_1px_0_rgba(255,209,102,0.24)]"
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                </button>
              );
            })}
          </div>
          {marketFilter !== 'all' && (
            <button
              type="button"
              onClick={() => handleSelectMarketFilter('all')}
              className="font-mono text-[11px] text-[#FFD166] transition-colors hover:text-[#F5A623]"
            >
              Show all 8 markets ×
            </button>
          )}
        </div>

        {/* Section 1: Top 3 Live Podium */}
        <TopPodium
          strategies={filteredStrategies}
          metricsById={metricsById}
          liveRankedIds={filteredLiveRankedIds}
          unitMode={unitMode}
          highlightedGenomeId={highlightedGenomeId}
          onHighlightGenome={handleHighlightGenome}
          onInspectGenome={(id) => onSelectGenome(id)}
          onCloneAgent={onCloneAgent}
          isLoading={isLoading}
        />

        {/* Section 1.25: Wall Street 24/7 HIP-3 Showdown & AI Consensus Oracle */}
        <WallStreetArenaPanel
          overview={wallStreetOverview}
          isStaker={isStaker}
          activeCategory={marketFilter}
          onSelectCategory={handleSelectMarketFilter}
          onCloneBot={handleCloneWallStreetBot}
          onOpenEarnHype={() => {
            if (onNavigateTab) {
              onNavigateTab('vault');
            } else {
              onOpenVault();
            }
          }}
        />

        {/* Section 1.5: Live Play-by-Play Broadcast Ticker */}
        <BroadcastTicker
          battleEvents={battleEvents}
          strategies={scoredStrategies}
          metricsById={metricsById}
          liveRankedIds={liveRankedIds}
          unitMode={unitMode}
          onHighlightGenome={handleHighlightGenome}
          onInspectStrategy={(id) => onSelectGenome(id)}
          nowMs={nowMs}
          mounted={mounted}
          isLoading={isLoading}
        />

        {/* Section 1.75: 8-Market AI Pulse Radar + Plain-English Race Narrator */}
        <div className="flex flex-col gap-3">
          <MarketPulseRadar
            items={filteredMarketPulse}
            activeAsset={activeAsset}
            onSelectAsset={onSelectAsset}
            isStaker={isStaker}
            isLoading={isLoading}
          />

          <div
            role="status"
            aria-live="polite"
            className="flex flex-col items-start gap-2 rounded-xl border border-white/[0.07] bg-[#0B0D12]/90 px-3.5 py-2.5 shadow-[inset_0_1px_0_rgba(245,242,235,0.04)] sm:flex-row sm:items-center sm:gap-2.5"
          >
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[9.5px] leading-none font-semibold tracking-wider uppercase ${
                isReplayModeActive
                  ? 'border-[#F5A623]/45 bg-[#F5A623]/15 text-[#FFD166]'
                  : 'border-[#2EE59D]/30 bg-[#2EE59D]/10 text-[#2EE59D]'
              }`}
            >
              <Radio className="h-2.5 w-2.5 shrink-0" />
              {isReplayModeActive ? 'REPLAY' : 'LIVE CALL'}
            </span>
            <p
              title={raceNarration}
              className="min-w-0 w-full flex-1 text-xs leading-snug text-[#E6E3DC] sm:w-auto sm:truncate"
            >
              {raceNarration}
            </p>
          </div>
        </div>

        {/* Section 2: Hero 2-Column Main Stage (Duel Strip + 3-Mode Broadcast Stage + 3-Tab Battle Rail) */}
        <div ref={stageRef} className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-8">
            <EquityCurveChart
              strategies={filteredStrategies}
              metricsById={metricsById}
              liveRankedIds={filteredLiveRankedIds}
              benchmarkLive={benchmarkLive}
              unitMode={unitMode}
              onChangeUnitMode={setUnitMode}
              stageMode={stageMode}
              onChangeStageMode={setStageMode}
              activeAsset={activeAsset}
              focusAsset={focusAsset}
              onClearFocusAsset={() => setFocusAsset(null)}
              highlightedGenomeId={highlightedGenomeId}
              selectedGenomeId={selectedGenomeId}
              myUserAgentId={myActiveAgent?.item.genome.id ?? null}
              canVerifyOwner={canVerifyOwner}
              isVerifyingOwner={isVerifyingStaker}
              onVerifyOwner={onVerifyStaker}
              onHighlightGenome={handleHighlightGenome}
              onSelectAsset={onSelectAsset}
              onInspectStrategy={(id) => onSelectGenome(id)}
              onShareAgent={handleShareAgent}
              orderbook={orderbook}
              liveMid={mids[activeAsset]}
              mids={mids}
              recentCandles={recentCandles}
              agentBrains={agentBrains}
              liveAnchors={liveAnchors}
              pinnedOverlayBotId={pinnedOverlayBotId}
              onSelectOverlayBotId={setPinnedOverlayBotId}
              marketSnapshots={marketSnapshots}
              replayBarIdx={replayBarIdx}
              onReplayBarIdxChange={setReplayBarIdx}
              soundEnabled={soundEnabled}
              onToggleSound={handleToggleSound}
              epochEndMs={epochEndMs}
              nowMs={nowMs}
              isLoading={isLoading}
            />
          </div>

          <div className="lg:col-span-4">
            <LiveBattleRail
              battleEvents={battleEvents}
              strategies={scoredStrategies}
              metricsById={metricsById}
              liveRankedIds={liveRankedIds}
              unitMode={unitMode}
              signals={ensembleSignals}
              unlocked={arena?.unlocked ?? false}
              focusAsset={focusAsset}
              onToggleFocusAsset={handleToggleFocusAsset}
              highlightedGenomeId={highlightedGenomeId}
              myUserAgentId={myActiveAgent?.item.genome.id ?? null}
              myUserAgentSealed={myActiveIsSealed}
              canVerifyOwner={canVerifyOwner}
              onHighlightGenome={handleHighlightGenome}
              onInspectStrategy={(id) => onSelectGenome(id)}
              onOpenVault={onOpenVault}
              canVerifyStaker={canVerifyStaker}
              isVerifyingStaker={isVerifyingStaker}
              onVerifyStaker={onVerifyStaker}
              mids={mids}
              marketSnapshots={marketSnapshots}
              nowMs={nowMs}
              mounted={mounted}
              isLoading={isLoading}
            />
          </div>
        </div>

        {/* Section 2.5: Zero-Gas 30m Arena Pick'em & Live Spectator Streak */}
        <PickemStrip
          pickem={pickem}
          strategies={scoredStrategies}
          liveRankedIds={liveRankedIds}
          nowMs={nowMs}
          mounted={mounted}
          isLoading={isPickemLoading}
          onInspectStrategy={(id) => onSelectGenome(id)}
          onSharePick={handleSharePick}
          onOpenForge={onOpenForge}
        />

        {/* Section 3: Unified Tabbed Arena Roster (Default: CreatorBid-Style Agent Cards) */}
        <section className="radema-card rounded-2xl p-5 sm:p-6">
          {/* Sub-Tab Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-4">
            <div
              role="tablist"
              aria-label="Arena Roster Views"
              className="flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-xl border border-white/[0.07] bg-[#050608]/85 p-1 sm:inline-flex sm:w-auto"
            >
              {rosterTabs.map((tab) => {
                const isActive = rosterTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    role="tab"
                    aria-selected={isActive}
                    type="button"
                    onClick={() => onSelectRosterTab(tab.id)}
                    className={`relative flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-display text-xs font-medium whitespace-nowrap transition-colors focus:outline-none sm:gap-2 sm:px-3.5 ${
                      isActive ? 'text-[#F5F2EB]' : 'text-[#8F98AD] hover:text-[#F5F2EB]'
                    }`}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="radema-roster-tab"
                        transition={NAV_PILL_SPRING}
                        className="absolute inset-0 rounded-lg border border-[#F5A623]/40 bg-gradient-to-b from-[#F5A623]/20 to-[#F5A623]/[0.08] shadow-[inset_0_1px_0_rgba(255,209,102,0.24)]"
                      />
                    )}
                    <span className="relative z-10 sm:hidden">{tab.mobileLabel}</span>
                    <span className="relative z-10 hidden sm:inline">{tab.label}</span>
                    {tab.badge !== undefined && (
                      <span
                        className={`relative z-10 rounded-full px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                          isActive
                            ? 'bg-[#F5A623]/25 text-[#FFD166]'
                            : 'bg-white/[0.06] text-[#9FA8BE]'
                        }`}
                      >
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onOpenForge}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/35 bg-[#F5A623]/12 px-3 py-1.5 font-display text-xs font-semibold text-[#FFD166] transition-colors hover:border-[#F5A623]/65 hover:bg-[#F5A623]/20"
            >
              Build Agent
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Pinned "Your Agent" Banner (Active in Current Round or Queued for Next Round) */}
          {(myActiveAgent || myQueuedAgent) && (
            <div className="mt-4 flex flex-col gap-3">
              {myActiveAgent && (
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#F5A623]/40 bg-[#F5A623]/[0.08] px-4 py-3.5 shadow-[inset_0_1px_0_rgba(255,209,102,0.2)]">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#F5A623]/45 bg-[#F5A623]/18 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-[#FFD166]">
                      <User className="h-3 w-3" />
                      YOUR AGENT · LIVE
                    </span>
                    <div>
                      <div className="font-display text-sm font-semibold text-[#F5F2EB]">
                        {myActiveAgent.item.genome.name}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-[#C5CCD9]">
                        {myActiveIsSealed ? (
                          <>
                            {myActiveAgent.item.genome.asset}-PERP · Hidden during the 30m round to block copycats — PnL &amp; HYPE rewards unlock at settlement.
                          </>
                        ) : (
                          <>
                            Rank #{myActiveAgent.rank} · {myActiveAgent.item.genome.asset}-PERP ·{' '}
                            {myActiveAgent.item.passedGate ? 'Qualifying for HYPE Pool' : 'Below survival gate'}
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    {myActiveIsSealed ? (
                      <>
                        <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[#F5A623]/45 bg-[#F5A623]/18 px-2.5 py-1 font-mono text-[11px] leading-none font-semibold text-[#FFD166]">
                          <Lock className="h-3 w-3 shrink-0 text-[#F5A623]" />
                          Sealed · Running Live
                        </span>
                        {canVerifyOwner && onVerifyStaker && (
                          <button
                            type="button"
                            disabled={isVerifyingStaker}
                            onClick={onVerifyStaker}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#F5A623]/55 bg-[#F5A623]/18 px-3 py-1.5 font-display text-xs font-semibold text-[#FFD166] transition-all hover:bg-[#F5A623]/30 disabled:opacity-60"
                          >
                            {isVerifyingStaker ? 'Signing…' : 'Reveal My Live PnL'}
                          </button>
                        )}
                      </>
                    ) : (
                      <span
                        className={`font-mono text-base font-semibold tabular-nums ${
                          myActiveReturnPct >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                        }`}
                      >
                        {unitMode === 'usd'
                          ? formatSignedUsd(myActiveDollarPnl, Math.abs(myActiveDollarPnl) >= 100 ? 0 : 2)
                          : formatSignedPct(myActiveReturnPct, 2)}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => onSelectGenome(myActiveAgent.item.genome.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#F5A623]/55 bg-[#F5A623] px-3 py-1.5 font-display text-xs font-semibold text-[#050608] transition-all hover:brightness-105"
                    >
                      Inspect
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {myQueuedAgent && (
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/[0.06] px-4 py-3.5">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#F5A623]/40 bg-[#F5A623]/15 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-[#FFD166]">
                      <Lock className="h-3 w-3" />
                      YOUR AGENT · NEXT ROUND #{myQueuedAgent.epochId}
                    </span>
                    <div>
                      <div className="font-display text-sm font-semibold text-[#F5F2EB]">
                        {myQueuedAgent.name}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-[#C5CCD9]">
                        {myQueuedAgent.asset}-PERP · Stop-Loss {(myQueuedAgent.stopLossBps / 100).toFixed(1)}% ·
                        Cooldown {myQueuedAgent.cooldownBars} min
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.08] bg-[#050608]/80 px-2.5 py-1 font-mono text-xs leading-none tabular-nums text-[#FFD166]">
                      <Clock className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                      Starts in {countdownLabel}
                    </span>
                    {rosterTab !== 'queue' && (
                      <button
                        type="button"
                        onClick={() => onSelectRosterTab('queue')}
                        className="rounded-lg border border-[#F5A623]/40 bg-[#F5A623]/12 px-3 py-1.5 font-display text-xs font-semibold text-[#FFD166] transition-colors hover:bg-[#F5A623]/22"
                      >
                        View Queue
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Active Roster Sub-Tab Panel */}
          <div className="mt-5">
            {rosterTab === 'cards' && (
              <AgentBentoGrid
                strategies={filteredStrategies}
                metricsById={metricsById}
                liveRankedIds={filteredLiveRankedIds}
                unitMode={unitMode}
                selectedGenomeId={selectedGenomeId}
                highlightedGenomeId={highlightedGenomeId}
                onHighlightGenome={handleHighlightGenome}
                onInspectStrategy={(id) => onSelectGenome(id)}
                onCloneAgent={onCloneAgent}
                onShareAgent={handleShareAgent}
                pickem={pickem}
                pickingStrategyId={pickingStrategyId}
                onPickAgent={onPickAgent}
                isLoading={isLoading}
              />
            )}

            {rosterTab === 'users' && (
              <LeaderboardTable
                strategies={filteredStrategies}
                metricsById={metricsById}
                liveRankedIds={filteredLiveRankedIds}
                unitMode={unitMode}
                selectedGenomeId={selectedGenomeId}
                highlightedGenomeId={highlightedGenomeId}
                onHighlightGenome={handleHighlightGenome}
                onInspectStrategy={(id) => onSelectGenome(id)}
                originFilter="user"
                onOpenForge={onOpenForge}
                isLoading={isLoading}
              />
            )}

            {rosterTab === 'table' && (
              <LeaderboardTable
                strategies={filteredStrategies}
                metricsById={metricsById}
                liveRankedIds={filteredLiveRankedIds}
                unitMode={unitMode}
                selectedGenomeId={selectedGenomeId}
                highlightedGenomeId={highlightedGenomeId}
                onHighlightGenome={handleHighlightGenome}
                onInspectStrategy={(id) => onSelectGenome(id)}
                originFilter="all"
                onOpenForge={onOpenForge}
                isLoading={isLoading}
              />
            )}

            {rosterTab === 'queue' && (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-xs text-[#9FA8BE]">
                      Committed user agents sealed on-chain for{' '}
                      <span className="font-mono font-semibold text-[#F5F2EB]">
                        Round #{nextEpochId}
                      </span>
                      . Formulas remain private until the round finishes.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/30 bg-[#F5A623]/10 px-2.5 py-1.5 font-mono text-[11px] leading-none tabular-nums text-[#FFD166]">
                      <Clock className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                      Starts in {countdownLabel}
                    </span>
                    <button
                      type="button"
                      onClick={onOpenForge}
                      className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-3.5 py-1.5 font-display text-xs font-semibold text-[#050608] transition-all hover:brightness-105"
                    >
                      Enter Next Round
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {queuedStrategies.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-white/[0.07] bg-[#050608]/65 px-6 py-12 text-center">
                    <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[#F5A623]/30 bg-[#F5A623]/12 text-[#F5A623]">
                      <Sparkles className="h-5 w-5" />
                    </div>
                    <h3 className="mt-4 font-display text-base font-semibold text-[#F5F2EB]">
                      Round #{nextEpochId} Queue Is Open
                    </h3>
                    <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#9FA8BE]">
                      Be the first strategist locked into Round #{nextEpochId}. Your strategy hash is sealed on-chain before markets move, so nobody can copy your formula mid-round.
                    </p>
                    <button
                      type="button"
                      onClick={onOpenForge}
                      className="mt-5 inline-flex items-center gap-2 rounded-xl border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-4 py-2.5 font-display text-xs font-semibold text-[#050608] shadow-[0_8px_22px_-8px_rgba(245,166,35,0.65)] transition-all hover:brightness-105"
                    >
                      Enter Next Round
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {queuedStrategies.map((entry) => {
                      const isMine =
                        mounted &&
                        address &&
                        entry.wallet.toLowerCase() === address.toLowerCase();
                      return (
                        <div
                          key={entry.id}
                          className={`rounded-xl border p-4 transition-colors ${
                            isMine
                              ? 'border-[#F5A623]/45 bg-[#F5A623]/[0.07]'
                              : 'border-white/[0.08] bg-[#050608]/75'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#F5A623]/35 bg-[#F5A623]/12 px-2.5 py-0.5 font-mono text-[10px] leading-none font-semibold text-[#FFD166]">
                              <Lock className="h-2.5 w-2.5 shrink-0" />
                              {entry.epochId === nextEpochId
                                ? `LOCKED ON-CHAIN · Starts in ${countdownLabel}`
                                : `LOCKED ON-CHAIN · Round #${entry.epochId}`}
                            </span>
                            <span className="rounded-md border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#F5F2EB]">
                              {entry.asset}-PERP
                            </span>
                          </div>

                          <div className="mt-3 flex items-baseline justify-between gap-2">
                            <h4 className="truncate font-display text-sm font-semibold text-[#F5F2EB]">
                              {entry.name}
                            </h4>
                            <span className="shrink-0 font-mono text-[11px] text-[#9FA8BE]">
                              {truncateAddress(entry.wallet)}
                            </span>
                          </div>

                          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5 font-mono text-[11px] text-[#8F98AD]">
                            <div className="flex items-center gap-3 tabular-nums">
                              <span>
                                Stop-Loss{' '}
                                <strong className="text-[#F5F2EB]">
                                  {(entry.stopLossBps / 100).toFixed(1)}%
                                </strong>
                              </span>
                              <span>
                                Cooldown{' '}
                                <strong className="text-[#F5F2EB]">
                                  {entry.cooldownBars} min
                                </strong>
                              </span>
                            </div>
                            <span
                              title={entry.commitmentHash}
                              className="tabular-nums text-[10px] text-[#9FA8BE]"
                            >
                              {truncateHash(entry.commitmentHash, 8, 6)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {rosterTab === 'hof' && (
              <HallOfFamePanel
                data={hallOfFameQuery.data}
                isLoading={hallOfFameQuery.isLoading}
                isError={hallOfFameQuery.isError}
                onRetry={() => void hallOfFameQuery.refetch()}
                onCloneAgent={onCloneAgent}
                onShareChampion={handleShareChampion}
                onSwitchToCards={() => onSelectRosterTab('cards')}
              />
            )}

            {rosterTab === 'tree' && (
              <PhyloTreePanel
                embedded
                nodes={lineageNodes}
                edges={lineageEdges}
                scoredStrategies={scoredStrategies}
                selectedGenomeId={selectedGenomeId}
                onSelectGenome={onSelectGenome}
                isLoading={isLoading}
              />
            )}

            {rosterTab === 'grid' && (
              <MapElitesGrid
                embedded
                archive={arena?.archive}
                selectedGenomeId={selectedGenomeId}
                onSelectGenome={(id) => onSelectGenome(id)}
                isLoading={isLoading}
              />
            )}
          </div>
        </section>
      </motion.div>

      {/* Blurred-Glass Slide-Over Agent Inspector Drawer */}
      <GenomeInspectorDrawer
        selectedGenomeId={selectedGenomeId}
        onClose={() => onSelectGenome(null)}
        onSelectGenome={(id) => onSelectGenome(id)}
        nodes={lineageNodes}
        edges={lineageEdges}
        scoredStrategies={scoredStrategies}
        agentBrains={agentBrains}
        metricsById={metricsById}
        unitMode={unitMode}
        onViewLiveCandles={handleViewLiveCandles}
        onCloneAgent={(template) => {
          onSelectGenome(null);
          onCloneAgent(template);
        }}
      />

      {/* Verified Obsidian Flex Card Modal (Public Protocol Agents & Settled Champions) */}
      <ShareFlexModal
        open={shareAgent !== null}
        onClose={() => setShareAgent(null)}
        title={
          shareAgent
            ? shareAgent.settledEpochId
              ? `Share ${shareAgent.name} (Round #${shareAgent.settledEpochId})`
              : shareAgent.pickEpochId
                ? `Share Round #${shareAgent.pickEpochId} Pick`
                : `Share ${shareAgent.name}`
            : 'Share Agent Flex Card'
        }
        subtitle={
          shareAgent
            ? shareAgent.settledEpochId
              ? `${shareAgent.id} · ${shareAgent.asset}-PERP · ${formatSignedPct(shareAgent.returnPct, 2)} compounded OOS`
              : shareAgent.pickEpochId
                ? `${shareAgent.name} · ${shareAgent.asset}-PERP · Round #${shareAgent.pickEpochId} Pick'em`
                : `${shareAgent.id} · ${shareAgent.asset}-PERP · ${formatSignedPct(shareAgent.returnPct, 2)} live`
            : undefined
        }
        cardImageUrl={buildOgCardImagePath({
          agentId: shareAgent?.id,
          epochId: shareAgent?.settledEpochId,
        })}
        sharePath={
          shareAgent?.settledEpochId
            ? buildFlexShareUrl('', {
                cloneAgentId: shareAgent.id,
                epochId: shareAgent.settledEpochId,
              })
            : shareAgent?.pickEpochId
              ? buildFlexShareUrl('', { agentId: shareAgent.id })
              : buildFlexShareUrl('', { cloneAgentId: shareAgent?.id })
        }
        shareText={
          shareAgent
            ? shareAgent.settledEpochId
              ? `${shareAgent.name} (${shareAgent.asset}-PERP) is ${formatSignedPct(shareAgent.returnPct, 2)} compounded OOS in the RADEMA Hall of Fame. Think you can beat this settled champion?`
              : shareAgent.pickEpochId
                ? `I called ${shareAgent.name} (${shareAgent.asset}-PERP) for Round #${shareAgent.pickEpochId} on RADEMA — live out-of-sample on HyperCore 1m. Beat my pick:`
                : `${shareAgent.name} (${shareAgent.asset}-PERP) is ${formatSignedPct(shareAgent.returnPct, 2)} live on RADEMA. Think you can beat this autonomous agent?`
            : 'Beat the live autonomous agents on RADEMA.'
        }
        downloadFilename={
          shareAgent
            ? shareAgent.settledEpochId
              ? `radema-hof-r${shareAgent.settledEpochId}-${shareAgent.id.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}.png`
              : shareAgent.pickEpochId
                ? `radema-pick-r${shareAgent.pickEpochId}-${shareAgent.id.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}.png`
                : `radema-${shareAgent.id.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}.png`
            : 'radema-agent-card.png'
        }
        copyLinkLabel={shareAgent?.pickEpochId ? 'Copy Pick Link' : 'Copy Beat-Me Link'}
      />
    </>
  );
}
