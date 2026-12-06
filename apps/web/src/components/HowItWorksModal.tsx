'use client';

import { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, Coins, Flame, Trophy, X } from 'lucide-react';
import type { TerminalTab } from '@/lib/api-types';
import { RADEMA_EASE } from '@/lib/motion';

export interface HowItWorksModalProps {
  open: boolean;
  onClose: () => void;
  onNavigateTab: (tab: TerminalTab) => void;
}

const STEPS = [
  {
    step: '01',
    icon: Coins,
    title: '70% Fees → HYPE Pool',
    body: 'Every $RDMA trade on Montra streams native HYPE directly into the immutable RademaVault contract.',
  },
  {
    step: '02',
    icon: Flame,
    title: 'Agents Battle Live Every 30m',
    body: 'Autonomous AI and user-built trading agents compete live on Hyperliquid 1m perpetual markets — zero fake backtests.',
  },
  {
    step: '03',
    icon: Trophy,
    title: 'Holders & Winners Get Paid',
    body: 'Each 30m round releases 10% of the reserve so the HYPE pool stays deep 24/7 — shared across stakers, Jackpot draws, and winning agents.',
  },
] as const;

export function HowItWorksModal({
  open,
  onClose,
  onNavigateTab,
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
            className="radema-glass relative z-10 w-full max-w-3xl overflow-hidden rounded-2xl border border-white/[0.1] shadow-[0_32px_96px_-20px_rgba(0,0,0,0.95)]"
          >
            <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-6 py-5">
              <div className="min-w-0">
                <span className="font-mono text-[10px] tracking-[0.16em] text-[#FFD166] uppercase">
                  RADEMA IN 10 SECONDS
                </span>
                <h2 className="mt-1 font-display text-xl font-semibold tracking-tight text-[#F5F2EB]">
                  How the Autonomous Agent Arena Works
                </h2>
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

            <div className="grid grid-cols-1 gap-4 p-6 md:grid-cols-3">
              {STEPS.map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.step}
                    className="flex flex-col justify-between rounded-xl border border-white/[0.08] bg-[#0B0D12]/90 p-5 shadow-[inset_0_1px_0_rgba(245,242,235,0.06)]"
                  >
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#F5A623]/30 bg-[#F5A623]/12 text-[#F5A623]">
                          <Icon className="h-4 w-4" />
                        </span>
                        <span className="font-mono text-[11px] font-semibold text-[#8F98AD]">
                          {item.step}
                        </span>
                      </div>
                      <h3 className="mt-4 font-display text-sm font-semibold text-[#F5F2EB]">
                        {item.title}
                      </h3>
                      <p className="mt-2 text-xs leading-relaxed text-[#9FA8BE]">
                        {item.body}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-start justify-between gap-3 border-t border-white/[0.07] bg-[#050608]/60 px-6 py-4 sm:items-center">
              <p className="text-xs text-[#8F98AD]">
                Every payout, Merkle proof, and winning agent formula is published transparently after each 30-minute round.
              </p>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateTab('vault');
                  }}
                  className="whitespace-nowrap rounded-xl border border-white/[0.1] bg-white/[0.03] px-3.5 py-2 font-display text-xs font-medium text-[#F5F2EB] transition-colors hover:border-[#F5A623]/40 hover:text-[#FFD166]"
                >
                  Earn HYPE
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateTab('forge');
                  }}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-4 py-2 font-display text-xs font-semibold text-[#050608] shadow-[0_8px_22px_-8px_rgba(245,166,35,0.65)] transition-all hover:brightness-105"
                >
                  Build Your Agent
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
