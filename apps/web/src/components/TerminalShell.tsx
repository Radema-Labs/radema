'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccount, useSignMessage } from 'wagmi';
import { formatEther } from 'viem';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, ArrowRight, ArrowUpRight, Copy, RefreshCw, ShieldCheck, Zap } from 'lucide-react';
import { GENESIS_GENOMES, type AssetSymbol } from '@radema/engine';
import {
  REDACTED_USER_DSL,
  type ArenaApiResponse,
  type ArenaRosterTab,
  type CloneTemplate,
  type PickemApiResponse,
  type TerminalDeepLink,
  type TerminalTab,
  type VaultApiResponse,
} from '@/lib/api-types';
import type { EpochProofSnapshot } from '@/lib/repo/types';
import { useHyperCoreStream } from '@/lib/hooks/useHyperCoreStream';
import { useLiveArenaMetrics } from '@/lib/hooks/useLiveArenaMetrics';
import { VIEW_VARIANTS } from '@/lib/motion';
import { formatCountdown, formatHypeWei, formatUsdValue } from '@/lib/format';
import { computeGlobalPassiveHypePerHour } from '@/lib/vault-yield';
import { getMontraBuyUrl } from '@/lib/chains';
import { TelemetryRibbon } from '@/components/TelemetryRibbon';
import { HowItWorksModal } from '@/components/HowItWorksModal';
import {
  RoadmapChangelogModal,
  type RoadmapModalTab,
} from '@/components/RoadmapChangelogModal';
import { useTxToast } from '@/components/TxToastProvider';
import { ArenaView } from '@/components/arena/ArenaView';
import { StrategyForgeView } from '@/components/forge/StrategyForgeView';
import { VaultYieldView } from '@/components/vault/VaultYieldView';
import { VerificationProofsView } from '@/components/proofs/VerificationProofsView';

export type { ArenaApiResponse, ArenaRosterTab, CloneTemplate, TerminalTab, VaultApiResponse };

export interface TerminalSlotContext {
  arena: ArenaApiResponse | undefined;
  vault: VaultApiResponse | undefined;
  isArenaLoading: boolean;
  isVaultLoading: boolean;
  activeAsset: AssetSymbol;
  onSelectAsset: (asset: AssetSymbol) => void;
  onNavigateTab: (tab: TerminalTab) => void;
  onOpenNextRound: () => void;
  cloneTemplate: CloneTemplate | null;
  onClearCloneTemplate: () => void;
  refreshAll: () => void;
}

export interface TerminalShellProps {
  initialTab?: TerminalTab;
  initialDeepLink?: TerminalDeepLink;
  renderForgeView?: (ctx: TerminalSlotContext) => ReactNode;
  renderVaultView?: (ctx: TerminalSlotContext) => ReactNode;
  renderProofsView?: (ctx: TerminalSlotContext) => ReactNode;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    target.isContentEditable
  );
}

