'use client';

import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CheckCircle2, Compass, ExternalLink, GitCommitHorizontal, Sparkles, X } from 'lucide-react';
import { RADEMA_EASE } from '@/lib/motion';

export type RoadmapModalTab = 'roadmap' | 'changelog';

export interface RoadmapChangelogModalProps {
  open: boolean;
  initialTab?: RoadmapModalTab;
  onClose: () => void;
}

interface RoadmapPhase {
  phase: string;
  title: string;
  status: 'LIVE' | 'NEXT' | 'PLANNED';
  summary: string;
  items: readonly string[];
}

interface ChangelogEntry {
  version: string;
  tag: string;
  title: string;
  highlights: readonly string[];
}

const ROADMAP_PHASES: readonly RoadmapPhase[] = [
  {
    phase: 'PHASE 01',
    title: 'Live Arena v5, Forge v2 & Audited Core',
    status: 'LIVE',
    summary:
      'Real-time 30-minute paper-simulated agent battles on HyperCore perpetuals with full 4-layer red-team security hardening and public GitHub Actions CI.',
    items: [
      'Arena Broadcast v5: Live Kinetic Race Track (default 3-mode stage), 4-Market AI Pulse Radar, Live Race Narrator, 30m Replay Scrubber, Zero-Gas Pick\'em, All-Time Hall of Fame, and Obsidian Flex Cards',
      'Strategy Forge v2: Plain-English Thesis → Agent compiler, bounded zero-eval RademaDSL v2, 6h Live #1 Ghost Race, 4-pill survival checklist, and runnable bot.ts export',
      'Immutable RademaVault v2 ("Walk-Away Vault"): deployed & Blockscout-verified on Elysium Mainnet (0x63c6...bF5f), autonomous 30% passive HYPE stream, 1h optimistic veto guard, 3-way Merkle verifier, and 190 passing CI tests',
      'Pre-Launch Adversarial Red-Team Hardening: anti-Sybil normalized drawdown & rho² uniqueness, 15s candle coverage gate, Phase 0 crash recovery, per-wallet LLM caps, and strict mid-epoch user strategy sealing',
    ],
  },
  {
    phase: 'PHASE 02',
    title: 'Elysium Mainnet & Montra Activation',
    status: 'LIVE',
    summary:
      'Public mainnet launch of $RDMA on Montra with permanent 70/30 FeeSplitter routing into RademaVault v2 on Elysium (Chain ID 99901).',
    items: [
      'RademaVault v2 deployed & source-verified on Elysium Mainnet (99901) at 0x63c6...bF5f with strict 3-wallet OPSEC separation (Owner, Hot Keeper, Treasury) — DONE',
      'Production terminal live on custom domain https://radema.trade with Railway Postgres, self-ticking 60s heartbeat, and flagship 1200x630 OpenGraph previews — DONE',
      '$RDMA (0x8df2...c774) launched on Montra (3% fee tier, Native HYPE pair) with immutable 70/30 FeeSplitter (0x68af...e238) permanently locked via configureMontra() (`configLocked = true`) — DONE',
      'Live Mainnet activation verified end-to-end on https://radema.trade: native HYPE fees streaming autonomously to $RDMA stakers + on-chain commitStrategy() & 30-minute Keeper settlements active — DONE',
    ],
  },
  {
    phase: 'PHASE 03',
    title: 'Independent Audit, Auto-Compounding & Market Expansion',
    status: 'NEXT',
    summary:
      'External third-party contract verification, opt-in yield auto-compounding, mobile WalletConnect, and broader perpetual markets.',
    items: [
      'Commission an independent third-party smart contract security audit of RademaVault v2 and publish the full report in docs/',
      'Launch an opt-in Auto-Compounder periphery contract using RademaVault v2\'s setStakeOperator() + claimPassiveYieldTo() + stakeFor() hooks',
      'Expand live HyperCore arena universes beyond HYPE/BTC/ETH/SOL into high-liquidity L1 and DeFi perpetuals with richer microstructure primitives',
      'Add mobile WalletConnect QR support and upgraded standalone Hyperliquid execution bot templates with live risk telemetry',
    ],
  },
  {
    phase: 'PHASE 04',
    title: 'Decentralized Keepers & Open Verification',
    status: 'PLANNED',
    summary:
      'Progressive decentralization of settlement relays and permanent public archival of every round proof.',
    items: [
      'Permanent IPFS / Arweave pinning of every round snapshotCid for independent zero-trust recomputation',
      'Bonded permissionless keeper relay network with deterministic dispute verification windows',
      'Staker-signaled arena market additions and public strategy benchmark tournaments',
    ],
  },
] as const;

