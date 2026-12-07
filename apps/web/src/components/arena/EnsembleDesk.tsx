'use client';

import { useMemo } from 'react';
import { motion } from 'framer-motion';
import { ArrowRight, KeyRound, Loader2, Minus, Radar, TrendingDown, TrendingUp, Unlock } from 'lucide-react';
import {
  ASSETS,
  type AssetSymbol,
  type ConvictionBand,
  type EnsembleSignal,
  type VolRegime,
} from '@radema/engine';
import type { MarketSnapshotSummary } from '@/lib/repo/types';
import { computeLive30mDeltaPct, type AssetMidState } from '@/lib/hooks/useHyperCoreStream';
import { RADEMA_EASE } from '@/lib/motion';
import { formatAssetPrice, formatSignedPct } from '@/lib/format';

export interface EnsembleDeskProps {
  signals: readonly EnsembleSignal[];
  unlocked: boolean;
  focusAsset: AssetSymbol | null;
  onToggleFocusAsset: (asset: AssetSymbol) => void;
  onInspectStrategy: (strategyId: string) => void;
  onOpenVault: () => void;
  canVerifyStaker?: boolean;
  isVerifyingStaker?: boolean;
  onVerifyStaker?: () => void;
  mids: Record<AssetSymbol, AssetMidState>;
  marketSnapshots: readonly MarketSnapshotSummary[];
  isLoading: boolean;
  embedded?: boolean;
}

function bandToPercent(band: ConvictionBand): number {
  if (band === 'HIGH') return 84;
  if (band === 'MEDIUM') return 56;
  return 26;
}

function formatConvictionBand(band: ConvictionBand | undefined): string {
  if (band === 'HIGH') return 'High conviction';
  if (band === 'MEDIUM') return 'Moderate conviction';
  return 'Low conviction';
}

function formatVolRegime(regime: VolRegime | undefined): string {
  switch (regime) {
    case 'CALM':
      return 'Calm volatility';
    case 'NORMAL':
      return 'Normal volatility';
    case 'ELEVATED':
      return 'Elevated volatility';
    case 'STRESS':
      return 'High volatility';
    default:
      return 'Live market';
  }
}

