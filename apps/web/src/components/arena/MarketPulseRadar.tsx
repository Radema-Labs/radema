'use client';

import { motion, useReducedMotion } from 'framer-motion';
import type { AssetSymbol } from '@radema/engine';
import type { MarketMood, MarketPulseItem } from '@/lib/arena-clarity';
import { formatAssetPrice, formatSignedPct } from '@/lib/format';
import { RADEMA_EASE } from '@/lib/motion';

export interface MarketPulseRadarProps {
  items: readonly MarketPulseItem[];
  activeAsset: AssetSymbol;
  onSelectAsset: (asset: AssetSymbol) => void;
  isLoading?: boolean;
}

function getMoodStyle(mood: MarketMood): { badge: string; title: string } {
  switch (mood) {
    case 'Calm':
      return {
        badge: 'border-white/[0.1] bg-white/[0.04] text-[#9FA8BE]',
        title: 'Low volatility compared to recent 1m baseline',
      };
    case 'Active':
      return {
        badge: 'border-[#2EE59D]/30 bg-[#2EE59D]/10 text-[#2EE59D]',
        title: 'Healthy, normal trading activity on HyperCore',
      };
    case 'Volatile':
      return {
        badge: 'border-[#F5A623]/40 bg-[#F5A623]/12 text-[#FFD166]',
        title: 'Elevated price swings — bigger moves and tighter stops',
      };
    case 'Turbulent':
      return {
        badge: 'border-[#FF4D6D]/40 bg-[#FF4D6D]/12 text-[#FF4D6D]',
        title: 'Extreme volatility spike — rapid price action',
      };
  }
}

export function MarketPulseRadar({
  items,
  activeAsset,
  onSelectAsset,
  isLoading = false,
}: MarketPulseRadarProps) {
  const prefersReducedMotion = useReducedMotion();

  if (isLoading && items.every((item) => item.price === null)) {
    return (
      <section aria-label="4-Market AI Pulse Radar" className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            className="radema-shimmer h-[112px] rounded-xl border border-white/[0.06]"
          />
        ))}
      </section>
    );
  }

  return (
    <section aria-label="4-Market AI Pulse Radar">
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {items.map((item) => {
          const isSelected = item.asset === activeAsset;
          const moodStyle = getMoodStyle(item.mood);
          const changePct = item.change30mPct;
          const isUpMove = changePct !== null && changePct >= 0;

          const consensusTextClass =
            item.dominantDirection === 'UP'
              ? 'text-[#2EE59D]'
              : item.dominantDirection === 'DOWN'
                ? 'text-[#FF4D6D]'
                : 'text-[#9FA8BE]';

          return (
            <motion.button
              key={item.asset}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onSelectAsset(item.asset)}
              whileHover={prefersReducedMotion ? undefined : { y: -1.5 }}
              transition={{ duration: 0.18, ease: RADEMA_EASE }}
              className={`group relative flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border bg-[#0B0D12]/90 p-3 text-left transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-[#F5A623] sm:p-3.5 ${
                isSelected
                  ? 'border-[#F5A623]/60 shadow-[inset_0_1px_0_rgba(255,209,102,0.32),0_14px_32px_-20px_rgba(245,166,35,0.48)]'
                  : 'border-white/[0.08] shadow-[inset_0_1px_0_rgba(245,242,235,0.04)] hover:border-white/[0.18]'
              }`}
            >
              {/* Selected Molten Amber Top Hairline Glow */}
              {isSelected && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-[#F5A623] to-transparent"
                />
              )}

              {/* Top Row: Asset Ticker + Plain-English Mood Pill */}
              <div className="flex min-w-0 items-center justify-between gap-1.5">
                <span className="inline-flex min-w-0 items-center gap-1.5 font-display text-xs font-semibold tracking-tight text-[#F5F2EB]">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      isSelected ? 'bg-[#F5A623]' : 'bg-[#8F98AD]/60'
                    }`}
                  />
                  <span className="truncate">{item.asset}</span>
                </span>
                <span
                  title={`${item.mood} (${item.volRatio.toFixed(2)}x volatility) — ${moodStyle.title}`}
                  className={`shrink-0 whitespace-nowrap rounded-full border px-1.5 py-0.5 font-mono text-[9.5px] leading-none font-medium ${moodStyle.badge}`}
                >
                  {item.mood}
                </span>
              </div>

              {/* Middle Row: Live Price + 30m % Move */}
              <div className="mt-2 flex min-w-0 items-baseline justify-between gap-1.5">
                <span className="min-w-0 truncate font-mono text-[13px] font-semibold whitespace-nowrap tabular-nums text-[#F5F2EB] sm:text-base">
                  {item.price !== null ? `$${formatAssetPrice(item.asset, item.price)}` : '—'}
                </span>
                <span
                  className={`shrink-0 whitespace-nowrap font-mono text-[10.5px] font-semibold tabular-nums sm:text-[11px] ${
                    changePct === null
                      ? 'text-[#8F98AD]'
                      : isUpMove
                        ? 'text-[#2EE59D]'
                        : 'text-[#FF4D6D]'
                  }`}
                >
                  {changePct !== null ? formatSignedPct(changePct, 2) : '—'}
                </span>
              </div>

              {/* Bottom: 3-Segment Public AI Bot Consensus Bar + Crisp Label */}
              <div className="mt-2.5 flex min-w-0 flex-col gap-1.5">
                <div
                  role="img"
                  aria-label={`${item.asset} public AI bots: ${item.upPct}% up, ${item.downPct}% down, ${item.flatPct}% waiting`}
                  title={
                    item.totalBots > 0
                      ? `Public AI bots on ${item.asset}: ${item.upCount} UP (${item.upPct}%), ${item.downCount} DOWN (${item.downPct}%), ${item.flatCount} Waiting (${item.flatPct}%)`
                      : `No public AI bots currently active on ${item.asset}`
                  }
                  className="flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]"
                >
                  {item.totalBots > 0 ? (
                    <>
                      {item.upPct > 0 && (
                        <span
                          className="h-full bg-[#2EE59D]"
                          style={{ width: `${item.upPct}%` }}
                        />
                      )}
                      {item.downPct > 0 && (
                        <span
                          className="h-full bg-[#FF4D6D]"
                          style={{ width: `${item.downPct}%` }}
                        />
                      )}
                      {item.flatPct > 0 && (
                        <span
                          className="h-full bg-white/[0.14]"
                          style={{ width: `${item.flatPct}%` }}
                        />
                      )}
                    </>
                  ) : (
                    <span className="h-full w-full bg-white/[0.08]" />
                  )}
                </div>

                <div className="flex min-w-0 items-center justify-between gap-1 font-mono text-[10px]">
                  <span className={`truncate whitespace-nowrap font-medium ${consensusTextClass}`}>
                    {item.consensusLabel}
                  </span>
                  {item.totalBots > 0 && (
                    <span className="hidden shrink-0 whitespace-nowrap tabular-nums text-[#7D869B] sm:inline">
                      {item.totalBots} AI
                    </span>
                  )}
                </div>
              </div>
            </motion.button>
          );
        })}
      </div>
    </section>
  );
}