export function TerminalShell({
  initialTab = 'arena',
  initialDeepLink,
  renderForgeView,
  renderVaultView,
  renderProofsView,
}: TerminalShellProps) {
  const [activeTab, setActiveTab] = useState<TerminalTab>(() => {
    if (initialDeepLink?.epochId && !initialDeepLink.cloneAgentId && !initialDeepLink.agentId) {
      return 'proofs';
    }
    if (initialDeepLink?.tab && !initialDeepLink.cloneAgentId && !initialDeepLink.agentId) {
      return initialDeepLink.tab;
    }
    return initialTab;
  });
  const [activeAsset, setActiveAsset] = useState<AssetSymbol>('HYPE');
  const [selectedGenomeId, setSelectedGenomeId] = useState<string | null>(null);
  const [arenaRosterTab, setArenaRosterTab] = useState<ArenaRosterTab>('cards');
  const [cloneTemplate, setCloneTemplate] = useState<CloneTemplate | null>(null);
  const [isHowItWorksOpen, setIsHowItWorksOpen] = useState<boolean>(false);
  const [roadmapModalState, setRoadmapModalState] = useState<{
    open: boolean;
    tab: RoadmapModalTab;
  }>({ open: false, tab: 'roadmap' });
  const [isVerifyingStaker, setIsVerifyingStaker] = useState<boolean>(false);
  const [pickingStrategyId, setPickingStrategyId] = useState<string | null>(null);
  const [mounted, setMounted] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const loggingOutRef = useRef<boolean>(false);
  const deepLinkAppliedRef = useRef<boolean>(false);

  const queryClient = useQueryClient();
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const { pushToast } = useTxToast();
  const stream = useHyperCoreStream(activeAsset);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (activeTab !== 'arena') return;
    setNowMs(Date.now());
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [activeTab]);

  const arenaQuery = useQuery<ArenaApiResponse>({
    queryKey: ['radema-arena', address ?? 'public'],
    queryFn: () => fetchJson<ArenaApiResponse>('/api/arena'),
    refetchInterval: 30_000,
  });

  const vaultQuery = useQuery<VaultApiResponse>({
    queryKey: ['radema-vault', address ?? 'public'],
    queryFn: () =>
      fetchJson<VaultApiResponse>(
        address ? `/api/vault?wallet=${encodeURIComponent(address)}` : '/api/vault',
      ),
    refetchInterval: 15_000,
  });

  const pickemQueryKey = useMemo(
    () => [
      'radema-pickem',
      address ?? 'public',
      arenaQuery.data?.sessionWallet ?? 'anon',
    ],
    [address, arenaQuery.data?.sessionWallet],
  );

  const pickemQuery = useQuery<PickemApiResponse>({
    queryKey: pickemQueryKey,
    queryFn: () => fetchJson<PickemApiResponse>('/api/pickem'),
    refetchInterval: 30_000,
  });

  const refreshAll = useCallback(() => {
    void arenaQuery.refetch();
    void vaultQuery.refetch();
    void pickemQuery.refetch();
    void queryClient.invalidateQueries({ queryKey: ['radema-hall-of-fame'] });
  }, [arenaQuery, pickemQuery, queryClient, vaultQuery]);

  // Clear verified staker session cookie cleanly when wallet disconnects or switches address.
  useEffect(() => {
    const sessionWallet = arenaQuery.data?.sessionWallet;
    if (!sessionWallet) return;
    const mismatch = !address || sessionWallet.toLowerCase() !== address.toLowerCase();
    if (!mismatch || loggingOutRef.current) return;

    loggingOutRef.current = true;
    void fetch('/api/auth/logout', { method: 'POST' })
      .catch(() => undefined)
      .finally(() => {
        loggingOutRef.current = false;
        void arenaQuery.refetch();
        void pickemQuery.refetch();
      });
  }, [address, arenaQuery, pickemQuery]);

  const handleVerifyStaker = useCallback(async () => {
    if (!address || isVerifyingStaker) return;
    setIsVerifyingStaker(true);
    try {
      const nonceRes = await fetch('/api/auth/nonce', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wallet: address }),
      });
      const nonceData = (await nonceRes.json().catch(() => ({}))) as {
        message?: string;
        nonceToken?: string;
        error?: string;
      };
      if (!nonceRes.ok || !nonceData.message || !nonceData.nonceToken) {
        throw new Error(nonceData.error ?? 'Failed to initialize staker challenge');
      }

      const signature = await signMessageAsync({ message: nonceData.message });

      const verifyRes = await fetch('/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          wallet: address,
          nonceToken: nonceData.nonceToken,
          signature,
        }),
      });
      const verifyData = (await verifyRes.json().catch(() => ({}))) as {
        ok?: boolean;
        unlocked?: boolean;
        error?: string;
      };
      if (!verifyRes.ok || !verifyData.ok) {
        throw new Error(verifyData.error ?? 'Signature verification failed');
      }

      await arenaQuery.refetch();
      void pickemQuery.refetch();
      pushToast({
        status: 'confirmed',
        title: verifyData.unlocked ? 'Wallet & Staker Verified' : 'Wallet Verified',
        description: verifyData.unlocked
          ? 'Your private live agent telemetry and exact AI signal weights are now active.'
          : 'Private live view for your own agents is active. Stake 10,000+ $RDMA to also unlock exact AI signal weights.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 140) : 'Verification cancelled';
      pushToast({
        status: 'error',
        title: 'Staker Verification Failed',
        description: msg,
      });
    } finally {
      setIsVerifyingStaker(false);
    }
  }, [address, arenaQuery, isVerifyingStaker, pickemQuery, pushToast, signMessageAsync]);

  const pickingRef = useRef<boolean>(false);
  const pickemBoundaryRefetchRef = useRef<string | null>(null);

  useEffect(() => {
    const win = pickemQuery.data?.window;
    if (!pickemQuery.data?.ready || !win || !win.isOpen) return;
    if (nowMs < win.locksAtMs) return;
    const key = `${win.targetEpochId}:${win.locksAtMs}`;
    if (pickemBoundaryRefetchRef.current === key) return;
    pickemBoundaryRefetchRef.current = key;
    void pickemQuery.refetch();
  }, [nowMs, pickemQuery]);

  const handlePickAgent = useCallback(
    async (strategyId: string) => {
      if (pickingRef.current) return;
      pickingRef.current = true;
      setPickingStrategyId(strategyId);
      try {
        const targetEpochId = pickemQuery.data?.window?.targetEpochId;
        const res = await fetch('/api/pickem', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            strategyId,
            ...(targetEpochId ? { epochId: targetEpochId } : {}),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as Partial<PickemApiResponse> & {
          error?: string;
        };
        if (!res.ok) {
          void queryClient.invalidateQueries({ queryKey: ['radema-pickem'] });
          throw new Error(data.error ?? `Unable to lock pick (HTTP ${res.status})`);
        }
        queryClient.setQueryData<PickemApiResponse>(pickemQueryKey, data as PickemApiResponse);
        void queryClient.invalidateQueries({ queryKey: ['radema-pickem'] });
        const picked = data.targetRoundPick ?? data.activeRoundPick;
        pushToast({
          status: 'confirmed',
          title: 'Pick Locked · Zero Gas',
          description: picked
            ? `Locked ${picked.strategyName} for Round #${picked.epochId}. Top-3 builds streak, #1 scores Bullseye.`
            : 'Your zero-gas round pick is locked.',
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message.slice(0, 140) : 'Pick submission failed';
        pushToast({
          status: 'error',
          title: 'Pick Not Locked',
          description: msg,
        });
      } finally {
        pickingRef.current = false;
        setPickingStrategyId(null);
      }
    },
    [pickemQuery.data?.window?.targetEpochId, pickemQueryKey, pushToast, queryClient],
  );

  const handleOpenNextRound = useCallback(() => {
    setArenaRosterTab('queue');
    setActiveTab('arena');
  }, []);

  const handleCloneAgent = useCallback((template: CloneTemplate) => {
    setCloneTemplate({ ...template, autoPreview: true });
    setActiveAsset(template.asset);
    setActiveTab('forge');
  }, []);

  // One-shot deep-link hydration (?clone=, ?agent=, ?epoch=, ?tab=).
  // Strictly enforces privacy: never clones or focuses unsettled mid-epoch origin === 'user' agents.
  useEffect(() => {
    if (!initialDeepLink || deepLinkAppliedRef.current) return;

    const { cloneAgentId, agentId, epochId, tab } = initialDeepLink;

    if (cloneAgentId) {
      if (!epochId && !arenaQuery.data && !arenaQuery.isError) return;
      deepLinkAppliedRef.current = true;
      let cancelled = false;
      let completed = false;
      const controller = new AbortController();

      const applyClone = async () => {
        if (epochId) {
          try {
            const res = await fetch(`/api/epochs/${epochId}/proof`, {
              cache: 'no-store',
              signal: controller.signal,
            });
            if (res.ok) {
              const proof = (await res.json()) as EpochProofSnapshot;
              if (!cancelled && proof.status !== 'PENDING') {
                const settled = proof.strategies.find(
                  (s) => s.id === cloneAgentId && s.canonicalDSL.trim().length > 0,
                );
                if (settled) {
                  completed = true;
                  setCloneTemplate({
                    sourceName: settled.id,
                    asset: settled.asset,
                    dsl: settled.canonicalDSL,
                    stopLossBps: settled.stopLossBps,
                    cooldownBars: settled.cooldownBars,
                    autoPreview: true,
                  });
                  setActiveAsset(settled.asset);
                  setActiveTab('forge');
                  return;
                }
              }
            }
          } catch {
            if (cancelled) return;
            // Fall through to public live arena & Genesis lookup
          }
        }

        if (cancelled) return;
        const liveMatch = (arenaQuery.data?.scoredStrategies ?? []).find(
          (s) =>
            s.genome.id === cloneAgentId &&
            s.genome.origin !== 'user' &&
            s.genome.dsl.trim().length > 0 &&
            s.genome.dsl !== REDACTED_USER_DSL,
        );
        if (liveMatch) {
          completed = true;
          setCloneTemplate({
            sourceName: liveMatch.genome.name,
            asset: liveMatch.genome.asset,
            dsl: liveMatch.genome.dsl,
            stopLossBps: liveMatch.genome.stopLossBps,
            cooldownBars: liveMatch.genome.cooldownBars,
            autoPreview: true,
          });
          setActiveAsset(liveMatch.genome.asset);
          setActiveTab('forge');
          return;
        }

        const genesisMatch = GENESIS_GENOMES.find((g) => g.id === cloneAgentId);
        if (genesisMatch) {
          completed = true;
          setCloneTemplate({
            sourceName: genesisMatch.name,
            asset: genesisMatch.asset,
            dsl: genesisMatch.dsl,
            stopLossBps: genesisMatch.stopLossBps,
            cooldownBars: genesisMatch.cooldownBars,
            autoPreview: true,
          });
          setActiveAsset(genesisMatch.asset);
          setActiveTab('forge');
          return;
        }

        completed = true;
      };

      void applyClone();
      return () => {
        cancelled = true;
        controller.abort();
        // Allow re-run if an unrelated arenaQuery update or StrictMode remount interrupted the proof fetch.
        if (!completed) {
          deepLinkAppliedRef.current = false;
        }
      };
    }

    if (agentId) {
      if (epochId) {
        deepLinkAppliedRef.current = true;
        setActiveTab('proofs');
        return;
      }
      if (!arenaQuery.data) return;
      deepLinkAppliedRef.current = true;
      const liveMatch = arenaQuery.data.scoredStrategies.find(
        (s) =>
          s.genome.id === agentId &&
          s.genome.origin !== 'user' &&
          s.genome.dsl.trim().length > 0 &&
          s.genome.dsl !== REDACTED_USER_DSL,
      );
      if (liveMatch) {
        setActiveAsset(liveMatch.genome.asset);
        setSelectedGenomeId(liveMatch.genome.id);
        setActiveTab('arena');
      }
      return;
    }

    deepLinkAppliedRef.current = true;
    if (epochId) {
      setActiveTab('proofs');
    } else if (tab) {
      setActiveTab(tab);
    }
  }, [arenaQuery.data, arenaQuery.isError, initialDeepLink]);

  const handleClearCloneTemplate = useCallback(() => {
    setCloneTemplate(null);
  }, []);

  // Keyboard shortcuts: 1-4 switch views, Esc closes modal or Inspector Drawer
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (roadmapModalState.open) {
          setRoadmapModalState((prev) => ({ ...prev, open: false }));
        } else if (isHowItWorksOpen) {
          setIsHowItWorksOpen(false);
        } else {
          setSelectedGenomeId(null);
        }
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;

      if (event.key === '1') setActiveTab('arena');
      else if (event.key === '2') setActiveTab('forge');
      else if (event.key === '3') setActiveTab('vault');
      else if (event.key === '4') setActiveTab('proofs');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isHowItWorksOpen, roadmapModalState.open]);

  const arena = arenaQuery.data;
  const vault = vaultQuery.data;

  const currentEpochId = vault?.configured
    ? vault.currentEpochId
    : (arena?.currentEpochId ?? 0);

  const epochEndMs =
    vault && vault.configured && vault.epochEndSec > 0
      ? vault.epochEndSec * 1000
      : arena?.epochEndMs ?? null;

  const countdownLabel =
    mounted && epochEndMs !== null && epochEndMs > 0
      ? epochEndMs - nowMs <= 0
        ? 'Settling…'
        : formatCountdown(epochEndMs - nowMs)
      : '--:--:--';

  const liveMetrics = useLiveArenaMetrics(arena, stream.mids);
  const { liveRankedIds: shellLiveRankedIds } = liveMetrics;

  // Strictly filter out origin === 'user' and redacted DSLs so public 1-click clone never leaks user strategies.
  const topPublicAgent = useMemo(() => {
    const publicList = (arena?.scoredStrategies ?? []).filter(
      (s) =>
        s.genome.origin !== 'user' &&
        s.genome.dsl.trim().length > 0 &&
        s.genome.dsl !== REDACTED_USER_DSL,
    );
    if (publicList.length === 0) return null;
    const byId = new Map(publicList.map((s) => [s.genome.id, s]));
    for (const id of shellLiveRankedIds) {
      const match = byId.get(id);
      if (match) return match;
    }
    return publicList[0] ?? null;
  }, [arena?.scoredStrategies, shellLiveRankedIds]);

  const hypeSnapshot = useMemo(
    () => (arena?.marketSnapshots ?? []).find((s) => s.asset === 'HYPE') ?? null,
    [arena?.marketSnapshots],
  );

  const liveHypePriceUsd = useMemo(() => {
    const mid = stream.mids.HYPE?.price;
    if (typeof mid === 'number' && Number.isFinite(mid) && mid > 0) return mid;
    const snap = hypeSnapshot?.lastPrice;
    if (typeof snap === 'number' && Number.isFinite(snap) && snap > 0) return snap;
    return null;
  }, [hypeSnapshot?.lastPrice, stream.mids.HYPE?.price]);

  const vaultBalanceUsd = useMemo(() => {
    if (!vault?.configured || liveHypePriceUsd === null) return null;
    try {
      const hype = Number(formatEther(BigInt(vault.vaultBalanceWei || '0')));
      if (!Number.isFinite(hype) || hype <= 0) return null;
      return hype * liveHypePriceUsd;
    } catch {
      return null;
    }
  }, [liveHypePriceUsd, vault?.configured, vault?.vaultBalanceWei]);

  const nowSec = Math.floor(nowMs / 1000);
  const livePassiveHypePerHour = useMemo(() => {
    if (!vault?.configured || !mounted) return 0;
    try {
      const rateScaled = BigInt(vault.passiveStream?.rewardRateScaled || '0');
      const periodFinishSec = vault.passiveStream?.streamPeriodFinishSec ?? 0;
      return computeGlobalPassiveHypePerHour(rateScaled, periodFinishSec, nowSec);
    } catch {
      return 0;
    }
  }, [
    mounted,
    nowSec,
    vault?.configured,
    vault?.passiveStream?.rewardRateScaled,
    vault?.passiveStream?.streamPeriodFinishSec,
  ]);

  const passiveUsdPerDay =
    livePassiveHypePerHour > 0 && liveHypePriceUsd !== null
      ? livePassiveHypePerHour * 24 * liveHypePriceUsd
      : null;

  const ewmrWei = useMemo(() => {
    if (!vault?.configured) return '0';
    if (vault.ewmrReleasableWei !== undefined) return vault.ewmrReleasableWei;
    try {
      const reserve = BigInt(vault.availableReserveWei || '0');
      return ((reserve * 1_000n) / 10_000n).toString();
    } catch {
      return '0';
    }
  }, [vault?.availableReserveWei, vault?.configured, vault?.ewmrReleasableWei]);

  const unclaimedAllocatedWei = useMemo(() => {
    if (!vault?.configured) return 0n;
    try {
      return BigInt(vault.totalUnclaimedAllocatedWei || '0');
    } catch {
      return 0n;
    }
  }, [vault?.configured, vault?.totalUnclaimedAllocatedWei]);

  const isStaker = useMemo(() => {
    if (!mounted || !address) return false;
    try {
      return BigInt(vault?.user?.stakedBalanceWei || '0') > 0n;
    } catch {
      return false;
    }
  }, [address, mounted, vault?.user?.stakedBalanceWei]);

  const canVerifyStaker = Boolean(
    mounted && address && vault?.user?.unlocked && !arena?.unlocked,
  );

  const isApiStale =
    arenaQuery.isError ||
    vaultQuery.isError ||
    arena?.marketStatus === 'STALE';

  const montraBuyUrl = useMemo(
    () => getMontraBuyUrl(vault?.rdmaTokenAddress),
    [vault?.rdmaTokenAddress],
  );

  const hasClaimableRewards = useMemo(() => {
    try {
      return BigInt(vault?.user?.earnedPassiveWei || '0') > 0n;
    } catch {
      return false;
    }
  }, [vault?.user?.earnedPassiveWei]);

  const slotContext = useMemo<TerminalSlotContext>(
    () => ({
      arena,
      vault,
      isArenaLoading: arenaQuery.isLoading,
      isVaultLoading: vaultQuery.isLoading,
      activeAsset,
      onSelectAsset: setActiveAsset,
      onNavigateTab: setActiveTab,
      onOpenNextRound: handleOpenNextRound,
      cloneTemplate,
      onClearCloneTemplate: handleClearCloneTemplate,
      refreshAll,
    }),
    [
      activeAsset,
      arena,
      arenaQuery.isLoading,
      cloneTemplate,
      handleClearCloneTemplate,
      handleOpenNextRound,
      refreshAll,
      vault,
      vaultQuery.isLoading,
    ],
  );

  return (
    <div className="relative z-10 flex min-h-screen flex-col">
      {/* Sticky Single-Row Smoked-Glass Navigation Header */}
      <TelemetryRibbon
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onLogoClick={() => setActiveTab('arena')}
        onOpenHowItWorks={() => setIsHowItWorksOpen(true)}
        onOpenRoadmap={() => setRoadmapModalState({ open: true, tab: 'roadmap' })}
        wsStatus={stream.status}
        wsRetryExhausted={stream.retryExhausted}
        onWsRetry={stream.retry}
        hypeMid={stream.mids.HYPE}
        marketSnapshots={arena?.marketSnapshots ?? []}
        isApiStale={isApiStale}
        hasClaimableRewards={hasClaimableRewards}
        montraBuyUrl={montraBuyUrl}
      />

      <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-6 px-4 pt-6 pb-16 sm:px-6 lg:px-8">
        {/* Subtle Upstream Warning Only When Actually Stale */}
        {isApiStale && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FF4D6D]/30 bg-[#FF4D6D]/[0.08] px-4 py-2.5 text-xs text-[#FF4D6D]">
            <span className="inline-flex items-center gap-2 font-mono">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              Market feed temporarily stale — displaying last verified live snapshot.
            </span>
            <button
              type="button"
              onClick={refreshAll}
              disabled={arenaQuery.isFetching || vaultQuery.isFetching}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#FF4D6D]/35 bg-[#FF4D6D]/10 px-2.5 py-1 font-mono text-[11px] text-[#F5F2EB] transition-colors hover:bg-[#FF4D6D]/20 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3 w-3 ${
                  arenaQuery.isFetching || vaultQuery.isFetching ? 'animate-spin' : ''
                }`}
              />
              Refresh
            </button>
          </div>
        )}

        {/* Compact Obsidian-Amber Live Command Hero (Arena Tab Only) */}
        {activeTab === 'arena' && (
          <section className="relative overflow-hidden rounded-2xl border border-[#F5A623]/25 bg-[#050608] shadow-[inset_0_1px_0_rgba(255,209,102,0.12),0_26px_64px_-32px_rgba(0,0,0,0.95)]">
            <img
              src="/brand/banner.jpg"
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-50"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'linear-gradient(125deg, rgba(5,6,8,0.88) 0%, rgba(5,6,8,0.72) 52%, rgba(5,6,8,0.94) 100%)',
              }}
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'radial-gradient(ellipse 60% 55% at 15% 0%, rgba(245,166,35,0.14) 0%, rgba(5,6,8,0) 70%)',
              }}
            />

            <div className="relative z-10 flex flex-col gap-4 p-4 sm:p-5">
              {/* Top Header Row: Brand Thesis + 3 High-Contrast CTAs */}
              <div className="flex flex-col gap-3.5 lg:flex-row lg:items-center lg:justify-between">
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => setActiveTab('proofs')}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#2EE59D]/30 bg-[#050608]/75 px-2.5 py-1 font-mono text-[10px] leading-none font-semibold tracking-wider text-[#2EE59D] uppercase transition-colors hover:border-[#2EE59D]/60 hover:bg-[#2EE59D]/10"
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#2EE59D] shadow-[0_0_8px_rgba(46,229,157,0.9)]" />
                    ELYSIUM MAINNET ·{' '}
                    {vault?.configured ? `${vault.lastFinalizedEpoch} ROUNDS VERIFIED` : 'LIVE ARENA'}
                  </button>

                  <h1 className="mt-2 font-display text-lg leading-tight font-semibold tracking-tight text-[#F5F2EB] sm:text-xl lg:text-[22px]">
                    AI Bots Race Every 30m. 70% of $RDMA Fees Pay Native HYPE.
                  </h1>
                  <p className="mt-1 text-xs leading-relaxed text-[#9FA8BE]">
                    <span className="font-medium text-[#FFD166]">Crypto + Wall Street 24/7 (NVDA · TSLA · S&amp;P 500 · Oil)</span>{' '}
                    · Zero lockup passive HYPE stream + zero-risk AI arena (0% protocol cut).
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
                  <button
                    type="button"
                    onClick={() => setActiveTab('vault')}
                    className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#F5A623]/65 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-3.5 py-2 font-display text-xs font-semibold text-[#050608] shadow-[0_8px_22px_-8px_rgba(245,166,35,0.75)] transition-all hover:brightness-105"
                  >
                    <Zap className="h-3.5 w-3.5 shrink-0" />
                    Stake $RDMA · Earn HYPE
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (
                        topPublicAgent &&
                        topPublicAgent.genome.origin !== 'user' &&
                        topPublicAgent.genome.dsl !== REDACTED_USER_DSL
                      ) {
                        handleCloneAgent({
                          sourceName: topPublicAgent.genome.name,
                          asset: topPublicAgent.genome.asset,
                          dsl: topPublicAgent.genome.dsl,
                          stopLossBps: topPublicAgent.genome.stopLossBps,
                          cooldownBars: topPublicAgent.genome.cooldownBars,
                          autoPreview: true,
                        });
                      } else {
                        setActiveTab('forge');
                      }
                    }}
                    className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#2EE59D]/40 bg-[#0B0D12]/80 px-3.5 py-2 font-display text-xs font-semibold text-[#2EE59D] backdrop-blur-sm transition-colors hover:border-[#2EE59D]/75 hover:bg-[#2EE59D]/12"
                  >
                    <Copy className="h-3.5 w-3.5 shrink-0" />
                    Clone #1 Bot &amp; Enter Free
                  </button>

                  <a
                    href={montraBuyUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-white/[0.12] bg-[#0B0D12]/70 px-3 py-2 font-display text-xs font-medium text-[#F5F2EB] transition-colors hover:border-[#F5A623]/50 hover:text-[#FFD166]"
                  >
                    Buy $RDMA
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                  </a>
                </div>
              </div>

              {/* Bottom 4-Tile Live Money Strip */}
              <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
                {/* Tile 1: Live HYPE Vault */}
                <div className="flex flex-col rounded-xl border border-white/[0.08] bg-[#0B0D12]/82 px-3.5 py-2.5 backdrop-blur-sm">
                  <span className="text-[11px] font-medium text-[#8F98AD]">Live HYPE Vault</span>
                  <div className="mt-1 whitespace-nowrap font-mono text-base leading-tight font-semibold tabular-nums text-[#F5F2EB] sm:text-lg">
                    {vaultQuery.isLoading ? (
                      <span className="radema-shimmer inline-block h-5 w-24 rounded" />
                    ) : vault?.configured ? (
                      <>
                        {formatHypeWei(vault.vaultBalanceWei, 2)}{' '}
                        <span className="text-xs font-medium text-[#FFD166]">HYPE</span>
                      </>
                    ) : (
                      '—'
                    )}
                  </div>
                  <span className="mt-1 truncate font-mono text-[10.5px] tabular-nums text-[#9FA8BE]">
                    {vaultBalanceUsd !== null
                      ? `~${formatUsdValue(vaultBalanceUsd, vaultBalanceUsd >= 100 ? 0 : 2)} · 70% of Montra fees`
                      : '70% of Montra fees'}
                  </span>
                </div>

                {/* Tile 2: Live Passive Stream */}
                <div className="flex min-w-0 flex-col rounded-xl border border-[#2EE59D]/20 bg-[#0B0D12]/82 px-3.5 py-2.5 backdrop-blur-sm">
                  <span className="text-[11px] font-medium text-[#8F98AD]">Live Passive Stream</span>
                  <div className="mt-1 whitespace-nowrap font-mono text-base leading-tight font-semibold tabular-nums text-[#2EE59D] sm:text-lg">
                    {vaultQuery.isLoading ? (
                      <span className="radema-shimmer inline-block h-5 w-28 rounded" />
                    ) : vault?.configured ? (
                      <>
                        +{livePassiveHypePerHour.toFixed(4)}{' '}
                        <span className="text-[11px] font-medium text-[#2EE59D]/85 sm:text-xs">
                          HYPE/hr
                        </span>
                      </>
                    ) : (
                      '—'
                    )}
                  </div>
                  <span className="mt-1 truncate font-mono text-[10.5px] tabular-nums text-[#9FA8BE]">
                    {passiveUsdPerDay !== null
                      ? `~${formatUsdValue(passiveUsdPerDay, passiveUsdPerDay >= 100 ? 0 : 2)}/day · Zero lockup`
                      : 'Zero lockup · Claims live'}
                  </span>
                </div>

                {/* Tile 3: Next 30m HYPE Drop */}
                <div className="flex flex-col rounded-xl border border-[#F5A623]/25 bg-[#0B0D12]/82 px-3.5 py-2.5 backdrop-blur-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[11px] font-medium text-[#FFD166]">
                      Next 30m HYPE Drop
                    </span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-[#8F98AD]">
                      Round #{currentEpochId > 0 ? currentEpochId : '—'}
                    </span>
                  </div>
                  <div className="mt-1 whitespace-nowrap font-mono text-base leading-tight font-semibold tabular-nums text-[#FFD166] sm:text-lg">
                    {vaultQuery.isLoading ? (
                      <span className="radema-shimmer inline-block h-5 w-24 rounded" />
                    ) : vault?.configured ? (
                      `${formatHypeWei(ewmrWei, 3)} HYPE`
                    ) : (
                      '—'
                    )}
                  </div>
                  <span className="mt-1 font-mono text-[10.5px] tabular-nums text-[#9FA8BE]">
                    Next payout in <strong className="text-[#F5F2EB]">{countdownLabel}</strong>
                  </span>
                </div>

                {/* Tile 4: Verified On-Chain */}
                <button
                  type="button"
                  onClick={() => setActiveTab('proofs')}
                  className="group flex flex-col rounded-xl border border-white/[0.08] bg-[#0B0D12]/82 px-3.5 py-2.5 text-left backdrop-blur-sm transition-colors hover:border-[#F5A623]/45 hover:bg-[#0B0D12]/95"
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#8F98AD]">
                      <ShieldCheck className="h-3 w-3 shrink-0 text-[#2EE59D]" />
                      Verified On-Chain
                    </span>
                    <ArrowRight className="h-3 w-3 shrink-0 text-[#8F98AD] transition-transform group-hover:translate-x-0.5 group-hover:text-[#FFD166]" />
                  </div>
                  <div className="mt-1 whitespace-nowrap font-mono text-base leading-tight font-semibold tabular-nums text-[#F5F2EB] sm:text-lg">
                    {vaultQuery.isLoading ? (
                      <span className="radema-shimmer inline-block h-5 w-24 rounded" />
                    ) : !vault?.configured ? (
                      '—'
                    ) : unclaimedAllocatedWei > 0n ? (
                      <>
                        {formatHypeWei(vault.totalUnclaimedAllocatedWei, 2)}{' '}
                        <span className="text-xs font-medium text-[#2EE59D]">HYPE</span>
                      </>
                    ) : (
                      `${vault.lastFinalizedEpoch} Rounds Settled`
                    )}
                  </div>
                  <span className="mt-1 truncate font-mono text-[10.5px] text-[#9FA8BE] transition-colors group-hover:text-[#FFD166]">
                    {unclaimedAllocatedWei > 0n ? 'Ready to claim · View Proofs →' : 'View Proofs →'}
                  </span>
                </button>
              </div>
            </div>
          </section>
        )}

        {/* Active Workspace View */}
        <AnimatePresence mode="wait">
          {activeTab === 'arena' && (
            <motion.div
              key="view-arena"
              variants={VIEW_VARIANTS}
              initial="initial"
              animate="animate"
              exit="exit"
            >
              <ArenaView
                arena={arena}
                isLoading={arenaQuery.isLoading}
                activeAsset={activeAsset}
                onSelectAsset={setActiveAsset}
                selectedGenomeId={selectedGenomeId}
                onSelectGenome={setSelectedGenomeId}
                rosterTab={arenaRosterTab}
                onSelectRosterTab={setArenaRosterTab}
                currentEpochId={currentEpochId}
                epochEndMs={epochEndMs}
                onOpenForge={() => setActiveTab('forge')}
                onOpenVault={() => setActiveTab('vault')}
                onNavigateTab={setActiveTab}
                isStaker={isStaker}
                canVerifyStaker={canVerifyStaker}
                isVerifyingStaker={isVerifyingStaker}
                onVerifyStaker={() => void handleVerifyStaker()}
                onCloneAgent={handleCloneAgent}
                pickem={pickemQuery.data}
                isPickemLoading={pickemQuery.isLoading}
                pickingStrategyId={pickingStrategyId}
                onPickAgent={(strategyId) => void handlePickAgent(strategyId)}
                mids={stream.mids}
                orderbook={stream.orderbook}
                liveMetrics={liveMetrics}
                nowMs={nowMs}
                mounted={mounted}
              />
            </motion.div>
          )}

          {activeTab === 'forge' && (
            <motion.div
              key="view-forge"
              variants={VIEW_VARIANTS}
              initial="initial"
              animate="animate"
              exit="exit"
            >
              {renderForgeView ? renderForgeView(slotContext) : <StrategyForgeView ctx={slotContext} />}
            </motion.div>
          )}

          {activeTab === 'vault' && (
            <motion.div
              key="view-vault"
              variants={VIEW_VARIANTS}
              initial="initial"
              animate="animate"
              exit="exit"
            >
              {renderVaultView ? (
                renderVaultView(slotContext)
              ) : (
                <VaultYieldView ctx={slotContext} hypePriceUsd={liveHypePriceUsd} />
              )}
            </motion.div>
          )}

          {activeTab === 'proofs' && (
            <motion.div
              key="view-proofs"
              variants={VIEW_VARIANTS}
              initial="initial"
              animate="animate"
              exit="exit"
            >
              {renderProofsView ? (
                renderProofsView(slotContext)
              ) : (
                <VerificationProofsView
                  ctx={slotContext}
                  initialEpochId={initialDeepLink?.epochId}
                />
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Minimal Transparent Protocol Footer */}
      <footer className="border-t border-white/[0.06] bg-[#050608]/80">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[#7D869B]">
            <span className="font-semibold tracking-[0.16em] text-[#D8DCE6]">RADEMA</span>
            <span className="text-white/15">·</span>
            <span>Elysium L2 (99901)</span>
            <span className="text-white/15">·</span>
            <span className="text-[#2EE59D]">v1.11.0</span>
          </div>
          <div className="flex flex-wrap items-center gap-4 font-sans text-xs text-[#8F98AD]">
            <button
              type="button"
              onClick={() => setIsHowItWorksOpen(true)}
              className="transition-colors hover:text-[#F5F2EB]"
            >
              How It Works
            </button>
            <button
              type="button"
              onClick={() => setRoadmapModalState({ open: true, tab: 'roadmap' })}
              className="transition-colors hover:text-[#FFD166]"
            >
              Roadmap
            </button>
            <button
              type="button"
              onClick={() => setRoadmapModalState({ open: true, tab: 'changelog' })}
              className="transition-colors hover:text-[#FFD166]"
            >
              Changelog
            </button>
            <a
              href="https://x.com/radematrade"
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[#F5F2EB]"
            >
              X (@radematrade)
            </a>
            <a
              href="https://github.com/Radema-Labs/radema"
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[#F5F2EB]"
            >
              GitHub
            </a>
          </div>
        </div>
      </footer>

      {/* 10-Second How It Works Blurred-Glass Modal */}
      <HowItWorksModal
        open={isHowItWorksOpen}
        onClose={() => setIsHowItWorksOpen(false)}
        onNavigateTab={setActiveTab}
        montraBuyUrl={montraBuyUrl}
      />

      {/* Open Protocol Roadmap & Changelog Modal */}
      <RoadmapChangelogModal
        open={roadmapModalState.open}
        initialTab={roadmapModalState.tab}
        onClose={() => setRoadmapModalState((prev) => ({ ...prev, open: false }))}
      />
    </div>
  );
}