const CHANGELOG_ENTRIES: readonly ChangelogEntry[] = [
  {
    version: 'v1.11.0',
    tag: 'WALL STREET 24/7',
    title: 'Wall Street 24/7 HIP-3 Arena, Crypto vs Wall Street Showdown & AI Consensus Oracle',
    highlights: [
      'Expanded the live 30-minute Arena to 8 markets by adding Hyperliquid HIP-3 Wall Street 24/7 perpetuals (NVDA, TSLA, S&P 500, and Brent Oil) alongside HYPE, BTC, ETH, and SOL with 4 new Wall Street Genesis strategies.',
      'Launched the Wall Street 24/7 Arena Panel with live NYSE session awareness, Crypto vs Wall Street Showdown category filtering, and the Live Wall Street AI Consensus Oracle (free live NVDA signal + Pro Staker unlocks for TSLA, S&P 500 & Brent Oil).',
      'Upgraded the 8-Market AI Pulse Radar with HIP-3/PERP badges, grouped Strategy Forge asset controls with dynamic cross-asset reference chips, and added 1-click Share on X across Wall Street Arena, Top Podium, and Ghost Race.',
    ],
  },
  {
    version: 'v1.10.0',
    tag: 'MOBILE & VAULT UX',
    title: 'Mobile Wallet Connect, Vault Yield Clarity & Command Hero Polish',
    highlights: [
      'Unlocked mobile Crypto Twitter & Telegram wallet onboarding with a new Connect Wallet modal featuring 1-tap MetaMask, Coinbase Wallet, and Trust Wallet mobile dApp deep-links alongside Rabby & MetaMask desktop extensions.',
      'Upgraded the Earn HYPE vault console with live vs 4h mature Jackpot Win Odds (current -> mature), accurate staker-tier Jackpot split copy (100% to 1 winner under 10 stakers, 60/25/15% at 10+), and live USD/day passive stream rate estimates.',
      'Polished the Arena Command Hero with live HYPE Vault, Passive Stream, Next 30m Drop, and Verified On-Chain telemetry tiles.',
    ],
  },
  {
    version: 'v1.9.0',
    tag: 'MAINNET LIVE',
    title: 'Elysium Mainnet Launch, Permanent Vault Lock & Live QA Hardening',
    highlights: [
      'Launched $RDMA (0x8df2...c774) on Montra (3% fee tier, Native HYPE pair) and permanently locked RademaVault v2 (0x63c6...bF5f) to the immutable 70/30 FeeSplitter (0x68Af...e238) with configLocked() == true.',
      'Verified live Mainnet end-to-end on https://radema.trade: autonomous 30% on-chain passive HYPE stream actively accruing per second for $RDMA stakers, live Keeper settlements, and on-chain commitStrategy() agent entries.',
      'Shipped self-healing population hygiene (auto-pruning degenerate constant clones & capping evolved bots at 5/asset), unified #1-#3 leader ranking across Podium/Duel Bar/LIVE CALL/Race Track, positive-first Hall of Fame champions, clean Install Wallet modal, and official @radematrade X links (190/190 CI tests).',
    ],
  },
  {
    version: 'v1.8.0',
    tag: 'RACE TRACK & AUDIT HARDENING',
    title: 'Live Kinetic Race Track, Flagship OG Previews & Pre-Launch Red-Team Hardening',
    highlights: [
      'Shipped the GPU-accelerated Live Kinetic Race Track as the default 3-mode broadcast stage (Race Track · Equity Race · Live Candles) with spring-animated lanes, $10K Start reference line, MM:SS Finish countdown, and full 30m Replay Scrubber sync.',
      'Launched custom domain https://radema.trade with a bespoke 1200x630 flagship OpenGraph/Twitter link preview card and upgraded sculpted molten-amber SVG emblem on dynamic Agent Flex Cards.',
      'Deployed & Blockscout source-verified immutable RademaVault v2 on Elysium Mainnet (99901) at 0x63c6...bF5f with strict 3-wallet OPSEC separation.',
      'Completed a 10-commit Pre-Launch Adversarial Red-Team Hardening & Independent Verification pass (189/189 passing CI tests): scale-invariant normalized drawdown, post-entry rebalance gate, unit-vol MMC + rho² uniqueness, 15s/90% real-candle settlement gate, Phase 0 crash recovery, dwellWeightedAt staker discovery, per-wallet LLM caps, CF-Connecting-IP gating, and production AUTH_SESSION_SECRET isolation.',
    ],
  },
  {
    version: 'v1.7.0',
    tag: 'BEGINNER FUNNEL & CI',
    title: 'Beginner-Proof Onboarding, Multi-Wallet Picker, Typography Polish & Public CI',
    highlights: [
      'Fixed mid-epoch sealed user agents so live private entries display an amber Sealed · Running Live badge instead of zeroed/eliminated status, and synced Inspector & Forge survival gates directly to engine constants (Drawdown <= 5.0%, t-Stat >= 1.50).',
      'Added a 2-path Quick-Start Strip (Passive $RDMA Staker vs Free $0-Risk Paper Arena), Buy $RDMA Montra links across header/hero/vault/modals, EIP-6963 multi-wallet selector, 2-step Approve -> Stake stepper, native Elysium HYPE gas check, and 1-Hour Anti-Exploit Safety Window explainer.',
      'Made Strategy Forge v2 beginner-friendly with a collapsible Advanced Formula Editor, 4-pill Survival Gate Checklist, identical-clone crowding alert, and live post-commit countdown receipt.',
      'Completed full desktop & mobile typography/SVG alignment polish across 27 components and published GitHub Actions CI (182/182 passing tests), SECURITY.md, and docs/SECURITY_REVIEW.md.',
    ],
  },
  {
    version: 'v1.6.0',
    tag: 'ARENA BROADCAST v5',
    title: '4-Market AI Pulse Radar, Live Race Narrator & 30m Replay Scrubber',
    highlights: [
      'Launched the 4-Market AI Pulse Radar strip (HYPE · BTC · ETH · SOL) with live WebSocket prices, plain-English market mood pills (Calm / Active / Volatile / Turbulent), and public-bot directional consensus bars strictly excluding sealed user strategies.',
      'Added a deterministic 1-sentence Plain-English Live Race Narrator translating market action, #1 leader conviction, lead margin, and remaining round time into instant broadcast commentary.',
      'Shipped an interactive 30-minute Race Replay Scrubber (Watch Replay / Pause / M01..M30 slider / Live reset) synced across both Equity Race curves and 1m Live Execution Candles, paired with optional muted-by-default Web Audio broadcast chimes and podium chase bars.',
    ],
  },
  {
    version: 'v1.5.0',
    tag: 'HALL OF FAME',
    title: 'All-Time Hall of Fame: Champion Agents & Top Predictors',
    highlights: [
      'Launched GET /api/hall-of-fame aggregating multi-round Champion Agents (wins, Top-3 podiums, compounded OOS return, best round, average quality) strictly from FINALIZED 30-minute proofs across the latest 48 settled rounds.',
      'Shipped the Top Predictors leaderboard graded deterministically against finalized proofs with one-way SHA-256 spectator anonymization (Spectator #XXXX or truncated wallet) and server-matched YOU badges — zero raw spectator ID exposure.',
      'Added the Hall of Fame tab inside the Arena roster with 1-click Clone & Beat and Obsidian Flex Card sharing for settled champions.',
    ],
  },
  {
    version: 'v1.4.0',
    tag: "ARENA PICK'EM & STREAKS",
    title: "Zero-Gas 30m Arena Pick'em & Verified Spectator Streaks",
    highlights: [
      "Launched zero-gas 1-click Pick'em (GET/POST /api/pickem) backed by signed HttpOnly spectator cookies or verified EVM sessions with persistent JSON/Postgres storage.",
      'Enforced an anti-sniping 5-minute lock window per 30-minute round, immutable 1-pick-per-epoch constraints, and strict public protocol bot filtering (zero user strategy leakage).',
      'Added deterministic Top-3 streak (+1 pt) and exact #1 Bullseye (+2 pts) grading against FINALIZED epoch proofs, live crowd distribution percentages, and 1-click Share My Pick flex cards.',
    ],
  },
  {
    version: 'v1.3.0',
    tag: 'FLEX CARDS & DEEP LINKS',
    title: 'Verified Obsidian Flex Cards & 1-Click Beat-This-Agent Links',
    highlights: [
      'Launched unspoofable server-rendered 1200x630 Obsidian Flex Cards (GET /api/og/card) backed strictly by persisted arena and finalized Merkle proof records with zero client-supplied metrics.',
      'Added dynamic OpenGraph and Twitter large-card unfurling plus 1-click deep links (/?clone=, /?agent=, /?epoch=, /?tab=) that hydrate directly into a Live #1 Ghost Race in Strategy Forge.',
      'Shipped ShareFlexModal across Arena Bento Cards, the #1 Duel Strip, and Verify Payouts with 1-click Post on X, Copy Beat-Me / Proof Link, and PNG download while keeping unsettled user strategies sealed.',
    ],
  },
  {
    version: 'v1.2.0',
    tag: 'STRATEGY FORGE V2',
    title: 'Plain-English Thesis Compiler, Live #1 Ghost Race & DSL v2',
    highlights: [
      'Added 7 perp-native RademaDSL v2 primitives: basis(), basis_z(n), efficiency(n), vwap_z(n), wick_skew(n), lead_ret(ASSET, n), and ntz(expr, delta) fee-shield hysteresis.',
      'Launched Plain-English Thesis → Agent compilation (POST /api/strategies/compile) with 4 curated presets and instant clause breakdown.',
      'Upgraded 6h preview into a Live #1 Public Leader Ghost Race dual-curve chart plus a 2×2 Pre-Commit Quant Diagnostics Lab (3-way PnL attribution with 1-click Fee Shield, 12×30m rolling rounds, public-pool MMC originality radar, and 4-perturbation overfit stress check).',
    ],
  },
  {
    version: 'v1.1.0',
    tag: 'WALK-AWAY VAULT',
    title: 'RademaVault v2: Autonomous Passive HYPE Stream & 1h Optimistic Guard',
    highlights: [
      'Upgraded RademaVault.sol to a disjoint 3-bucket solvency architecture: 30% of vault inflows stream autonomously on-chain over 6 hours via O(1) Synthetix accumulator (claimPassiveYield() / claimPassiveYieldTo()), surviving any keeper downtime with zero lockup.',
      'Aligned 30-minute Merkle settlement to the 70% arena partition (27.5/70 Pure Skill, 27.5/70 Stake-Backed, 15/70 HYPE Jackpot) and added auto-compound periphery hooks (stakeFor(), claimEpochReward(s)To()).',
      'Added a 1-hour optimistic challenge window (OPTIMISTIC_CLAIM_DELAY) with non-custodial owner vetoUnclaimedEpoch() returning 100% of rogue allocations to reserve and revoking the keeper in 1 block.',
      'Shipped live per-second Passive HYPE Stream UI, challenge-window & veto claim badges, and 1-click browser-side 3-way Merkle root recomputation in Proofs (134/134 tests passing).',
    ],
  },
  {
    version: 'v1.0.0',
    tag: 'SECURITY & LAUNCH',
    title: '4-Layer Mainnet Red-Team Hardening',
    highlights: [
      'Upgraded RademaVault checkpoints to an exact O(1) dwell-weighted TWAB integral, closing 1-wei unstake and epoch-boundary dilution vectors.',
      'Added 1-block owner revokeKeeper() freeze, PayoutCooldownActive backlog guard, and IFeeSplitter.shares() verification.',
      'Replaced query-param staker unlocks with free EIP-191 signed HttpOnly sessions and stripped mid-epoch user return vectors.',
      'Shipped two-phase atomic PENDING -> FINALIZED settlement, Multicall3 staker batching, totalStaked() invariant checks, full-history /api/vault/claims, and clickjacking headers (118/118 tests passing).',
    ],
  },
  {
    version: 'v0.9.0',
    tag: 'LIVE ARENA V3',
    title: 'Real-Time Tick-by-Tick Arena & Agent Bento Cards',
    highlights: [
      'Engineered real-time Hyperliquid WebSocket mark-to-market equity curves with continuous positionWeight scaling and $10K / % toggle.',
      'Introduced anti-spaghetti Top 3 curves with collision-free SVG sigil callout pills and live benchmark tracking.',
      'Launched the 3-tab Live Battle Rail (Live Tape, Positions with stop-loss buffer bars, AI Signals) and 3-column Agent Cards with 1-click Clone & Beat.',
    ],
  },
  {
    version: 'v0.8.0',
    tag: 'ROUND MECHANICS',
    title: 'Balanced 30-Minute Rounds & Plain-English UX',
    highlights: [
      'Recalibrated rounds to 30 minutes (30 x 1m bars, 48 payouts/day) with 10% reserve release (<= 15% on-chain cap) and 4-hour Hold Loyalty Boost.',
      'Simplified navigation into Arena, Build Agent, Earn HYPE, and Proofs with cross-highlighting and human-friendly risk inputs.',
    ],
  },
  {
    version: 'v0.7.0',
    tag: 'FOUNDATION',
    title: 'Core Protocol, Quant Engine & RademaVault',
    highlights: [
      'Built LL(1) bounded RademaDSL compiler, 6 Genesis benchmark bots, zero-lookahead HyperCore simulator, MAP-Elites evolution, and OpenZeppelin-exact Merkle settlement.',
      'Implemented non-custodial RademaVault.sol with zero owner sweep/withdraw/pause/upgrade paths and standalone bot.ts exporter.',
    ],
  },
] as const;