export function EnsembleDesk({
  signals,
  unlocked,
  focusAsset,
  onToggleFocusAsset,
  onInspectStrategy,
  onOpenVault,
  canVerifyStaker = false,
  isVerifyingStaker = false,
  onVerifyStaker,
  mids,
  marketSnapshots,
  isLoading,
  embedded = false,
}: EnsembleDeskProps) {
  const signalByAsset = useMemo(() => {
    const map = new Map<AssetSymbol, EnsembleSignal>();
    for (const s of signals) {
      map.set(s.asset, s);
    }
    return map;
  }, [signals]);

  const snapshotByAsset = useMemo(() => {
    const map = new Map<AssetSymbol, MarketSnapshotSummary>();
    for (const s of marketSnapshots) {
      map.set(s.asset, s);
    }
    return map;
  }, [marketSnapshots]);

  return (
    <motion.section
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: RADEMA_EASE }}
      className={
        embedded
          ? 'flex h-full flex-col justify-between'
          : 'radema-card flex h-full flex-col justify-between rounded-2xl p-5 sm:p-6'
      }
    >
      <div>
        {!embedded && (
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <Radar className="h-4 w-4 text-[#F5A623]" />
                <h2 className="font-display text-base font-semibold tracking-tight text-[#F5F2EB]">
                  Live AI Signals
                </h2>
              </div>
              <p className="mt-1 text-xs text-[#8F98AD]">
                Live consensus from the arena&apos;s top-performing agents.
              </p>
            </div>

            {unlocked && (
              <span className="inline-flex items-center gap-1 rounded-full border border-[#2EE59D]/30 bg-[#2EE59D]/10 px-2.5 py-0.5 font-mono text-[10px] font-medium text-[#2EE59D]">
                <Unlock className="h-3 w-3" />
                Unlocked
              </span>
            )}
          </div>
        )}

        {embedded && unlocked && (
          <div className="mb-2.5 flex items-center justify-between text-[11px] text-[#8F98AD]">
            <span>4-market top-agent consensus</span>
            <span className="inline-flex items-center gap-1 rounded-full border border-[#2EE59D]/30 bg-[#2EE59D]/10 px-2 py-0.5 font-mono text-[10px] font-medium text-[#2EE59D]">
              <Unlock className="h-2.5 w-2.5" />
              Unlocked
            </span>
          </div>
        )}

        {isLoading ? (
          <div className={embedded ? 'space-y-2.5' : 'mt-5 space-y-3'}>
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="radema-shimmer h-[80px] w-full rounded-xl border border-white/[0.05]"
              />
            ))}
          </div>
        ) : (
          <div className={embedded ? 'space-y-2.5' : 'mt-5 space-y-3'}>
            {ASSETS.map((asset) => {
              const signal = signalByAsset.get(asset) ?? null;
              const live = mids[asset];
              const snap = snapshotByAsset.get(asset);
              const price = live.price ?? snap?.lastPrice ?? null;
              const delta = computeLive30mDeltaPct(live, snap);
              const isFocused = focusAsset === asset;

              const bias = signal?.bias ?? 'NEUTRAL';
              const isNeutral = bias === 'NEUTRAL';
              const isUnlockedDirectional =
                unlocked && !isNeutral && signal !== null && signal.conviction !== null;
              const directionalConvictionPct =
                isUnlockedDirectional && signal
                  ? signal.consensusPos !== null && Number.isFinite(signal.consensusPos)
                    ? Math.max(0, Math.min(100, Math.round(Math.abs(signal.consensusPos) * 100)))
                    : Math.max(0, Math.min(100, Math.round(signal.conviction ?? 0)))
                  : 0;
              const convictionValue = isNeutral
                ? 0
                : isUnlockedDirectional
                  ? directionalConvictionPct
                  : signal
                    ? bandToPercent(signal.convictionBand)
                    : 0;

              const barGradient =
                bias === 'LONG'
                  ? 'from-[#2EE59D]/45 to-[#2EE59D]'
                  : bias === 'SHORT'
                    ? 'from-[#FF4D6D]/45 to-[#FF4D6D]'
                    : 'from-[#8F98AD]/35 to-[#8F98AD]/70';

              const priceFlash =
                live.flash === 'up'
                  ? 'text-[#2EE59D]'
                  : live.flash === 'down'
                    ? 'text-[#FF4D6D]'
                    : 'text-[#F5F2EB]';

              return (
                <div
                  key={asset}
                  role="button"
                  tabIndex={0}
                  onClick={() => onToggleFocusAsset(asset)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onToggleFocusAsset(asset);
                    }
                  }}
                  className={`cursor-pointer rounded-xl border p-3.5 transition-all duration-200 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#F5A623] ${
                    isFocused
                      ? 'border-[#F5A623]/48 bg-[#141824] shadow-[inset_0_1px_0_rgba(255,209,102,0.2)]'
                      : 'border-white/[0.08] bg-[#0B0D12]/90 hover:border-white/[0.16] hover:bg-[#10141F]'
                  }`}
                >
                  {/* Row 1: Asset + Price + Bias Pill */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="font-display text-sm font-semibold text-[#F5F2EB]">
                        {asset}
                      </span>
                      <span
                        className={`whitespace-nowrap font-mono text-xs font-medium tabular-nums transition-colors ${priceFlash}`}
                      >
                        {price !== null ? `$${formatAssetPrice(asset, price)}` : '—'}
                      </span>
                      <span
                        className={`whitespace-nowrap font-mono text-[10px] tabular-nums ${
                          delta === null
                            ? 'text-[#8F98AD]'
                            : delta >= 0
                              ? 'text-[#2EE59D]'
                              : 'text-[#FF4D6D]'
                        }`}
                      >
                        {formatSignedPct(delta, 2)}
                      </span>
                    </div>

                    <span
                      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 font-mono text-[10px] leading-none font-semibold tracking-wider ${
                        bias === 'LONG'
                          ? 'border-[#2EE59D]/35 bg-[#2EE59D]/12 text-[#2EE59D]'
                          : bias === 'SHORT'
                            ? 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]'
                            : 'border-white/[0.12] bg-white/[0.05] text-[#9FA8BE]'
                      }`}
                    >
                      {bias === 'LONG' && <TrendingUp className="h-3 w-3" />}
                      {bias === 'SHORT' && <TrendingDown className="h-3 w-3" />}
                      {bias === 'NEUTRAL' && <Minus className="h-3 w-3" />}
                      {bias}
                    </span>
                  </div>

                  {/* Row 2: Conviction Meter */}
                  <div className="mt-3">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[#8F98AD]">
                        {isNeutral
                          ? 'No directional bias'
                          : isUnlockedDirectional
                            ? `Strength ${directionalConvictionPct}/100`
                            : formatConvictionBand(signal?.convictionBand)}
                      </span>
                      <span className="font-mono text-[10px] tabular-nums text-[#8F98AD]">
                        {formatVolRegime(signal?.volRegime)}
                        {isUnlockedDirectional
                          ? ` · ${directionalConvictionPct}%`
                          : !isNeutral
                            ? ' · Locked'
                            : ''}
                      </span>
                    </div>

                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                      <motion.div
                        initial={{ width: 0 }}
                        animate={{ width: `${convictionValue}%` }}
                        transition={{ duration: 0.3, ease: RADEMA_EASE }}
                        className={`h-full rounded-full bg-gradient-to-r ${barGradient}`}
                      />
                    </div>
                  </div>

                  {/* Staker Granular Contributors */}
                  {unlocked && signal && signal.contributors.length > 0 && (
                    <div className="mt-2.5 space-y-1 border-t border-white/[0.07] pt-2">
                      {signal.contributors.slice(0, 3).map((contrib) => (
                        <button
                          key={contrib.strategyId}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onInspectStrategy(contrib.strategyId);
                          }}
                          className="flex w-full items-center justify-between rounded px-1.5 py-0.5 text-left font-mono text-[10px] text-[#9FA8BE] transition-colors hover:bg-white/[0.05] hover:text-[#F5F2EB]"
                        >
                          <span className="truncate">{contrib.name}</span>
                          <span className="ml-2 shrink-0 tabular-nums text-[#FFD166]">
                            {(contrib.weight * 100).toFixed(0)}% ·{' '}
                            {contrib.position >= 0
                              ? `+${contrib.position.toFixed(2)}`
                              : contrib.position.toFixed(2)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom Staker Unlock / Free Signature Verification Card */}
      {!unlocked && (
        <div
          className={`mt-4 flex rounded-xl border border-[#F5A623]/25 bg-[#F5A623]/[0.07] px-3.5 py-3 ${
            embedded ? 'flex-col items-stretch gap-2.5' : 'items-center justify-between gap-3'
          }`}
        >
          {canVerifyStaker && onVerifyStaker ? (
            <>
              <p className="text-xs leading-snug text-[#C5CCD9]">
                Your wallet holds <span className="font-mono font-semibold text-[#2EE59D]">≥ 10,000 $RDMA</span>{' '}
                staked. Sign once to unlock exact AI signal weights.
              </p>
              <button
                type="button"
                disabled={isVerifyingStaker}
                onClick={onVerifyStaker}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-3 py-1.5 font-display text-xs font-semibold text-[#050608] transition-all hover:brightness-105 disabled:opacity-60"
              >
                {isVerifyingStaker ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                ) : (
                  <KeyRound className="h-3 w-3 shrink-0" />
                )}
                {isVerifyingStaker
                  ? 'Verifying…'
                  : embedded
                    ? 'Verify Staker (Free)'
                    : 'Sign to Verify Staker (Free)'}
              </button>
            </>
          ) : (
            <>
              <p className="text-xs leading-snug text-[#C5CCD9]">
                Hold <span className="font-mono font-semibold text-[#FFD166]">≥ 10,000 $RDMA</span>{' '}
                staked to unlock exact signal weights
              </p>
              <button
                type="button"
                onClick={onOpenVault}
                className="inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-[#F5A623]/40 bg-[#F5A623]/15 px-2.5 py-1.5 font-display text-xs font-semibold text-[#FFD166] transition-colors hover:bg-[#F5A623]/25"
              >
                Earn HYPE
                <ArrowRight className="h-3 w-3 shrink-0" />
              </button>
            </>
          )}
        </div>
      )}
    </motion.section>
  );
}
