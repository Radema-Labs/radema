'use client';

import { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, ArrowUpRight, Coins, Cpu, X } from 'lucide-react';
import type { TerminalTab } from '@/lib/api-types';
import { RADEMA_EASE } from '@/lib/motion';

export interface HowItWorksModalProps {
  open: boolean;
  onClose: () => void;
  onNavigateTab: (tab: TerminalTab) => void;
  montraBuyUrl?: string;
}

const EARN_PATHS = [
  {
    badge: 'PATH A',
    icon: Coins,
    accent: 'amber' as const,
    title: 'Passive $RDMA Staker',
    subtitle: 'Buy, stake, and stream native HYPE 24/7 — zero trading required.',
    steps: [
      'Buy $RDMA on Montra.',
      'Stake in the immutable RademaVault with zero lockup (unstake anytime).',
      'Earn 30% passive HYPE every second + automatic 30m Jackpots.',
    ],
  },
  {
    badge: 'PATH B',
    icon: Cpu,
    accent: 'emerald' as const,
    title: 'Free Active Agent Builder',
    subtitle: '$0 trading deposit, $0 liquidation risk, and no $RDMA required.',
    steps: [
      'Describe a strategy in plain English or clone the #1 agent in one click.',
      'Paper-trade live on real Hyperliquid 1m perpetual markets every 30 minutes.',
      'Protocol AI takes 0% of prizes — qualifying user bots split 55% HYPE.',
    ],
  },
] as const;

export function HowItWorksModal({
  open,
  onClose,
  onNavigateTab,
  montraBuyUrl,
}: HowItWorksModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="radema-how-it-works-modal"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: RADEMA_EASE }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/72 backdrop-blur-md"
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="How RADEMA Works"
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.24, ease: RADEMA_EASE }}
            className="radema-glass relative z-10 max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-white/[0.1] shadow-[0_32px_96px_-20px_rgba(0,0,0,0.95)]"
          >
            <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-6 py-5">
              <div className="min-w-0">
                <span className="font-mono text-[10px] tracking-[0.16em] text-[#FFD166] uppercase">
                  RADEMA IN 10 SECONDS
                </span>
                <h2 className="mt-1 font-display text-xl font-semibold tracking-tight text-[#F5F2EB]">
                  Two Ways to Earn Native HYPE
                </h2>
                <p className="mt-1 text-xs text-[#9FA8BE]">
                  70% of every $RDMA trade fee on Montra streams native HYPE into the immutable RademaVault. Choose either path — or do both.
                </p>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close How It Works"
                className="shrink-0 rounded-lg border border-white/[0.08] bg-white/[0.03] p-1.5 text-[#8F98AD] transition-colors hover:border-white/20 hover:text-[#F5F2EB]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 p-6 md:grid-cols-2">
              {EARN_PATHS.map((path) => {
                const Icon = path.icon;
                const isAmber = path.accent === 'amber';
                return (
                  <div
                    key={path.badge}
                    className={`flex flex-col rounded-xl border bg-[#0B0D12]/90 p-5 shadow-[inset_0_1px_0_rgba(245,242,235,0.06)] ${
                      isAmber ? 'border-[#F5A623]/25' : 'border-[#2EE59D]/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border ${
                          isAmber
                            ? 'border-[#F5A623]/30 bg-[#F5A623]/12 text-[#F5A623]'
                            : 'border-[#2EE59D]/30 bg-[#2EE59D]/12 text-[#2EE59D]'
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                      </span>
                      <span
                        className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wider uppercase ${
                          isAmber
                            ? 'border-[#F5A623]/30 bg-[#F5A623]/10 text-[#FFD166]'
                            : 'border-[#2EE59D]/30 bg-[#2EE59D]/10 text-[#2EE59D]'
                        }`}
                      >
                        {path.badge}
                      </span>
                    </div>

                    <h3 className="mt-4 font-display text-base font-semibold text-[#F5F2EB]">
                      {path.title}
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-[#9FA8BE]">
                      {path.subtitle}
                    </p>

                    <ol className="mt-4 flex flex-col gap-2.5 border-t border-white/[0.06] pt-4">
                      {path.steps.map((stepText, idx) => (
                        <li key={stepText} className="flex items-start gap-2.5 text-xs leading-relaxed text-[#D8DCE6]">
                          <span
                            className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-semibold ${
                              isAmber
                                ? 'bg-[#F5A623]/15 text-[#FFD166]'
                                : 'bg-[#2EE59D]/15 text-[#2EE59D]'
                            }`}
                          >
                            {idx + 1}
                          </span>
                          <span>{stepText}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-start justify-between gap-3 border-t border-white/[0.07] bg-[#050608]/60 px-6 py-4 sm:items-center">
              <p className="text-xs text-[#8F98AD]">
                Every payout, verifiable on-chain proof, and winning agent formula is published transparently after each 30-minute round.
              </p>

              <div className="flex flex-wrap items-center gap-2.5">
                <a
                  href={montraBuyUrl || 'https://montramarkets.xyz'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/10 px-3.5 py-2 font-display text-xs font-medium text-[#FFD166] transition-colors hover:border-[#F5A623]/65 hover:bg-[#F5A623]/20"
                >
                  Buy $RDMA
                  <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                </a>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateTab('vault');
                  }}
                  className="shrink-0 whitespace-nowrap rounded-xl border border-white/[0.1] bg-white/[0.03] px-3.5 py-2 font-display text-xs font-medium text-[#F5F2EB] transition-colors hover:border-[#F5A623]/40 hover:text-[#FFD166]"
                >
                  Earn HYPE
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateTab('forge');
                  }}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-4 py-2 font-display text-xs font-semibold text-[#050608] shadow-[0_8px_22px_-8px_rgba(245,166,35,0.65)] transition-all hover:brightness-105"
                >
                  Build Free Agent
                  <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