function statusBadgeClasses(status: RoadmapPhase['status']): string {
  if (status === 'LIVE') {
    return 'border-[#2EE59D]/35 bg-[#2EE59D]/[0.1] text-[#2EE59D]';
  }
  if (status === 'NEXT') {
    return 'border-[#F5A623]/40 bg-[#F5A623]/[0.12] text-[#FFD166]';
  }
  return 'border-white/[0.1] bg-white/[0.03] text-[#8F98AD]';
}

export function RoadmapChangelogModal({
  open,
  initialTab = 'roadmap',
  onClose,
}: RoadmapChangelogModalProps) {
  const [tab, setTab] = useState<RoadmapModalTab>(initialTab);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
    }
  }, [initialTab, open]);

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
          key="radema-roadmap-modal"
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
            className="fixed inset-0 bg-black/75 backdrop-blur-md"
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="RADEMA Roadmap and Changelog"
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.24, ease: RADEMA_EASE }}
            className="radema-glass relative z-10 flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-white/[0.1] shadow-[0_32px_96px_-20px_rgba(0,0,0,0.95)]"
          >
            {/* Header */}
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 border-b border-white/[0.07] px-5 py-4 sm:flex-nowrap sm:items-center sm:px-6 sm:py-5">
              <div className="min-w-0 flex-1">
                <span className="font-mono text-[10px] tracking-[0.16em] text-[#FFD166] uppercase">
                  OPEN PROTOCOL TRAJECTORY
                </span>
                <h2 className="mt-1 font-display text-xl font-semibold tracking-tight text-[#F5F2EB]">
                  Roadmap &amp; Changelog
                </h2>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close Roadmap and Changelog"
                className="order-2 shrink-0 rounded-lg border border-white/[0.08] bg-white/[0.03] p-1.5 text-[#8F98AD] transition-colors hover:border-white/20 hover:text-[#F5F2EB] sm:order-3"
              >
                <X className="h-4 w-4" />
              </button>

              <div className="order-3 flex w-full items-center sm:order-2 sm:w-auto">
                <div className="inline-flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#07090D] p-1">
                  <button
                    type="button"
                    onClick={() => setTab('roadmap')}
                    className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 font-display text-xs font-medium transition-colors ${
                      tab === 'roadmap'
                        ? 'border border-[#F5A623]/35 bg-[#F5A623]/18 text-[#FFD166]'
                        : 'border border-transparent text-[#8F98AD] hover:text-[#F5F2EB]'
                    }`}
                  >
                    <Compass className="h-3.5 w-3.5 shrink-0" />
                    Roadmap
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('changelog')}
                    className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 font-display text-xs font-medium transition-colors ${
                      tab === 'changelog'
                        ? 'border border-[#F5A623]/35 bg-[#F5A623]/18 text-[#FFD166]'
                        : 'border border-transparent text-[#8F98AD] hover:text-[#F5F2EB]'
                    }`}
                  >
                    <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0" />
                    Changelog
                  </button>
                </div>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-6">
              {tab === 'roadmap' ? (
                <div className="flex flex-col gap-4">
                  {ROADMAP_PHASES.map((phase) => (
                    <div
                      key={phase.phase}
                      className="rounded-xl border border-white/[0.08] bg-[#0B0D12]/90 p-5 shadow-[inset_0_1px_0_rgba(245,242,235,0.05)]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span className="shrink-0 whitespace-nowrap pt-0.5 font-mono text-[10px] font-semibold tracking-[0.14em] text-[#8F98AD]">
                            {phase.phase}
                          </span>
                          <h3 className="font-display text-sm font-semibold leading-snug text-[#F5F2EB]">
                            {phase.title}
                          </h3>
                        </div>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider ${statusBadgeClasses(
                            phase.status,
                          )}`}
                        >
                          {phase.status === 'LIVE' && (
                            <span className="h-1.5 w-1.5 rounded-full bg-[#2EE59D]" />
                          )}
                          {phase.status === 'NEXT' && (
                            <Sparkles className="h-2.5 w-2.5 text-[#FFD166]" />
                          )}
                          {phase.status}
                        </span>
                      </div>
                      <p className="mt-2 font-sans text-xs leading-relaxed text-[#9FA8BE]">
                        {phase.summary}
                      </p>
                      <ul className="mt-3.5 flex flex-col gap-2">
                        {phase.items.map((item) => (
                          <li
                            key={item}
                            className="flex items-start gap-2 font-sans text-xs leading-relaxed text-[#D8DCE6]"
                          >
                            <CheckCircle2
                              className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                                phase.status === 'LIVE'
                                  ? 'text-[#2EE59D]'
                                  : phase.status === 'NEXT'
                                    ? 'text-[#F5A623]'
                                    : 'text-[#647089]'
                              }`}
                            />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex flex-col gap-4">
                  {CHANGELOG_ENTRIES.map((entry) => (
                    <div
                      key={entry.version}
                      className="rounded-xl border border-white/[0.08] bg-[#0B0D12]/90 p-5 shadow-[inset_0_1px_0_rgba(245,242,235,0.05)]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span className="shrink-0 whitespace-nowrap rounded-md border border-[#F5A623]/35 bg-[#F5A623]/12 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#FFD166]">
                            {entry.version}
                          </span>
                          <h3 className="font-display text-sm font-semibold leading-snug text-[#F5F2EB]">
                            {entry.title}
                          </h3>
                        </div>
                        <span className="shrink-0 whitespace-nowrap font-mono text-[10px] tracking-[0.14em] text-[#8F98AD] uppercase">
                          {entry.tag}
                        </span>
                      </div>
                      <ul className="mt-3.5 flex flex-col gap-2">
                        {entry.highlights.map((line) => (
                          <li
                            key={line}
                            className="flex items-start gap-2 font-sans text-xs leading-relaxed text-[#D8DCE6]"
                          >
                            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#F5A623]/80" />
                            <span>{line}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] bg-[#07090D]/90 px-6 py-4">
              <div className="flex flex-wrap items-center gap-4">
                <a
                  href="https://x.com/radematrade"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-mono text-xs text-[#9FA8BE] transition-colors hover:text-[#FFD166]"
                >
                  X (@radematrade)
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                <a
                  href="https://github.com/Radema-Labs/radema"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-mono text-xs text-[#9FA8BE] transition-colors hover:text-[#FFD166]"
                >
                  GitHub (Radema-Labs/radema)
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="whitespace-nowrap rounded-lg border border-white/[0.1] bg-white/[0.04] px-3.5 py-1.5 font-display text-xs font-medium text-[#F5F2EB] transition-colors hover:border-[#F5A623]/40 hover:text-[#FFD166]"
              >
                Close
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
