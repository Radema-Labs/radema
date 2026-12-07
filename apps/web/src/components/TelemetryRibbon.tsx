'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  useAccount,
  useChainId,
  useConnect,
  useDisconnect,
  useSwitchChain,
  type Connector,
} from 'wagmi';
import {
  ArrowRightLeft,
  ArrowUpRight,
  ChevronDown,
  Compass,
  ExternalLink,
  HelpCircle,
  LogOut,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Wallet,
  X,
} from 'lucide-react';
import type { AssetSymbol } from '@radema/engine';
import type { MarketSnapshotSummary } from '@/lib/repo/types';
import { getActiveChain } from '@/lib/chains';
import type { TerminalTab } from '@/lib/api-types';
import {
  computeLive30mDeltaPct,
  type AssetMidState,
  type StreamConnectionStatus,
} from '@/lib/hooks/useHyperCoreStream';
import { NAV_PILL_SPRING } from '@/lib/motion';
import { formatAssetPrice, formatSignedPct, truncateAddress } from '@/lib/format';
import { useTxToast } from '@/components/TxToastProvider';

export interface TelemetryRibbonProps {
  activeTab: TerminalTab;
  onSelectTab: (tab: TerminalTab) => void;
  onLogoClick: () => void;
  onOpenHowItWorks: () => void;
  onOpenRoadmap: () => void;
  wsStatus: StreamConnectionStatus;
  wsRetryExhausted: boolean;
  onWsRetry: () => void;
  hypeMid: AssetMidState;
  marketSnapshots: readonly MarketSnapshotSummary[];
  isApiStale: boolean;
  hasClaimableRewards?: boolean;
  montraBuyUrl?: string;
}

const TOP_NAV_ITEMS: ReadonlyArray<{
  id: TerminalTab;
  label: string;
  shortcut: string;
}> = [
  { id: 'arena', label: 'Arena', shortcut: '1' },
  { id: 'forge', label: 'Build Agent', shortcut: '2' },
  { id: 'vault', label: 'Earn HYPE', shortcut: '3' },
  { id: 'proofs', label: 'Proofs', shortcut: '4' },
];

const MOBILE_WALLET_DEEP_LINKS: ReadonlyArray<{
  label: string;
  href: string;
  hint: string;
}> = [
  {
    label: 'Open in MetaMask App',
    href: 'https://metamask.app.link/dapp/radema.trade',
    hint: 'iOS & Android dApp browser',
  },
  {
    label: 'Open in Coinbase Wallet',
    href: 'https://go.cb-w.com/dapp?cb_url=https%3A%2F%2Fradema.trade',
    hint: 'iOS & Android dApp browser',
  },
  {
    label: 'Open in Trust Wallet',
    href: 'https://link.trustwallet.com/open_url?coin_id=60&url=https%3A%2F%2Fradema.trade',
    hint: 'iOS & Android dApp browser',
  },
];

function isNoWalletProviderError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const name = err instanceof Error ? err.name : '';
  return (
    /ProviderNotFoundError/i.test(name) ||
    /provider not found|no injected|connector not found|window\.ethereum/i.test(msg)
  );
}

function sanitizeWagmiError(
  err: unknown,
  fallback = 'Wallet request was cancelled or could not be completed.',
): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const cleaned = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !/^Version:\s*/i.test(line) &&
        !/^Docs:\s*/i.test(line) &&
        !/^URL:\s*/i.test(line) &&
        !/^Request Arguments:/i.test(line),
    )
    .join(' ')
    .replace(/\bVersion:\s*@?[\w/-]+@[\w.-]+/gi, '')
    .trim();
  if (!cleaned) return fallback;
  if (/user rejected|user denied|rejected the request/i.test(cleaned)) {
    return 'You cancelled the wallet request.';
  }
  return cleaned.slice(0, 140);
}

