'use client';

import { useReducedMotion } from 'framer-motion';
import {
  Activity,
  ArrowRight,
  CandlestickChart,
  Cpu,
  Lock,
  Shield,
  ShieldCheck,
  ShieldX,
} from 'lucide-react';
import type { AssetSymbol, StrategyOrigin } from '@radema/engine';
import { REDACTED_USER_DSL, type ArenaUnitMode, type CloneTemplate } from '@/lib/api-types';
import type { AgentBrainSnapshot } from '@/lib/repo/types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';
import type { LiveAgentMetrics } from '@/lib/hooks/useLiveArenaMetrics';
import { formatAssetPrice, formatSignedPct, formatSignedUsd } from '@/lib/format';
import { AgentSigil, getAgentAccentColor, getAgentPlainBio } from './AgentSigil';

export interface AgentBrainVisualizerProps {
  strategyId: string;
  name: string;
  asset: AssetSymbol;
  origin: StrategyOrigin;
  passedGate: boolean;
  scored: PublicScoredStrategy | null;
  agentBrain: AgentBrainSnapshot | null;
  liveMetrics: LiveAgentMetrics | null;
  unitMode: ArenaUnitMode;
  onViewLiveCandles?: (asset: AssetSymbol, botId: string) => void;
  onCloneAgent?: (template: CloneTemplate) => void;
}