export function TelemetryRibbon({
  activeTab,
  onSelectTab,
  onLogoClick,
  onOpenHowItWorks,
  onOpenRoadmap,
  wsStatus,
  wsRetryExhausted,
  onWsRetry,
  hypeMid,
  marketSnapshots,
  isApiStale,
  hasClaimableRewards = false,
  montraBuyUrl,
}: TelemetryRibbonProps) {
  const [mounted, setMounted] = useState(false);
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  const [noWalletModalOpen, setNoWalletModalOpen] = useState(false);
  const walletMenuRef = useRef<HTMLDivElement | null>(null);

  const activeChain = useMemo(() => getActiveChain(), []);
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const { connect, connectors, isPending: isConnecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: isSwitching } = useSwitchChain();
  const { pushToast } = useTxToast();

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!walletMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (walletMenuRef.current && !walletMenuRef.current.contains(event.target as Node)) {
        setWalletMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setWalletMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [walletMenuOpen]);

  useEffect(() => {
    if (!noWalletModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setNoWalletModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [noWalletModalOpen]);

  const hasWindowEthereum =
    mounted &&
    typeof window !== 'undefined' &&
    Boolean((window as Window & { ethereum?: unknown }).ethereum);

  const { injectedConnectors, remoteConnectors, menuConnectors } = useMemo(() => {
    const eip6963 = connectors.filter((c) => c.type === 'injected' && c.id !== 'injected');
    const legacyInjected = connectors.find((c) => c.id === 'injected') ?? null;
    const detectedInjected =
      eip6963.length > 0 ? eip6963 : hasWindowEthereum && legacyInjected ? [legacyInjected] : [];
    const remote = connectors.filter((c) => c.type !== 'injected');
    return {
      injectedConnectors: detectedInjected,
      remoteConnectors: remote,
      menuConnectors: [...detectedInjected, ...remote],
    };
  }, [connectors, hasWindowEthereum]);

  const hasInjectedWallet = injectedConnectors.length > 0;

  const hypeSnapshot = useMemo(
    () => marketSnapshots.find((s) => s.asset === ('HYPE' as AssetSymbol)) ?? null,
    [marketSnapshots],
  );

  const hypePrice = hypeMid.price ?? hypeSnapshot?.lastPrice ?? null;
  const hypeDelta = computeLive30mDeltaPct(hypeMid, hypeSnapshot);

  const wrongChain = mounted && isConnected && chainId !== activeChain.id;

  const connectWith = (connector: Connector) => {
    setWalletMenuOpen(false);
    setNoWalletModalOpen(false);
    connect(
      { connector, chainId: activeChain.id },
      {
        onError: (err) => {
          if (isNoWalletProviderError(err)) {
            setNoWalletModalOpen(true);
            return;
          }
          pushToast({
            status: 'error',
            title: 'Wallet Connection Declined',
            description: sanitizeWagmiError(err),
          });
        },
      },
    );
  };

  const handleConnect = () => {
    if (!hasInjectedWallet) {
      setNoWalletModalOpen(true);
      return;
    }
    if (menuConnectors.length > 1) {
      setWalletMenuOpen((prev) => !prev);
      return;
    }
    const firstConnector = menuConnectors[0];
    if (firstConnector) {
      connectWith(firstConnector);
      return;
    }
    setNoWalletModalOpen(true);
  };

  const handleSwitchChain = () => {
    switchChain(
      { chainId: activeChain.id },
      {
        onError: (err) => {
          pushToast({
            status: 'error',
            title: `Switch to ${activeChain.name} Failed`,
            description: sanitizeWagmiError(err),
          });
        },
      },
    );
  };

  const hypeChipFlash =
    hypeMid.flash === 'up'
      ? 'border-[#2EE59D]/55 bg-[#2EE59D]/[0.12] text-[#2EE59D]'
      : hypeMid.flash === 'down'
        ? 'border-[#FF4D6D]/55 bg-[#FF4D6D]/[0.12] text-[#FF4D6D]'
        : 'border-white/[0.08] bg-white/[0.025] text-[#F5F2EB]';

  const hypeDeltaTone =
    hypeDelta === null
      ? 'text-[#8F98AD]'
      : hypeDelta >= 0
        ? 'text-[#2EE59D]'
        : 'text-[#FF4D6D]';

  return (
    <>
    <header className="sticky top-0 z-40 border-b border-white/[0.06] bg-[#050608]/84 backdrop-blur-xl">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-x-3 gap-y-2.5 px-4 py-3 sm:px-6 lg:px-8 xl:gap-x-4">
        {/* Left: Official RADEMA Emblem + Wordmark + Subtle Live Status */}
        <div className="flex items-center gap-3.5">
          <button
            type="button"
            onClick={onLogoClick}
            className="group flex items-center gap-2.5 focus:outline-none"
          >
            <div className="relative h-7 w-7 overflow-hidden rounded-md border border-[#F5A623]/30 bg-black shadow-[0_0_16px_-4px_rgba(245,166,35,0.45)] transition-transform duration-200 group-hover:scale-[1.03]">
              <img
                src="/brand/logo.jpg"
                alt="RADEMA emblem"
                className="h-full w-full object-cover"
              />
            </div>
            <span className="font-display text-[15px] font-semibold tracking-[0.24em] text-[#F5F2EB] transition-colors group-hover:text-[#FFD166]">
              RADEMA
            </span>
          </button>

          {wsStatus === 'LIVE' ? (
            <span
              title="Live Hyperliquid market stream"
              className="inline-flex items-center gap-1.5 rounded-full border border-[#2EE59D]/20 bg-[#2EE59D]/[0.07] px-2 py-0.5 font-mono text-[10px] font-medium tracking-[0.1em] text-[#2EE59D]"
            >
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full rounded-full bg-[#2EE59D] opacity-75 motion-safe:animate-ping" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[#2EE59D]" />
              </span>
              LIVE
            </span>
          ) : (
            <button
              type="button"
              onClick={onWsRetry}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#F5A623]/30 bg-[#F5A623]/10 px-2.5 py-0.5 font-mono text-[10px] font-medium tracking-[0.1em] text-[#FFD166] transition-colors hover:bg-[#F5A623]/20"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[#F5A623] motion-safe:animate-pulse" />
              {wsRetryExhausted ? 'RECONNECT' : 'RECONNECTING'}
              {wsRetryExhausted && <RefreshCw className="h-2.5 w-2.5" />}
            </button>
          )}

          {isApiStale && (
            <span className="hidden items-center gap-1 rounded-full border border-[#FF4D6D]/30 bg-[#FF4D6D]/10 px-2 py-0.5 font-mono text-[10px] tracking-[0.08em] text-[#FF4D6D] sm:inline-flex">
              <ShieldAlert className="h-3 w-3" />
              STALE
            </span>
          )}
        </div>

        {/* Center: Single-Row 4-Item Navigation with Shared-Element Molten-Amber Indicator */}
        <nav
          aria-label="RADEMA Primary Navigation"
          className="order-3 flex w-full items-center justify-center gap-1 overflow-x-auto pb-0.5 lg:order-2 lg:w-auto lg:pb-0"
        >
          <div className="inline-flex items-center gap-1 rounded-xl border border-white/[0.07] bg-[#0B0D12]/80 p-1">
            {TOP_NAV_ITEMS.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  className={`relative flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3 py-1.5 font-display text-[13px] font-medium transition-colors focus:outline-none ${
                    isActive ? 'text-[#F5F2EB]' : 'text-[#8F98AD] hover:text-[#F5F2EB]'
                  }`}
                >
                  {isActive && (
                    <motion.span
                      layoutId="radema-top-nav"
                      transition={NAV_PILL_SPRING}
                      className="absolute inset-0 rounded-lg border border-[#F5A623]/40 bg-gradient-to-b from-[#F5A623]/20 to-[#F5A623]/[0.08] shadow-[inset_0_1px_0_rgba(255,209,102,0.26)]"
                    />
                  )}
                  <span className="relative z-10 whitespace-nowrap">{item.label}</span>
                  {item.id === 'vault' && hasClaimableRewards && (
                    <span
                      title="HYPE rewards ready to claim"
                      aria-label="HYPE rewards ready to claim"
                      className="relative z-10 flex h-1.5 w-1.5 shrink-0"
                    >
                      <span className="absolute inline-flex h-full w-full rounded-full bg-[#F5A623] opacity-75 motion-safe:animate-ping" />
                      <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[#F5A623]" />
                    </span>
                  )}
                  <kbd
                    className={`relative z-10 hidden h-4 min-w-4 items-center justify-center rounded border px-1 font-mono text-[9px] leading-none sm:inline-flex ${
                      isActive
                        ? 'border-[#F5A623]/35 bg-[#050608]/55 text-[#FFD166]'
                        : 'border-white/[0.08] bg-white/[0.02] text-[#8F98AD]/75'
                    }`}
                  >
                    {item.shortcut}
                  </kbd>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Right: Live HYPE Price Chip + Buy $RDMA + How It Works + Wallet */}
        <div className="order-2 flex items-center gap-2 lg:order-3">
          <div
            className={`hidden shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border px-2.5 py-1.5 font-mono text-[11px] transition-colors duration-200 sm:flex ${hypeChipFlash}`}
          >
            <span className="font-semibold tracking-wide text-[#8F98AD]">HYPE</span>
            <span className="tabular-nums font-medium">
              {hypePrice !== null ? `$${formatAssetPrice('HYPE', hypePrice)}` : '—'}
            </span>
            <span className={`tabular-nums text-[10px] ${hypeDeltaTone}`}>
              {formatSignedPct(hypeDelta, 2)}
            </span>
          </div>

          <a
            href={montraBuyUrl || 'https://montramarkets.xyz'}
            target="_blank"
            rel="noopener noreferrer"
            className="hidden shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#F5A623]/30 bg-[#F5A623]/[0.08] px-2.5 py-1.5 font-display text-xs font-medium text-[#FFD166] transition-colors hover:border-[#F5A623]/60 hover:bg-[#F5A623]/15 sm:inline-flex"
          >
            Buy $RDMA
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
          </a>

          <button
            type="button"
            onClick={onOpenRoadmap}
            aria-label="Roadmap and Changelog"
            title="Roadmap and Changelog"
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.08] bg-white/[0.025] px-2.5 py-1.5 font-sans text-xs font-medium text-[#9FA8BE] transition-colors hover:border-[#F5A623]/35 hover:text-[#F5F2EB]"
          >
            <Compass className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
            <span className="hidden xl:inline">Roadmap</span>
          </button>

          <a
            href="https://x.com/radematrade"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Follow RADEMA on X (@radematrade)"
            title="Follow @radematrade on X"
            className="inline-flex shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.025] p-1.5 text-[#9FA8BE] transition-colors hover:border-[#F5A623]/35 hover:text-[#F5F2EB]"
          >
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 fill-current" aria-hidden="true">
              <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
            </svg>
          </a>

          <button
            type="button"
            onClick={onOpenHowItWorks}
            aria-label="How It Works"
            title="How It Works"
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.08] bg-white/[0.025] px-2.5 py-1.5 font-sans text-xs font-medium text-[#9FA8BE] transition-colors hover:border-[#F5A623]/35 hover:text-[#F5F2EB]"
          >
            <HelpCircle className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
            <span className="hidden xl:inline">How It Works</span>
          </button>

          {!mounted ? (
            <div className="radema-shimmer h-8 w-32 shrink-0 rounded-lg border border-white/[0.06]" />
          ) : wrongChain ? (
            <button
              type="button"
              onClick={handleSwitchChain}
              disabled={isSwitching}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/45 bg-[#F5A623]/15 px-3 py-1.5 font-display text-xs font-medium tracking-wide text-[#FFD166] shadow-[inset_0_1px_0_rgba(255,209,102,0.22)] transition-all hover:bg-[#F5A623]/25 disabled:opacity-60"
            >
              <ArrowRightLeft className="h-3.5 w-3.5 shrink-0" />
              {isSwitching ? 'Switching…' : 'Switch to Elysium'}
            </button>
          ) : isConnected && address ? (
            <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.09] bg-[#0B0D12]/90 px-2.5 py-1 shadow-[inset_0_1px_0_rgba(245,242,235,0.08)]">
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded bg-[#F5A623]/12 px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium text-[#FFD166]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#2EE59D]" />
                Elysium
              </span>
              <span className="font-mono text-xs tabular-nums text-[#F5F2EB]">
                {truncateAddress(address)}
              </span>
              <button
                type="button"
                onClick={() => disconnect()}
                aria-label="Disconnect wallet"
                title="Disconnect wallet"
                className="ml-0.5 rounded p-1 text-[#8F98AD] transition-colors hover:bg-white/[0.06] hover:text-[#F5F2EB]"
              >
                <LogOut className="h-3 w-3" />
              </button>
            </div>
          ) : (
            <div ref={walletMenuRef} className="relative shrink-0">
              <button
                type="button"
                onClick={handleConnect}
                disabled={isConnecting}
                aria-expanded={hasInjectedWallet && menuConnectors.length > 1 ? walletMenuOpen : undefined}
                className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-[#F5A623]/35 bg-gradient-to-b from-[#F5A623]/20 to-[#F5A623]/10 px-3.5 py-1.5 font-display text-xs font-medium tracking-wide text-[#F5F2EB] shadow-[inset_0_1px_0_rgba(255,209,102,0.24)] transition-all hover:border-[#F5A623]/60 hover:from-[#F5A623]/28 hover:to-[#F5A623]/14 disabled:opacity-60"
              >
                <Wallet className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                {isConnecting ? 'Connecting…' : 'Connect Wallet'}
                {hasInjectedWallet && menuConnectors.length > 1 && (
                  <ChevronDown
                    className={`h-3 w-3 shrink-0 text-[#FFD166] transition-transform ${walletMenuOpen ? 'rotate-180' : ''}`}
                  />
                )}
              </button>

              {walletMenuOpen && hasInjectedWallet && menuConnectors.length > 1 && (
                <div
                  role="menu"
                  aria-label="Choose EVM wallet"
                  className="radema-glass absolute right-0 z-50 mt-2 w-60 rounded-xl border border-white/[0.1] bg-[#0B0D12]/95 p-1.5 shadow-[0_18px_48px_-12px_rgba(0,0,0,0.95)]"
                >
                  <p className="px-2.5 py-1.5 font-mono text-[10px] tracking-[0.1em] text-[#8F98AD] uppercase">
                    Select EVM Wallet
                  </p>
                  <div className="flex flex-col gap-0.5">
                    {menuConnectors.map((connector) => (
                      <button
                        key={connector.uid}
                        type="button"
                        role="menuitem"
                        onClick={() => connectWith(connector)}
                        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left font-sans text-xs font-medium text-[#F5F2EB] transition-colors hover:bg-[#F5A623]/15 hover:text-[#FFD166]"
                      >
                        {connector.icon ? (
                          <img
                            src={connector.icon}
                            alt=""
                            className="h-4 w-4 shrink-0 rounded-sm object-contain"
                          />
                        ) : (
                          <Wallet className="h-4 w-4 shrink-0 text-[#F5A623]" />
                        )}
                        <span className="min-w-0 truncate">{connector.name}</span>
                      </button>
                    ))}
                  </div>
                  <div className="mt-1 border-t border-white/[0.06] pt-1">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setWalletMenuOpen(false);
                        setNoWalletModalOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-[11px] text-[#9FA8BE] transition-colors hover:bg-white/[0.05] hover:text-[#FFD166]"
                    >
                      <Smartphone className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                      <span>Mobile Apps &amp; More…</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </header>

    {noWalletModalOpen && (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Connect an EVM or mobile wallet"
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
        onClick={() => setNoWalletModalOpen(false)}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="radema-glass max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-[#F5A623]/30 bg-[#0B0D12]/95 p-6 shadow-[0_24px_80px_rgba(0,0,0,0.92)]"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/15 text-[#FFD166]">
                <Wallet className="h-4 w-4" />
              </span>
              <div>
                <h2 className="font-display text-base font-semibold tracking-tight text-[#F5F2EB]">
                  Connect Wallet
                </h2>
                <p className="font-mono text-[10px] tracking-[0.12em] text-[#8F98AD] uppercase">
                  Elysium · Mobile &amp; Desktop EVM
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setNoWalletModalOpen(false)}
              aria-label="Close wallet dialog"
              className="rounded-lg border border-white/[0.08] bg-white/[0.03] p-1.5 text-[#8F98AD] transition-colors hover:border-white/20 hover:text-[#F5F2EB]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <p className="mt-3.5 text-xs leading-relaxed text-[#C5CCD9]">
            {remoteConnectors.length > 0
              ? 'Connect directly, launch RADEMA inside your mobile wallet app, or install a desktop browser extension to stake $RDMA and build agents (no wallet needed to watch the live arena).'
              : 'Launch RADEMA inside your mobile wallet app or install a desktop browser extension to stake $RDMA and build agents (no wallet needed to watch the live arena).'}
          </p>

          {remoteConnectors.length > 0 && (
            <div className="mt-4">
              <p className="font-mono text-[10px] font-medium tracking-[0.12em] text-[#FFD166] uppercase">
                Instant Connect
              </p>
              <div className="mt-2 flex flex-col gap-2">
                {remoteConnectors.map((connector) => (
                  <button
                    key={connector.uid}
                    type="button"
                    disabled={isConnecting}
                    onClick={() => connectWith(connector)}
                    className="flex w-full items-center justify-between gap-3 rounded-xl border border-[#F5A623]/45 bg-gradient-to-b from-[#F5A623]/20 to-[#F5A623]/10 px-4 py-2.5 text-left font-display text-xs font-semibold text-[#FFD166] shadow-[inset_0_1px_0_rgba(255,209,102,0.22)] transition-all hover:border-[#F5A623]/75 hover:from-[#F5A623]/28 hover:to-[#F5A623]/14 disabled:opacity-60"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      {connector.icon ? (
                        <img
                          src={connector.icon}
                          alt=""
                          className="h-4 w-4 shrink-0 rounded-sm object-contain"
                        />
                      ) : (
                        <Wallet className="h-4 w-4 shrink-0 text-[#F5A623]" />
                      )}
                      <span className="truncate">{connector.name}</span>
                    </span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-4">
            <div className="flex items-center gap-1.5 font-mono text-[10px] font-medium tracking-[0.12em] text-[#2EE59D] uppercase">
              <Smartphone className="h-3 w-3 shrink-0" />
              <span>1-Tap Mobile Wallet Apps</span>
            </div>
            <div className="mt-2 flex flex-col gap-2">
              {MOBILE_WALLET_DEEP_LINKS.map((wallet) => (
                <a
                  key={wallet.label}
                  href={wallet.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.1] bg-[#050608]/80 px-4 py-2.5 transition-colors hover:border-[#2EE59D]/45 hover:bg-[#2EE59D]/[0.07]"
                >
                  <span className="min-w-0">
                    <span className="block font-display text-xs font-semibold text-[#F5F2EB]">
                      {wallet.label}
                    </span>
                    <span className="block font-mono text-[10px] text-[#8F98AD]">
                      {wallet.hint}
                    </span>
                  </span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[#2EE59D]" />
                </a>
              ))}
            </div>
          </div>

          <div className="mt-4 border-t border-white/[0.06] pt-4">
            <p className="font-mono text-[10px] font-medium tracking-[0.12em] text-[#8F98AD] uppercase">
              Desktop Browser Extensions
            </p>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <a
                href="https://rabby.io"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.1] bg-white/[0.03] px-3.5 py-2 font-display text-xs font-medium text-[#C5CCD9] transition-colors hover:border-[#F5A623]/45 hover:text-[#FFD166]"
              >
                Install Rabby
                <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              </a>
              <a
                href="https://metamask.io"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.1] bg-white/[0.03] px-3.5 py-2 font-display text-xs font-medium text-[#C5CCD9] transition-colors hover:border-[#F5A623]/45 hover:text-[#FFD166]"
              >
                Install MetaMask
                <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              </a>
            </div>
          </div>

          <div className="mt-4 flex justify-end border-t border-white/[0.06] pt-3.5">
            <button
              type="button"
              onClick={() => setNoWalletModalOpen(false)}
              className="rounded-lg border border-white/[0.1] bg-white/[0.04] px-3.5 py-1.5 font-display text-xs font-medium text-[#C5CCD9] transition-colors hover:border-white/20 hover:text-[#F5F2EB]"
            >
              Dismiss
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}