export function AgentBrainVisualizer({
  strategyId,
  name,
  asset,
  origin,
  passedGate,
  scored,
  agentBrain,
  liveMetrics,
  unitMode,
  onViewLiveCandles,
  onCloneAgent,
}: AgentBrainVisualizerProps) {
  const prefersReducedMotion = useReducedMotion();
  const accent = getAgentAccentColor(strategyId);

  // Strict privacy guard: sealed user agents NEVER expose mid-epoch sensors or signals
  if (origin === 'user') {
    return (
      <section className="rounded-2xl border border-[#F5A623]/35 bg-gradient-to-br from-[#F5A623]/[0.09] via-[#0B0D12]/95 to-[#050608]/95 p-5 shadow-[inset_0_1px_0_rgba(255,209,102,0.18)]">
        <div className="flex items-start gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#F5A623]/40 bg-[#F5A623]/15 text-[#FFD166]">
            <Lock className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#F5A623]/40 bg-[#F5A623]/12 px-2.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-[#FFD166]">
              COMMIT-REVEAL PRIVACY SHIELD
            </div>
            <h4 className="mt-2 font-display text-sm font-semibold text-[#F5F2EB]">
              Sealed Until Round Settlement — Zero Front-Running
            </h4>
            <p className="mt-1.5 text-xs leading-relaxed text-[#9FA8BE]">
              This user-submitted {asset} strategy is cryptographically sealed on-chain for the active
              30-minute round. Live sensor readings, directional conviction, per-bar fills, and
              RademaDSL logic remain hidden from all participants — including unlocked stakers —
              until the epoch settles and publishes verifiable Merkle proofs.
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (!agentBrain) {
    return (
      <section className="rounded-2xl border border-white/[0.08] bg-[#0B0D12]/80 p-5 text-center">
        <Cpu className="mx-auto h-5 w-5 text-[#F5A623]/70" />
        <p className="mt-2 font-display text-sm font-semibold text-[#F5F2EB]">
          X-Ray Brain Syncing
        </p>
        <p className="mt-1 text-xs text-[#8F98AD]">
          Real-time AST feature telemetry populates on the next 1-minute HyperCore evaluation tick.
        </p>
      </section>
    );
  }

  const conviction = Number.isFinite(agentBrain.conviction) ? agentBrain.conviction : 0;
  const convictionPct = Math.round(Math.abs(conviction) * 100);
  const livePosition = liveMetrics?.hasLiveAnchor ? liveMetrics.livePosition : agentBrain.livePosition;
  const weightPct = liveMetrics?.hasLiveAnchor
    ? Math.round(Math.abs(liveMetrics.positionWeight) * 100)
    : convictionPct;
  const canClone =
    Boolean(onCloneAgent) &&
    scored !== null &&
    scored.genome.dsl !== REDACTED_USER_DSL &&
    scored.genome.dsl.trim().length > 0;

  // Semi-circular conviction arc geometry (180 deg: -1 = left crimson, 0 = top neutral, +1 = right emerald)
  const clampedConv = Math.max(-1, Math.min(1, conviction));
  const needleAngleDeg = clampedConv * 84; // -84 to +84 degrees from vertical top
  const convColor =
    livePosition > 0 ? '#2EE59D' : livePosition < 0 ? '#FF4D6D' : '#8F98AD';
  const archetypeText = scored ? getAgentPlainBio(scored) : `${asset} systematic protocol agent`;

  const stopBuffer = liveMetrics?.stopBufferPct ?? null;
  const stopShieldColor =
    stopBuffer === null
      ? 'bg-white/20'
      : stopBuffer > 55
        ? 'bg-gradient-to-r from-[#10B981] to-[#2EE59D]'
        : stopBuffer > 25
          ? 'bg-gradient-to-r from-[#F5A623] to-[#FFD166]'
          : 'bg-gradient-to-r from-[#F43F5E] to-[#FF4D6D]';

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-[#F5A623]/25 bg-gradient-to-b from-[#0F1219]/95 via-[#0B0D12]/95 to-[#050608]/95 p-4 shadow-[inset_0_1px_0_rgba(255,209,102,0.14)] sm:p-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Cpu className="h-4 w-4 text-[#F5A623]" />
          <span className="font-mono text-[10.5px] font-semibold tracking-[0.14em] text-[#FFD166] uppercase">
            X-Ray AI Brain · Live AST Telemetry
          </span>
        </div>
        <span className="font-mono text-[10px] text-[#8F98AD]">
          Dominant Driver:{' '}
          <strong className="text-[#F5F2EB]">{agentBrain.dominantDriver}</strong>
        </span>
      </div>

      {/* Plain-English Live Thought Banner */}
      <div className="rounded-xl border border-[#F5A623]/30 bg-[#F5A623]/[0.07] px-3.5 py-3 shadow-[inset_0_1px_0_rgba(255,209,102,0.18)]">
        <div className="flex items-center gap-1.5 font-mono text-[9.5px] font-semibold tracking-[0.14em] text-[#FFD166] uppercase">
          <Activity className="h-3 w-3 text-[#F5A623]" />
          Live Decision Thought
        </div>
        <p className="mt-1.5 text-xs leading-relaxed font-medium text-[#F5F2EB]">
          {agentBrain.plainThought}
        </p>
      </div>

      {/* 3-Column Responsive Neural-Flow Architecture */}
      <div className="relative grid grid-cols-1 gap-3 md:grid-cols-12 md:items-stretch">
        {/* Subtle Desktop SVG Neural Conduits */}
        <svg
          aria-hidden="true"
          viewBox="0 0 600 180"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 z-0 hidden h-full w-full md:block"
        >
          <path
            d="M 192 64 C 200 64, 200 90, 208 90"
            fill="none"
            stroke="rgba(245, 166, 35, 0.45)"
            strokeWidth="1.5"
            strokeDasharray={prefersReducedMotion ? undefined : '3 3'}
          />
          <path
            d="M 192 116 C 200 116, 200 90, 208 90"
            fill="none"
            stroke="rgba(245, 166, 35, 0.38)"
            strokeWidth="1.5"
            strokeDasharray={prefersReducedMotion ? undefined : '3 3'}
          />
          <path
            d="M 392 90 L 408 90"
            fill="none"
            stroke={convColor}
            strokeOpacity="0.65"
            strokeWidth="1.8"
            strokeDasharray={prefersReducedMotion ? undefined : '3 3'}
          />
        </svg>

        {/* Column 1: Live Market Sensors */}
        <div className="relative z-10 flex flex-col gap-2 rounded-xl border border-white/[0.07] bg-[#050608]/85 p-3 md:col-span-4">
          <div className="font-mono text-[9.5px] font-semibold tracking-[0.12em] text-[#8F98AD] uppercase">
            1. Live Market Sensors
          </div>
          {agentBrain.inputs.length === 0 ? (
            <div className="flex flex-1 items-center justify-center py-6 font-mono text-[11px] text-[#8F98AD]">
              Constant-rule AST
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {agentBrain.inputs.map((input) => {
                const barWidth = Math.min(50, Math.abs(input.normalized) * 50);
                const valColor =
                  input.polarity === 'bullish'
                    ? 'text-[#2EE59D]'
                    : input.polarity === 'bearish'
                      ? 'text-[#FF4D6D]'
                      : 'text-[#C5CCD9]';
                const fillClass =
                  input.polarity === 'bullish'
                    ? 'bg-[#2EE59D]'
                    : input.polarity === 'bearish'
                      ? 'bg-[#FF4D6D]'
                      : 'bg-[#F5A623]';

                return (
                  <div
                    key={input.key}
                    className="rounded-lg border border-white/[0.06] bg-[#0B0D12]/90 px-2.5 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-display text-[11px] font-medium text-[#C5CCD9]">
                        {input.label}
                      </span>
                      <span className={`shrink-0 font-mono text-[11px] font-semibold tabular-nums ${valColor}`}>
                        {input.displayValue}
                      </span>
                    </div>
                    <div className="relative mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                      <div className="absolute top-0 bottom-0 left-1/2 w-px bg-white/20" />
                      {input.normalized >= 0 ? (
                        <div
                          className={`absolute top-0 bottom-0 left-1/2 rounded-r-full ${fillClass}`}
                          style={{ width: `${barWidth}%` }}
                        />
                      ) : (
                        <div
                          className={`absolute top-0 bottom-0 rounded-l-full ${fillClass}`}
                          style={{
                            left: `${50 - barWidth}%`,
                            width: `${barWidth}%`,
                          }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Column 2: Decision Core & Conviction Meter */}
        <div className="relative z-10 flex flex-col items-center justify-between gap-2.5 rounded-xl border border-white/[0.07] bg-[#050608]/85 p-3 text-center md:col-span-4">
          <div className="font-mono text-[9.5px] font-semibold tracking-[0.12em] text-[#8F98AD] uppercase">
            2. Decision Core
          </div>

          {/* Bipolar Semi-Circular Conviction Gauge */}
          <div className="flex flex-col items-center">
            <svg width="136" height="82" viewBox="0 0 136 82" aria-label="Conviction gauge">
              {/* Background Arc */}
              <path
                d="M 16 70 A 52 52 0 0 1 120 70"
                fill="none"
                stroke="rgba(245, 242, 235, 0.1)"
                strokeWidth="8"
                strokeLinecap="round"
              />
              {/* Left Bearish Zone Hint */}
              <path
                d="M 16 70 A 52 52 0 0 1 68 18"
                fill="none"
                stroke="#F43F5E"
                strokeOpacity="0.28"
                strokeWidth="8"
                strokeLinecap="round"
              />
              {/* Right Bullish Zone Hint */}
              <path
                d="M 68 18 A 52 52 0 0 1 120 70"
                fill="none"
                stroke="#10B981"
                strokeOpacity="0.28"
                strokeWidth="8"
                strokeLinecap="round"
              />
              {/* Needle */}
              <g transform={`rotate(${needleAngleDeg} 68 70)`}>
                <line
                  x1="68"
                  y1="70"
                  x2="68"
                  y2="24"
                  stroke={convColor}
                  strokeWidth="2.4"
                  strokeLinecap="round"
                />
              </g>
              <circle cx="68" cy="70" r="5" fill="#0B0D12" stroke={convColor} strokeWidth="2.2" />
            </svg>

            <div className="mx-auto -mt-1 flex w-[136px] items-center justify-between px-1 font-mono text-[9px] text-[#8F98AD]">
              <span className="text-[#FF4D6D]">-100%</span>
              <span>FLAT</span>
              <span className="text-[#2EE59D]">+100%</span>
            </div>

            <div className="mt-2 flex items-center gap-2">
              <AgentSigil strategyId={strategyId} size={24} />
              <div className="text-left">
                <div className="font-mono text-xs font-bold tabular-nums" style={{ color: convColor }}>
                  {conviction > 0 ? '+' : ''}
                  {Math.round(conviction * 100)}% CONVICTION
                </div>
                <div className="max-w-[136px] truncate font-mono text-[9.5px] text-[#8F98AD]" title={archetypeText}>
                  {name}
                </div>
              </div>
            </div>
          </div>

          <span
            className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 font-mono text-[9.5px] leading-none font-semibold ${
              passedGate
                ? 'border-[#10B981]/35 bg-[#10B981]/12 text-[#2EE59D]'
                : 'border-[#F43F5E]/35 bg-[#F43F5E]/12 text-[#FF4D6D]'
            }`}
          >
            {passedGate ? <ShieldCheck className="h-3 w-3" /> : <ShieldX className="h-3 w-3" />}
            {passedGate ? 'PASSING GATE' : 'BELOW GATE'}
          </span>
        </div>

        {/* Column 3: Live Execution & Risk Shield */}
        <div className="relative z-10 flex flex-col justify-between gap-2.5 rounded-xl border border-white/[0.07] bg-[#050608]/85 p-3 md:col-span-4">
          <div className="font-mono text-[9.5px] font-semibold tracking-[0.12em] text-[#8F98AD] uppercase">
            3. Execution &amp; Risk Shield
          </div>

          <div className="space-y-2">
            {/* Active Exposure Pill */}
            <div className="rounded-lg border border-white/[0.06] bg-[#0B0D12]/90 px-2.5 py-2">
              <div className="font-mono text-[9.5px] text-[#8F98AD] uppercase">Active Exposure</div>
              <div
                className={`mt-0.5 font-mono text-xs font-bold tabular-nums ${
                  livePosition > 0
                    ? 'text-[#2EE59D]'
                    : livePosition < 0
                      ? 'text-[#FF4D6D]'
                      : 'text-[#C5CCD9]'
                }`}
              >
                {livePosition > 0
                  ? `LONG ${weightPct}% ${asset}`
                  : livePosition < 0
                    ? `SHORT ${weightPct}% ${asset}`
                    : `FLAT · ${asset}`}
              </div>
            </div>

            {/* Entry -> Live Mark & Unrealized PnL */}
            <div className="rounded-lg border border-white/[0.06] bg-[#0B0D12]/90 px-2.5 py-2 font-mono text-[10.5px] tabular-nums">
              {livePosition !== 0 && liveMetrics ? (
                <>
                  <div className="flex items-center justify-between text-[#8F98AD]">
                    <span>Entry</span>
                    <span className="text-[#F5F2EB]">
                      ${formatAssetPrice(asset, liveMetrics.entryPx)}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[#8F98AD]">
                    <span>Live Mark</span>
                    <span className="text-[#FFD166]">
                      ${formatAssetPrice(asset, liveMetrics.markPx)}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between border-t border-white/[0.06] pt-1">
                    <span className="text-[#8F98AD]">Open PnL</span>
                    <span
                      className={`font-semibold ${
                        liveMetrics.unrealizedDollar >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                      }`}
                    >
                      {unitMode === 'usd'
                        ? formatSignedUsd(liveMetrics.unrealizedDollar, 2)
                        : formatSignedPct(liveMetrics.unrealizedPct, 2)}
                    </span>
                  </div>
                </>
              ) : (
                <div className="text-[#8F98AD]">
                  Zero open risk. Waiting for closed-bar signal trigger on {asset}.
                </div>
              )}
            </div>
          </div>

          {/* Trailing Stop-Loss Shield */}
          <div className="rounded-lg border border-white/[0.06] bg-[#0B0D12]/90 px-2.5 py-2">
            <div className="flex items-center justify-between font-mono text-[9.5px]">
              <span className="inline-flex items-center gap-1 text-[#8F98AD] uppercase">
                <Shield className="h-3 w-3 text-[#F5A623]" />
                Stop Shield
              </span>
              <span className="tabular-nums text-[#F5F2EB]">
                {stopBuffer !== null ? `${Math.round(stopBuffer)}% buffer` : 'Armed'}
              </span>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
              <div
                className={`h-full rounded-full ${stopShieldColor} ${
                  prefersReducedMotion ? '' : 'transition-all duration-300'
                }`}
                style={{ width: `${stopBuffer !== null ? Math.max(4, stopBuffer) : 100}%` }}
              />
            </div>
            {liveMetrics?.stopPrice && (
              <div className="mt-1 flex items-center justify-between font-mono text-[9.5px] text-[#8F98AD] tabular-nums">
                <span>Trigger</span>
                <span className="text-[#FF4D6D]">
                  ${formatAssetPrice(asset, liveMetrics.stopPrice)}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Quick Action Row */}
      <div className="flex flex-wrap items-center gap-2.5 border-t border-white/[0.07] pt-3">
        {onViewLiveCandles && (
          <button
            type="button"
            onClick={() => onViewLiveCandles(asset, strategyId)}
            className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-white/[0.12] bg-white/[0.04] px-3.5 py-2 font-display text-xs font-semibold text-[#F5F2EB] transition-colors hover:border-[#F5A623]/50 hover:bg-[#F5A623]/12 hover:text-[#FFD166]"
          >
            <CandlestickChart className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
            View Live Candles
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </button>
        )}

        {canClone && scored && onCloneAgent && (
          <button
            type="button"
            onClick={() =>
              onCloneAgent({
                sourceName: scored.genome.name,
                asset: scored.genome.asset,
                dsl: scored.genome.dsl,
                stopLossBps: scored.genome.stopLossBps,
                cooldownBars: scored.genome.cooldownBars,
              })
            }
            style={{ borderColor: `${accent}66` }}
            className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border bg-[#F5A623]/15 px-3.5 py-2 font-display text-xs font-semibold text-[#FFD166] transition-all hover:bg-[#F5A623]/25"
          >
            Clone &amp; Beat
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </button>
        )}
      </div>
    </section>
  );
}
