'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import {
  useAccount,
  useBalance,
  useChainId,
  useConnect,
  usePublicClient,
  useSwitchChain,
  useWriteContract,
} from 'wagmi';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Dna,
  ExternalLink,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wallet,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import {
  canonicalPrint,
  computeCommitmentHash,
  CRYPTO_ASSETS,
  DSL_MAX_BYTES,
  DSL_MAX_DEPTH,
  DSL_MAX_NODES,
  DslParseError,
  GENESIS_GENOMES,
  isWallStreetAsset,
  MARKET_SPECS,
  parseRademaDSL,
  THESIS_MAX_CHARS,
  THESIS_STARTER_PRESETS,
  WALL_STREET_ASSETS,
  type AssetSymbol,
  type MutationCandidate,
  type RobustnessCheckId,
  type ThesisClause,
} from '@radema/engine';
import type { TerminalSlotContext } from '@/components/TerminalShell';
import type { PreviewSimulationResult } from '@/lib/runtime/tick-service';
import { RADEMA_VAULT_ABI } from '@/lib/vault-abi';
import { getActiveChain, getExplorerUrl } from '@/lib/chains';
import { formatSignedPct, formatUtcTime, truncateHash } from '@/lib/format';
import { buildWallStreetShareOnXUrl } from '@/lib/wall-street-analytics';
import { PANEL_CONTAINER_VARIANTS, PANEL_VARIANTS, RADEMA_EASE } from '@/lib/motion';
import { useTxToast } from '@/components/TxToastProvider';

interface MutateApiResponse {
  candidate: MutationCandidate;
  canonicalDSL: string;
  astStats: {
    nodes: number;
    depth: number;
  };
  diagnosticBadge: string;
  preview: PreviewSimulationResult | null;
  previewError: string | null;
}

interface CompileApiResponse {
  canonicalDSL: string;
  asset: AssetSymbol;
  stopLossBps: number;
  cooldownBars: number;
  name: string;
  clauses: ThesisClause[];
  tier: 'deterministic' | 'llm';
  rationale?: string;
  astStats: {
    nodes: number;
    depth: number;
  };
}

const ROBUSTNESS_CHECK_LABELS: Record<RobustnessCheckId, string> = {
  lookback_down: '-15% Win',
  lookback_up: '+15% Win',
  fee_stress_1_5x: '1.5× Fee',
  delay_plus_1: '+1 Lag',
};

interface CommitReceiptState {
  epochId: number;
  commitmentHash: `0x${string}`;
  canonicalDSL: string;
  asset: AssetSymbol;
  txHash: `0x${string}`;
}

interface PendingCommitPayload {
  epochId: number;
  wallet: `0x${string}`;
  canonicalDSL: string;
  asset: AssetSymbol;
  stopLossBps: number;
  cooldownBars: number;
  salt: `0x${string}`;
  commitmentHash: `0x${string}`;
  txHash: `0x${string}`;
  name?: string;
  lastError?: string;
}

const PENDING_COMMIT_STORAGE_KEY = 'radema:pending-commits-v2';
const LEGACY_PENDING_COMMIT_KEY = 'radema:pending-strategy-commit';
const COMMIT_RETRY_DELAYS_MS = [1200, 2500] as const;
const ZERO_BYTES32 = `0x${'00'.repeat(32)}`;

const PRESET_COPY: Record<string, { title: string; summary: string }> = {
  'GEN-001': {
    title: 'Funding Reversal',
    summary: 'Fades extreme HYPE funding & short-term price stretches',
  },
  'GEN-002': {
    title: 'Volume Breakout',
    summary: 'Rides HYPE volume spikes with candle buying pressure',
  },
  'GEN-003': {
    title: 'Volatility Trend',
    summary: 'Follows calm BTC trends and throttles down during shocks',
  },
  'GEN-004': {
    title: 'BTC Spread Hedge',
    summary: 'Trades HYPE price gaps relative to BTC moves',
  },
  'GEN-005': {
    title: 'Funding Shock',
    summary: 'Reverses sudden SOL funding spikes, trends in calm markets',
  },
  'GEN-006': {
    title: 'Vol Scalper',
    summary: 'Pairs ETH trend with quick volatility-sized pullbacks',
  },
  'GEN-007': {
    title: 'NVDA/SP500 Beta',
    summary: 'Mean-reverts Nvidia 24/7 moves vs S&P 500 with VWAP & orderflow',
  },
  'GEN-008': {
    title: 'TSLA Wick Reversal',
    summary: 'Fades Tesla 24/7 VWAP stretches confirmed by liquidation wicks',
  },
  'GEN-009': {
    title: 'S&P 500 Trend Drift',
    summary: 'Rides clean S&P 500 24/7 trends and fades choppy macro ranges',
  },
  'GEN-010': {
    title: 'Brent Oil Shock',
    summary: 'Captures 24/7 Brent Oil breakouts on range & volume surges',
  },
};

function isValidPendingCommit(parsed: Partial<PendingCommitPayload>): parsed is PendingCommitPayload {
  return (
    typeof parsed.epochId === 'number' &&
    typeof parsed.wallet === 'string' &&
    typeof parsed.canonicalDSL === 'string' &&
    typeof parsed.asset === 'string' &&
    typeof parsed.stopLossBps === 'number' &&
    typeof parsed.cooldownBars === 'number' &&
    typeof parsed.salt === 'string' &&
    typeof parsed.commitmentHash === 'string' &&
    typeof parsed.txHash === 'string'
  );
}

function pendingCommitKey(wallet: string, epochId: number): string {
  return `${wallet.toLowerCase()}:${epochId}`;
}

function readPendingCommitsMap(): Record<string, PendingCommitPayload> {
  if (typeof window === 'undefined') return {};
  const map: Record<string, PendingCommitPayload> = {};
  try {
    const raw = window.localStorage.getItem(PENDING_COMMIT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, Partial<PendingCommitPayload>>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (v && isValidPendingCommit(v)) {
            map[k] = v;
          }
        }
      }
    }
    // Migrate legacy sessionStorage record if present.
    const legacy = window.sessionStorage.getItem(LEGACY_PENDING_COMMIT_KEY);
    if (legacy) {
      const parsedLegacy = JSON.parse(legacy) as Partial<PendingCommitPayload>;
      if (isValidPendingCommit(parsedLegacy)) {
        const key = pendingCommitKey(parsedLegacy.wallet, parsedLegacy.epochId);
        if (!map[key]) {
          map[key] = parsedLegacy;
        }
      }
      window.sessionStorage.removeItem(LEGACY_PENDING_COMMIT_KEY);
    }
  } catch {
    return {};
  }
  return map;
}

function writePendingCommitsMap(map: Record<string, PendingCommitPayload>): void {
  if (typeof window === 'undefined') return;
  try {
    if (Object.keys(map).length === 0) {
      window.localStorage.removeItem(PENDING_COMMIT_STORAGE_KEY);
    } else {
      window.localStorage.setItem(PENDING_COMMIT_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Storage unavailable (private browsing quota)
  }
}

function upsertPendingCommitInStorage(payload: PendingCommitPayload): void {
  const map = readPendingCommitsMap();
  map[pendingCommitKey(payload.wallet, payload.epochId)] = payload;
  writePendingCommitsMap(map);
}

function removePendingCommitFromStorage(wallet: string, epochId: number): void {
  const map = readPendingCommitsMap();
  const key = pendingCommitKey(wallet, epochId);
  if (key in map) {
    delete map[key];
    writePendingCommitsMap(map);
  }
}

function findMatchingPendingCommit(
  wallet: string | undefined,
  minEpochId: number,
): PendingCommitPayload | null {
  if (!wallet) return null;
  const map = readPendingCommitsMap();
  const walletLower = wallet.toLowerCase();
  let mutated = false;
  let best: PendingCommitPayload | null = null;

  for (const [key, item] of Object.entries(map)) {
    if (minEpochId > 0 && item.epochId < minEpochId) {
      delete map[key];
      mutated = true;
      continue;
    }
    if (item.wallet.toLowerCase() === walletLower) {
      if (!best || item.epochId > best.epochId) {
        best = item;
      }
    }
  }

  if (mutated) {
    writePendingCommitsMap(map);
  }
  return best;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ReferenceChip {
  label: string;
  snippet: string;
  kind: 'feature' | 'operator';
  hint: string;
}

function buildReferenceChips(refAsset: AssetSymbol): ReferenceChip[] {
  return [
    { label: 'ret(n)', snippet: 'ret(12)', kind: 'feature', hint: 'N-bar simple price return (1m bars)' },
    { label: 'ema(n)', snippet: 'ema(18)', kind: 'feature', hint: 'Normalized EMA distance over N bars' },
    { label: 'zscore(n)', snippet: 'zscore(24)', kind: 'feature', hint: 'Rolling price z-score over N bars' },
    { label: 'vol(n)', snippet: 'vol(24)', kind: 'feature', hint: 'Realized return volatility over N bars' },
    { label: 'volume_z(n)', snippet: 'volume_z(24)', kind: 'feature', hint: 'Rolling volume z-score over N bars' },
    { label: 'hl_range(n)', snippet: 'hl_range(12)', kind: 'feature', hint: 'High-low price range estimator' },
    { label: 'pressure(n)', snippet: 'pressure(6)', kind: 'feature', hint: 'Candle close-location buying pressure' },
    { label: 'funding()', snippet: 'funding()', kind: 'feature', hint: 'Current Hyperliquid hourly funding rate (bps)' },
    { label: 'funding_z(n)', snippet: 'funding_z(24)', kind: 'feature', hint: 'Rolling hourly funding z-score' },
    { label: 'funding_delta(n)', snippet: 'funding_delta(4)', kind: 'feature', hint: 'Change in funding rate over N hours' },
    { label: 'basis()', snippet: 'basis()', kind: 'feature', hint: 'Latest settled Hyperliquid perp premium (bps)' },
    { label: 'basis_z(n)', snippet: 'basis_z(24)', kind: 'feature', hint: 'Rolling N-hour z-score of perp basis' },
    { label: 'efficiency(n)', snippet: 'efficiency(18)', kind: 'feature', hint: 'Kaufman trend efficiency ratio [0, 1]' },
    { label: 'vwap_z(n)', snippet: 'vwap_z(24)', kind: 'feature', hint: 'Rolling N-bar VWAP deviation z-score' },
    { label: 'wick_skew(n)', snippet: 'wick_skew(12)', kind: 'feature', hint: 'Rolling lower vs upper candle wick rejection skew' },
    {
      label: `beta_spread(${refAsset}, n)`,
      snippet: `beta_spread(${refAsset}, 24)`,
      kind: 'feature',
      hint: `Price move relative to ${refAsset} rolling beta`,
    },
    {
      label: `lead_ret(${refAsset}, n)`,
      snippet: `lead_ret(${refAsset}, 5)`,
      kind: 'feature',
      hint: `Cross-asset N-bar lead return from ${refAsset}`,
    },
    { label: 'tanh', snippet: 'tanh()', kind: 'operator', hint: 'Smooth position sizing to (-1, 1)' },
    { label: 'clip', snippet: 'clip(, -1, 1)', kind: 'operator', hint: 'Clamp expression to [lo, hi]' },
    { label: 'if_gt', snippet: 'if_gt(, 0, 1, -1)', kind: 'operator', hint: 'Conditional branch: if_gt(a, b, then, else)' },
    { label: 'ntz', snippet: 'ntz(, 0.12)', kind: 'operator', hint: 'Fee-shield deadband hysteresis: holds prior position under delta' },
  ];
}

const CHART_W = 540;
const CHART_H = 216;
const PAD_L = 56;
const PAD_R = 18;
const PAD_T = 16;
const PAD_B = 26;
const PLOT_W = CHART_W - PAD_L - PAD_R;
const PLOT_H = CHART_H - PAD_T - PAD_B;

const TEXT_ENCODER = new TextEncoder();

function generateRandomBytes32(): `0x${string}` {
  const bytes = new Uint8Array(32);
  window.crypto.getRandomValues(bytes);
  let hex = '0x';
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, '0');
  }
  return hex as `0x${string}`;
}

function getReadableError(err: unknown): string {
  if (err instanceof Error) {
    const shortMatch = err.message.match(/Details:\s*([^\n]+)/i);
    const base = shortMatch?.[1] ? shortMatch[1].trim() : err.message;
    const cleaned = base
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !/^Version:\s*/i.test(line) && !/^Docs:\s*/i.test(line))
      .join(' ')
      .replace(/\bVersion:\s*@?[\w/-]+@[\w.-]+/gi, '')
      .trim();
    if (/provider not found|no injected|connector not found/i.test(cleaned)) {
      return 'No browser wallet detected — install Rabby or MetaMask to connect.';
    }
    return (cleaned || 'Unexpected error occurred').slice(0, 160);
  }
  return 'Unexpected error occurred';
}

function formatPctInputFromBps(bps: number): string {
  const pct = bps / 100;
  return Number.isInteger(pct * 10) ? pct.toFixed(1) : pct.toFixed(2);
}

function formatMinutesSeconds(remainingMs: number): string {
  const safeSec = Math.max(0, Math.floor(remainingMs / 1000));
  const minutes = Math.floor(safeSec / 60);
  const seconds = safeSec % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function DiagnosticEquitySvg({
  preview,
  isRunning,
}: {
  preview: PreviewSimulationResult | null;
  isRunning: boolean;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const prefersReducedMotion = useReducedMotion();

  const model = useMemo(() => {
    if (!preview || preview.equityCurve.length < 2) return null;
    // Normalize strictly against initial equity 1.0 so the curve endpoint matches netReturnPct identically.
    const pctPoints = preview.equityCurve.map((v) => (v - 1) * 100);
    const ghostCurve = preview.ghostLeader?.equityCurve ?? [];
    const hasGhost = ghostCurve.length >= 2;
    const ghostPoints = hasGhost ? ghostCurve.map((v) => (v - 1) * 100) : [];

    let minVal = 0;
    let maxVal = 0;
    for (const p of pctPoints) {
      if (p < minVal) minVal = p;
      if (p > maxVal) maxVal = p;
    }
    for (const gp of ghostPoints) {
      if (gp < minVal) minVal = gp;
      if (gp > maxVal) maxVal = gp;
    }

    const midY = (minVal + maxVal) / 2;
    const halfSpan = Math.max(0.2, (maxVal - minVal) / 2) * 1.16;
    const minY = midY - halfSpan;
    const maxY = midY + halfSpan;
    const spanY = maxY - minY;
    const len = pctPoints.length;
    const denomX = Math.max(1, len - 1);

    const coords: string[] = [];
    for (let i = 0; i < len; i += 1) {
      const x = PAD_L + (i / denomX) * PLOT_W;
      const y = PAD_T + ((maxY - (pctPoints[i] ?? 0)) / spanY) * PLOT_H;
      coords.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`);
    }
    const linePath = coords.join(' ');
    const lastX = PAD_L + PLOT_W;
    const bottomY = PAD_T + PLOT_H;
    const areaPath = `${linePath} L${lastX.toFixed(2)},${bottomY.toFixed(2)} L${PAD_L.toFixed(2)},${bottomY.toFixed(2)} Z`;

    let ghostPath: string | null = null;
    if (hasGhost) {
      const gDenomX = Math.max(1, ghostPoints.length - 1);
      const gCoords: string[] = [];
      for (let i = 0; i < ghostPoints.length; i += 1) {
        const x = PAD_L + (i / gDenomX) * PLOT_W;
        const y = PAD_T + ((maxY - (ghostPoints[i] ?? 0)) / spanY) * PLOT_H;
        gCoords.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`);
      }
      ghostPath = gCoords.join(' ');
    }

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => maxY - t * (maxY - minY));

    return {
      pctPoints,
      ghostPoints,
      ghostPath,
      timestamps: preview.timestamps,
      minY,
      maxY,
      spanY,
      len,
      linePath,
      areaPath,
      yTicks,
      finalPct: pctPoints[len - 1] ?? 0,
      ghostFinalPct: ghostPoints.length > 0 ? (ghostPoints[ghostPoints.length - 1] ?? 0) : null,
      ghostName: preview.ghostLeader?.name ?? null,
      ghostAsset: preview.ghostLeader?.asset ?? null,
      deltaNetReturnPct: preview.ghostLeader?.deltaNetReturnPct ?? null,
      deltaQualityScore: preview.ghostLeader?.deltaQualityScore ?? null,
    };
  }, [preview]);

  const handlePointer = useCallback(
    (clientX: number) => {
      if (!svgRef.current || !model) return;
      const rect = svgRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const svgX = ((clientX - rect.left) / rect.width) * CHART_W;
      const ratio = Math.max(0, Math.min(1, (svgX - PAD_L) / PLOT_W));
      setHoverIdx(Math.round(ratio * (model.len - 1)));
    },
    [model],
  );

  if (isRunning) {
    return <div className="radema-shimmer h-[228px] w-full rounded-xl border border-white/[0.06]" />;
  }

  if (!model) {
    return (
      <div className="flex h-[228px] flex-col items-center justify-center rounded-xl border border-white/[0.06] bg-[#050608]/70 px-4 text-center">
        <Activity className="h-5 w-5 text-[#F5A623]/75" />
        <p className="mt-2 font-display text-sm font-medium text-[#F5F2EB]">
          Ready to Race Arena #1 on Past 6h
        </p>
        <p className="mt-1 max-w-xs text-xs text-[#8F98AD]">
          Simulates live Hyperliquid 1-minute prices including trading fees, slippage, and hourly funding.
        </p>
      </div>
    );
  }

  const getY = (val: number) => PAD_T + ((model.maxY - val) / model.spanY) * PLOT_H;
  const getX = (idx: number) => PAD_L + (idx / Math.max(1, model.len - 1)) * PLOT_W;

  const activeIdx = hoverIdx !== null ? Math.min(model.len - 1, Math.max(0, hoverIdx)) : null;
  const activeVal = activeIdx !== null ? (model.pctPoints[activeIdx] ?? 0) : null;
  const activeGhostIdx =
    activeIdx !== null && model.ghostPoints.length > 0
      ? Math.min(
          model.ghostPoints.length - 1,
          Math.round((activeIdx / Math.max(1, model.len - 1)) * (model.ghostPoints.length - 1)),
        )
      : null;
  const activeGhostVal =
    activeGhostIdx !== null ? (model.ghostPoints[activeGhostIdx] ?? null) : null;
  const activeTs = activeIdx !== null ? model.timestamps[activeIdx] : undefined;

  const displayUserPct = activeVal ?? model.finalPct;
  const displayGhostPct = activeGhostVal ?? model.ghostFinalPct;
  const displayDelta =
    displayGhostPct !== null
      ? displayUserPct - displayGhostPct
      : model.deltaNetReturnPct;

  return (
    <div className="relative select-none rounded-xl border border-white/[0.06] bg-[#050608]/65 p-3">
      {/* Legend + Live #1 Delta Badge */}
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex flex-wrap items-center gap-3 font-mono text-[10px]">
          <span className="inline-flex items-center gap-1.5 text-[#F5F2EB]">
            <span className="inline-block h-0.5 w-3 rounded-full bg-[#F5A623]" />
            Your Draft
            <strong
              className={`tabular-nums ${displayUserPct >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'}`}
            >
              {formatSignedPct(displayUserPct, 2)}
            </strong>
          </span>
          {model.ghostName && displayGhostPct !== null && (
            <span className="inline-flex items-center gap-1.5 text-[#94A3B8]">
              <span className="inline-block h-0 w-3 border-t-[1.5px] border-dashed border-[#94A3B8]" />
              <span className="max-w-[130px] truncate">
                #1 {model.ghostName}
              </span>
              <strong className="tabular-nums text-[#C5CCD9]">
                {formatSignedPct(displayGhostPct, 2)}
              </strong>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 font-mono text-[10px]">
          {activeIdx !== null && activeTs && (
            <span className="tabular-nums text-[#8F98AD]">{formatUtcTime(activeTs)}</span>
          )}
          {displayDelta !== null && (
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-semibold tabular-nums ${
                displayDelta >= 0
                  ? 'border-[#2EE59D]/35 bg-[#2EE59D]/12 text-[#2EE59D]'
                  : 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]'
              }`}
              title={
                model.deltaQualityScore !== null
                  ? `Δ Quality Score vs #1: ${model.deltaQualityScore >= 0 ? '+' : ''}${model.deltaQualityScore.toFixed(2)}`
                  : undefined
              }
            >
              Δ vs #1: {formatSignedPct(displayDelta, 2)}
            </span>
          )}
        </div>
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        className="h-[196px] w-full overflow-visible"
        onMouseMove={(e) => handlePointer(e.clientX)}
        onMouseLeave={() => setHoverIdx(null)}
        onTouchMove={(e) => {
          const touch = e.touches[0];
          if (touch) handlePointer(touch.clientX);
        }}
        onTouchEnd={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="forge-diag-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#F5A623" stopOpacity="0.22" />
            <stop offset="80%" stopColor="#F5A623" stopOpacity="0.02" />
            <stop offset="100%" stopColor="#F5A623" stopOpacity="0" />
          </linearGradient>
        </defs>

        {model.yTicks.map((tick, idx) => {
          const y = getY(tick);
          return (
            <g key={idx}>
              <line
                x1={PAD_L}
                x2={CHART_W - PAD_R}
                y1={y}
                y2={y}
                stroke="rgba(245, 242, 235, 0.05)"
                strokeWidth="1"
              />
              <text
                x={PAD_L - 8}
                y={y}
                textAnchor="end"
                dominantBaseline="central"
                className="fill-[#8F98AD] font-mono text-[9.5px] tabular-nums"
              >
                {formatSignedPct(tick, 2)}
              </text>
            </g>
          );
        })}

        {model.minY <= 0 && model.maxY >= 0 && (
          <line
            x1={PAD_L}
            x2={CHART_W - PAD_R}
            y1={getY(0)}
            y2={getY(0)}
            stroke="rgba(245, 242, 235, 0.16)"
            strokeWidth="1"
            strokeDasharray="2 4"
          />
        )}

        <path d={model.areaPath} fill="url(#forge-diag-fill)" />

        {/* #1 Public Leader Ghost Curve */}
        {model.ghostPath && (
          <motion.path
            key={`ghost-${model.ghostPath.slice(0, 36)}`}
            d={model.ghostPath}
            fill="none"
            stroke="#94A3B8"
            strokeWidth="1.6"
            strokeDasharray="4 4"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={prefersReducedMotion ? false : { opacity: 0 }}
            animate={{ opacity: 0.9 }}
            transition={{ duration: 0.4, ease: RADEMA_EASE }}
          />
        )}

        {/* User Draft Curve */}
        <motion.path
          key={model.linePath.slice(0, 48)}
          d={model.linePath}
          fill="none"
          stroke="#F5A623"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={prefersReducedMotion ? false : { pathLength: 0.15, opacity: 0.6 }}
          animate={{ pathLength: 1, opacity: 1 }}
          transition={{ duration: 0.55, ease: RADEMA_EASE }}
        />

        {activeIdx !== null && activeVal !== null && (
          <g>
            <line
              x1={getX(activeIdx)}
              x2={getX(activeIdx)}
              y1={PAD_T}
              y2={PAD_T + PLOT_H}
              stroke="rgba(245, 166, 35, 0.35)"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            {activeGhostVal !== null && (
              <circle
                cx={getX(activeIdx)}
                cy={getY(activeGhostVal)}
                r="3.5"
                fill="#050608"
                stroke="#94A3B8"
                strokeWidth="1.75"
              />
            )}
            <circle
              cx={getX(activeIdx)}
              cy={getY(activeVal)}
              r="4.5"
              fill="#050608"
              stroke="#F5A623"
              strokeWidth="2"
            />
          </g>
        )}

        {model.timestamps.length >= 2 && (
          <>
            <text
              x={PAD_L}
              y={CHART_H - 6}
              textAnchor="start"
              className="fill-[#8F98AD] font-mono text-[9.5px]"
            >
              {formatUtcTime(model.timestamps[0]!)}
            </text>
            <text
              x={CHART_W - PAD_R}
              y={CHART_H - 6}
              textAnchor="end"
              className="fill-[#8F98AD] font-mono text-[9.5px]"
            >
              {formatUtcTime(model.timestamps[model.timestamps.length - 1]!)}
            </text>
          </>
        )}
      </svg>
    </div>
  );
}

export function StrategyForgeView({ ctx }: { ctx: TerminalSlotContext }) {
  const {
    arena,
    vault,
    activeAsset,
    onSelectAsset,
    onOpenNextRound,
    cloneTemplate,
    onClearCloneTemplate,
    refreshAll,
  } = ctx;
  const defaultSeed = GENESIS_GENOMES[0]!;

  const [dsl, setDsl] = useState<string>(cloneTemplate?.dsl ?? defaultSeed.dsl);
  const [asset, setAsset] = useState<AssetSymbol>(
    cloneTemplate?.asset ?? activeAsset ?? defaultSeed.asset,
  );
  const [stopLossBps, setStopLossBps] = useState<number>(
    cloneTemplate?.stopLossBps ?? defaultSeed.stopLossBps,
  );
  const [stopLossPctInput, setStopLossPctInput] = useState<string>(
    formatPctInputFromBps(cloneTemplate?.stopLossBps ?? defaultSeed.stopLossBps),
  );
  const [cooldownBars, setCooldownBars] = useState<number>(
    cloneTemplate?.cooldownBars ?? defaultSeed.cooldownBars,
  );
  const [cooldownMinInput, setCooldownMinInput] = useState<string>(
    String(cloneTemplate?.cooldownBars ?? defaultSeed.cooldownBars),
  );
  const [strategyName, setStrategyName] = useState<string>(
    cloneTemplate ? `${cloneTemplate.sourceName} v2` : '',
  );
  const [activePresetId, setActivePresetId] = useState<string | null>(
    cloneTemplate ? null : defaultSeed.id,
  );
  const [showAdvancedFormula, setShowAdvancedFormula] = useState<boolean>(false);
  const [showReference, setShowReference] = useState<boolean>(false);
  const [showMoreStats, setShowMoreStats] = useState<boolean>(false);

  const [thesisInput, setThesisInput] = useState<string>('');
  const [isCompiling, setIsCompiling] = useState<boolean>(false);
  const [compiledClauses, setCompiledClauses] = useState<ThesisClause[]>([]);
  const [compiledTier, setCompiledTier] = useState<'deterministic' | 'llm' | null>(null);

  const [preview, setPreview] = useState<PreviewSimulationResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [isPreviewing, setIsPreviewing] = useState<boolean>(false);

  const prefersReducedMotion = useReducedMotion();

  const [mutationResult, setMutationResult] = useState<MutateApiResponse | null>(null);
  const [isMutating, setIsMutating] = useState<boolean>(false);

  const [isCommitting, setIsCommitting] = useState<boolean>(false);
  const [isRetryingPreimage, setIsRetryingPreimage] = useState<boolean>(false);
  const [pendingCommit, setPendingCommit] = useState<PendingCommitPayload | null>(null);
  const [commitReceipt, setCommitReceipt] = useState<CommitReceiptState | null>(null);
  const [receiptNowMs, setReceiptNowMs] = useState<number>(() => Date.now());
  const [copiedHash, setCopiedHash] = useState<boolean>(false);
  const [copiedBackup, setCopiedBackup] = useState<boolean>(false);

  const [mounted, setMounted] = useState<boolean>(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const activeChain = useMemo(() => getActiveChain(), []);
  const explorerBase = useMemo(() => getExplorerUrl().replace(/\/$/, ''), []);
  const referenceChips = useMemo(
    () => buildReferenceChips(MARKET_SPECS[asset].defaultRefAsset),
    [asset],
  );
  const shareGhostUrl = useMemo(() => {
    if (!preview) return null;
    const spec = MARKET_SPECS[asset];
    return buildWallStreetShareOnXUrl({
      title: strategyName.trim() || `${spec.shortName} AI Bot · 6h Ghost Race`,
      asset,
      pnlPct: preview.metrics.netReturnPct,
      deltaVsChampPct: preview.ghostLeader?.deltaNetReturnPct ?? undefined,
    });
  }, [asset, preview, strategyName]);
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const { connect, connectors, isPending: isConnecting } = useConnect();
  const publicClient = usePublicClient({ chainId: activeChain.id });
  const { data: nativeBalance } = useBalance({
    address,
    chainId: activeChain.id,
    query: {
      enabled: mounted && isConnected && Boolean(address),
    },
  });
  const { writeContractAsync } = useWriteContract();
  const { switchChainAsync } = useSwitchChain();
  const { pushToast, updateToast } = useTxToast();

  const walletDisconnected = mounted && !isConnected;
  const wrongChain = mounted && isConnected && chainId !== activeChain.id;
  const hasZeroNativeGas =
    mounted && isConnected && nativeBalance !== undefined && nativeBalance.value === 0n;
  const vaultConfigured = Boolean(vault?.configured && vault.vaultAddress);

  const currentEpochId = vault?.configured
    ? vault.currentEpochId
    : (arena?.currentEpochId ?? 0);
  const nextEpochId = currentEpochId + 1;

  const nextRoundStartMs = useMemo(() => {
    if (vault?.configured && vault.epochEndSec > 0) {
      return vault.epochEndSec * 1000;
    }
    if (arena?.epochEndMs && arena.epochEndMs > 0) {
      return arena.epochEndMs;
    }
    return null;
  }, [arena?.epochEndMs, vault?.configured, vault?.epochEndSec]);

  useEffect(() => {
    if (!commitReceipt || !nextRoundStartMs) return;
    setReceiptNowMs(Date.now());
    const id = setInterval(() => {
      setReceiptNowMs(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [commitReceipt, nextRoundStartMs]);

  // Load wallet-scoped pending commits (pruning expired epochs) and auto-clear if already queued.
  useEffect(() => {
    if (!mounted) return;
    if (!address) {
      setPendingCommit(null);
      return;
    }
    const candidate = findMatchingPendingCommit(address, currentEpochId);
    if (!candidate) {
      setPendingCommit(null);
      return;
    }
    const alreadyQueued = (arena?.queuedStrategies ?? []).some(
      (q) =>
        q.wallet.toLowerCase() === candidate.wallet.toLowerCase() &&
        q.epochId === candidate.epochId &&
        q.commitmentHash.toLowerCase() === candidate.commitmentHash.toLowerCase(),
    );
    if (alreadyQueued) {
      removePendingCommitFromStorage(candidate.wallet, candidate.epochId);
      setPendingCommit(null);
      return;
    }
    setPendingCommit(candidate);
  }, [address, arena?.queuedStrategies, currentEpochId, mounted]);

  // Live byte count & local AST validation
  const byteLength = useMemo(() => TEXT_ENCODER.encode(dsl).byteLength, [dsl]);
  const liveParse = useMemo(() => {
    if (dsl.trim().length === 0) {
      return {
        valid: false as const,
        error: 'Formula cannot be empty',
        pos: 0,
        nodes: 0,
        depth: 0,
        canonical: null as string | null,
      };
    }
    try {
      const parsed = parseRademaDSL(dsl);
      const canonical = canonicalPrint(parsed.ast);
      return {
        valid: true as const,
        error: null,
        pos: undefined,
        nodes: parsed.nodes,
        depth: parsed.depth,
        canonical,
      };
    } catch (err) {
      if (err instanceof DslParseError) {
        return {
          valid: false as const,
          error: err.message,
          pos: err.pos,
          nodes: 0,
          depth: 0,
          canonical: null,
        };
      }
      return {
        valid: false as const,
        error: 'Invalid strategy formula syntax',
        pos: undefined,
        nodes: 0,
        depth: 0,
        canonical: null,
      };
    }
  }, [dsl]);

  useEffect(() => {
    if (!liveParse.valid) {
      setShowAdvancedFormula(true);
    }
  }, [liveParse.valid]);

  const appliedCloneRef = useRef<typeof cloneTemplate>(cloneTemplate);
  const previewReqIdRef = useRef(0);
  const compileReqIdRef = useRef(0);

  const handleInsertChip = (snippet: string) => {
    const el = textareaRef.current;
    if (!el) {
      setDsl((prev) => (prev.trim().length > 0 ? `${prev} ${snippet}` : snippet));
      setActivePresetId(null);
      return;
    }
    const start = el.selectionStart ?? dsl.length;
    const end = el.selectionEnd ?? dsl.length;
    const nextValue = `${dsl.slice(0, start)}${snippet}${dsl.slice(end)}`;
    setDsl(nextValue);
    setActivePresetId(null);

    requestAnimationFrame(() => {
      el.focus();
      const caretOffset = snippet.endsWith('()')
        ? snippet.length - 1
        : snippet.startsWith('clip(') || snippet.startsWith('if_gt(') || snippet.startsWith('ntz(')
          ? snippet.indexOf('(') + 1
          : snippet.length;
      const nextPos = start + caretOffset;
      el.setSelectionRange(nextPos, nextPos);
    });
  };

  const handleRunPreview = useCallback(
    async (overrides?: {
      dsl: string;
      asset: AssetSymbol;
      stopLossBps: number;
      cooldownBars: number;
    }) => {
      const targetDsl = overrides?.dsl ?? dsl;
      const targetAsset = overrides?.asset ?? asset;
      const targetStopLossBps = overrides?.stopLossBps ?? stopLossBps;
      const targetCooldownBars = overrides?.cooldownBars ?? cooldownBars;

      if (!overrides && !liveParse.valid) return;
      if (targetDsl.trim().length === 0) return;

      const reqId = ++previewReqIdRef.current;
      setIsPreviewing(true);
      setPreviewError(null);
      try {
        const res = await fetch('/api/strategies/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            dsl: targetDsl,
            asset: targetAsset,
            stopLossBps: targetStopLossBps,
            cooldownBars: targetCooldownBars,
          }),
        });
        const data = (await res.json()) as PreviewSimulationResult & { error?: string };
        if (reqId !== previewReqIdRef.current) return;
        if (!res.ok) {
          throw new Error(data.error ?? `Test failed (HTTP ${res.status})`);
        }
        setPreview(data);
      } catch (err) {
        if (reqId !== previewReqIdRef.current) return;
        const message = getReadableError(err);
        setPreviewError(message);
        pushToast({
          status: 'error',
          title: '6h Backtest Failed',
          description: message,
        });
      } finally {
        if (reqId === previewReqIdRef.current) {
          setIsPreviewing(false);
        }
      }
    },
    [asset, cooldownBars, dsl, liveParse.valid, pushToast, stopLossBps],
  );

  const handleLoadPreset = useCallback(
    (genomeId: string) => {
      const preset = GENESIS_GENOMES.find((g) => g.id === genomeId);
      if (!preset) return;
      compileReqIdRef.current += 1;
      setIsCompiling(false);
      const copy = PRESET_COPY[preset.id];
      setDsl(preset.dsl);
      setAsset(preset.asset);
      onSelectAsset(preset.asset);
      setStopLossBps(preset.stopLossBps);
      setStopLossPctInput(formatPctInputFromBps(preset.stopLossBps));
      setCooldownBars(preset.cooldownBars);
      setCooldownMinInput(String(preset.cooldownBars));
      setStrategyName(copy ? `${copy.title} Agent` : `${preset.name} Fork`);
      setActivePresetId(preset.id);
      setPreviewError(null);
      setMutationResult(null);
      setCompiledClauses([]);
      setCompiledTier(null);
      if (cloneTemplate) {
        onClearCloneTemplate();
      }
      void handleRunPreview({
        dsl: preset.dsl,
        asset: preset.asset,
        stopLossBps: preset.stopLossBps,
        cooldownBars: preset.cooldownBars,
      });
    },
    [cloneTemplate, handleRunPreview, onClearCloneTemplate, onSelectAsset],
  );

  const handleCompileThesis = useCallback(
    async (overrideThesis?: string, overrideAsset?: AssetSymbol) => {
      const text = (overrideThesis ?? thesisInput).trim();
      if (text.length === 0) {
        pushToast({
          status: 'error',
          title: 'Enter a Trading Thesis',
          description: 'Describe your idea in plain English or pick a starter preset.',
        });
        return;
      }

      const compileId = ++compileReqIdRef.current;
      setIsCompiling(true);
      try {
        const res = await fetch('/api/strategies/compile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            thesis: text,
            defaultAsset: overrideAsset ?? asset,
          }),
        });
        const data = (await res.json()) as CompileApiResponse & { error?: string };
        if (compileId !== compileReqIdRef.current) return;
        if (!res.ok) {
          throw new Error(data.error ?? `Compile failed (HTTP ${res.status})`);
        }

        setDsl(data.canonicalDSL);
        setAsset(data.asset);
        onSelectAsset(data.asset);
        setStopLossBps(data.stopLossBps);
        setStopLossPctInput(formatPctInputFromBps(data.stopLossBps));
        setCooldownBars(data.cooldownBars);
        setCooldownMinInput(String(data.cooldownBars));
        setStrategyName(data.name);
        setActivePresetId(null);
        setMutationResult(null);
        setCompiledClauses(data.clauses);
        setCompiledTier(data.tier);
        if (cloneTemplate) {
          onClearCloneTemplate();
        }

        await handleRunPreview({
          dsl: data.canonicalDSL,
          asset: data.asset,
          stopLossBps: data.stopLossBps,
          cooldownBars: data.cooldownBars,
        });
      } catch (err) {
        if (compileId !== compileReqIdRef.current) return;
        pushToast({
          status: 'error',
          title: 'Thesis Compile Failed',
          description: getReadableError(err),
        });
      } finally {
        if (compileId === compileReqIdRef.current) {
          setIsCompiling(false);
        }
      }
    },
    [
      asset,
      cloneTemplate,
      handleRunPreview,
      onClearCloneTemplate,
      onSelectAsset,
      pushToast,
      thesisInput,
    ],
  );

  const canApplyFeeShield = useMemo(() => {
    if (!liveParse.valid || !preview?.attribution) return false;
    if (preview.attribution.feeDragPct < 0.25) return false;
    return !/\bntz\s*\(/.test(dsl) && !/\bntz\s*\(/.test(preview.canonicalDSL);
  }, [dsl, liveParse.valid, preview]);

  const handleApplyFeeShield = useCallback(async () => {
    const baseDsl = liveParse.canonical ?? preview?.canonicalDSL ?? dsl.trim();
    if (!baseDsl) return;
    const wrappedCandidate = `ntz(${baseDsl}, 0.12)`;
    try {
      const parsed = parseRademaDSL(wrappedCandidate);
      const canonical = canonicalPrint(parsed.ast);
      if (parsed.depth > DSL_MAX_DEPTH) {
        pushToast({
          status: 'error',
          title: 'Fee Shield Limit Reached',
          description: `Wrapping with ntz(..., 0.12) exceeds max AST depth (${DSL_MAX_DEPTH}). Simplify one nested branch first.`,
        });
        return;
      }
      if (parsed.nodes > DSL_MAX_NODES) {
        pushToast({
          status: 'error',
          title: 'Fee Shield Limit Reached',
          description: `Wrapping with ntz(..., 0.12) exceeds max AST nodes (${DSL_MAX_NODES}).`,
        });
        return;
      }
      if (TEXT_ENCODER.encode(canonical).byteLength > DSL_MAX_BYTES) {
        pushToast({
          status: 'error',
          title: 'Fee Shield Limit Reached',
          description: `Wrapped formula exceeds max ${DSL_MAX_BYTES}-byte limit.`,
        });
        return;
      }

      setDsl(canonical);
      setActivePresetId(null);
      pushToast({
        status: 'confirmed',
        title: 'Fee Shield Applied',
        description: 'Wrapped draft with ntz(..., 0.12) deadband and re-running 6h race.',
      });
      await handleRunPreview({
        dsl: canonical,
        asset,
        stopLossBps,
        cooldownBars,
      });
    } catch (err) {
      pushToast({
        status: 'error',
        title: 'Cannot Apply Fee Shield',
        description: getReadableError(err),
      });
    }
  }, [asset, cooldownBars, dsl, handleRunPreview, liveParse.canonical, preview?.canonicalDSL, pushToast, stopLossBps]);

  const initializedRef = useRef(false);
  useEffect(() => {
    if (!initializedRef.current) {
      initializedRef.current = true;
      if (cloneTemplate) {
        void handleRunPreview({
          dsl: cloneTemplate.dsl,
          asset: cloneTemplate.asset,
          stopLossBps: cloneTemplate.stopLossBps,
          cooldownBars: cloneTemplate.cooldownBars,
        });
      } else {
        void handleRunPreview();
      }
    }
  }, [cloneTemplate, handleRunPreview]);

  useEffect(() => {
    if (!cloneTemplate || appliedCloneRef.current === cloneTemplate) return;
    appliedCloneRef.current = cloneTemplate;
    setDsl(cloneTemplate.dsl);
    setAsset(cloneTemplate.asset);
    onSelectAsset(cloneTemplate.asset);
    setStopLossBps(cloneTemplate.stopLossBps);
    setStopLossPctInput(formatPctInputFromBps(cloneTemplate.stopLossBps));
    setCooldownBars(cloneTemplate.cooldownBars);
    setCooldownMinInput(String(cloneTemplate.cooldownBars));
    setStrategyName(`${cloneTemplate.sourceName} v2`);
    setActivePresetId(null);
    setMutationResult(null);
    setPreviewError(null);
    void handleRunPreview({
      dsl: cloneTemplate.dsl,
      asset: cloneTemplate.asset,
      stopLossBps: cloneTemplate.stopLossBps,
      cooldownBars: cloneTemplate.cooldownBars,
    });
  }, [cloneTemplate, handleRunPreview, onSelectAsset]);

  const handleMutate = async () => {
    setIsMutating(true);
    try {
      const res = await fetch('/api/strategies/mutate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dsl: liveParse.valid ? dsl : undefined,
          asset,
          stopLossBps,
          cooldownBars,
        }),
      });
      const data = (await res.json()) as MutateApiResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? `Auto-mutation failed (HTTP ${res.status})`);
      }
      setMutationResult(data);
      pushToast({
        status: 'confirmed',
        title: `AI Mutation Ready`,
        description: data.candidate.diffSummary.slice(0, 120),
      });
    } catch (err) {
      pushToast({
        status: 'error',
        title: 'Auto-Mutation Failed',
        description: getReadableError(err),
      });
    } finally {
      setIsMutating(false);
    }
  };

  const handleAdoptMutation = () => {
    if (!mutationResult) return;
    compileReqIdRef.current += 1;
    previewReqIdRef.current += 1;
    setIsCompiling(false);
    setIsPreviewing(false);
    const { candidate, canonicalDSL, preview: mutPreview } = mutationResult;
    setDsl(canonicalDSL);
    setAsset(candidate.genome.asset);
    onSelectAsset(candidate.genome.asset);
    setStopLossBps(candidate.genome.stopLossBps);
    setStopLossPctInput(formatPctInputFromBps(candidate.genome.stopLossBps));
    setCooldownBars(candidate.genome.cooldownBars);
    setCooldownMinInput(String(candidate.genome.cooldownBars));
    setStrategyName(candidate.genome.name);
    setActivePresetId(null);
    if (mutPreview) {
      setPreview(mutPreview);
      setPreviewError(null);
    }
    setMutationResult(null);
  };

  const registerPreimageWithRetry = useCallback(
    async (payload: PendingCommitPayload): Promise<{ ok: true } | { ok: false; error: string }> => {
      const maxAttempts = COMMIT_RETRY_DELAYS_MS.length + 1;
      let lastError = 'Strategy registration failed';

      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (attempt > 0) {
          await sleepMs(COMMIT_RETRY_DELAYS_MS[attempt - 1]!);
        }
        try {
          const apiRes = await fetch('/api/strategies/commit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              epochId: payload.epochId,
              wallet: payload.wallet,
              dsl: payload.canonicalDSL,
              asset: payload.asset,
              stopLossBps: payload.stopLossBps,
              cooldownBars: payload.cooldownBars,
              salt: payload.salt,
              name: payload.name,
            }),
          });
          const apiData = (await apiRes.json().catch(() => ({}))) as {
            ok?: boolean;
            error?: string;
          };
          if (apiRes.ok) {
            return { ok: true };
          }
          lastError = apiData.error ?? `Strategy registration failed (HTTP ${apiRes.status})`;
          const shouldRetry = apiRes.status === 409 || apiRes.status >= 500;
          if (!shouldRetry) {
            return { ok: false, error: lastError };
          }
        } catch (err) {
          lastError = getReadableError(err);
        }
      }
      return { ok: false, error: lastError };
    },
    [],
  );

  const handleRetryPendingCommit = async () => {
    if (!pendingCommit) return;
    setIsRetryingPreimage(true);
    const toastId = pushToast({
      status: 'pending',
      title: `Retrying Registration · Round #${pendingCommit.epochId}`,
      description: 'Verifying your on-chain commitment hash and activating your agent for the next round.',
      txHash: pendingCommit.txHash,
    });
    try {
      const result = await registerPreimageWithRetry(pendingCommit);
      if (!result.ok) {
        const updated: PendingCommitPayload = { ...pendingCommit, lastError: result.error };
        setPendingCommit(updated);
        upsertPendingCommitInStorage(updated);
        updateToast(toastId, {
          status: 'error',
          title: 'Registration Still Pending',
          description: `${result.error} — your secret salt is safely preserved; retry in a moment.`,
          txHash: pendingCommit.txHash,
        });
        return;
      }

      removePendingCommitFromStorage(pendingCommit.wallet, pendingCommit.epochId);
      setPendingCommit(null);
      setCommitReceipt({
        epochId: pendingCommit.epochId,
        commitmentHash: pendingCommit.commitmentHash,
        canonicalDSL: pendingCommit.canonicalDSL,
        asset: pendingCommit.asset,
        txHash: pendingCommit.txHash,
      });
      updateToast(toastId, {
        status: 'confirmed',
        title: `Entered Round #${pendingCommit.epochId}`,
        description: `Your ${pendingCommit.asset} agent is locked on-chain and queued to start.`,
        txHash: pendingCommit.txHash,
      });
      refreshAll();
    } finally {
      setIsRetryingPreimage(false);
    }
  };

  const handleDismissPendingCommit = () => {
    if (!pendingCommit) return;
    removePendingCommitFromStorage(pendingCommit.wallet, pendingCommit.epochId);
    setPendingCommit(null);
  };

  const handleCopyBackupJson = async () => {
    if (!pendingCommit) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(pendingCommit, null, 2));
      setCopiedBackup(true);
      setTimeout(() => setCopiedBackup(false), 1800);
    } catch {
      pushToast({
        status: 'error',
        title: 'Clipboard Unavailable',
        description: 'Copy failed in this browser context.',
      });
    }
  };

  const handleConnectWallet = useCallback(() => {
    const injectedConnector = connectors[0];
    const hasInjectedProvider =
      typeof window !== 'undefined' &&
      Boolean((window as Window & { ethereum?: unknown }).ethereum);
    if (!injectedConnector || (connectors.length === 1 && injectedConnector.id === 'injected' && !hasInjectedProvider)) {
      pushToast({
        status: 'error',
        title: 'No Browser Wallet Detected',
        description: 'Install Rabby or MetaMask to commit agents on Elysium.',
      });
      return;
    }
    connect(
      { connector: injectedConnector, chainId: activeChain.id },
      {
        onError: (err) => {
          pushToast({
            status: 'error',
            title: 'Wallet Connection Declined',
            description: getReadableError(err),
          });
        },
      },
    );
  }, [activeChain.id, connect, connectors, pushToast]);

  const handleCommitToNextEpoch = async () => {
    if (!vaultConfigured || !vault?.vaultAddress) return;
    if (!isConnected || !address) {
      handleConnectWallet();
      return;
    }
    if (!liveParse.valid || !liveParse.canonical) {
      setShowAdvancedFormula(true);
      pushToast({
        status: 'error',
        title: 'Fix Formula Before Committing',
        description: liveParse.error ?? 'Formula must be valid before entering the next round.',
      });
      return;
    }
    if (!publicClient) {
      pushToast({
        status: 'error',
        title: 'Connecting to Elysium',
        description: 'Wait a moment for the network client to finish initializing.',
      });
      return;
    }

    if (wrongChain) {
      try {
        await switchChainAsync({ chainId: activeChain.id });
      } catch (err) {
        pushToast({
          status: 'error',
          title: `Switch to ${activeChain.name} Required`,
          description: getReadableError(err),
        });
        return;
      }
    }

    setIsCommitting(true);

    // Fetch live on-chain currentEpochId & commitment state immediately before signing so stale cache
    // can never target an already-started or already-committed round.
    let targetEpochId = nextEpochId;
    try {
      const liveCurrentEpochBig = await publicClient.readContract({
        address: vault.vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'currentEpochId',
      });
      targetEpochId = Number(liveCurrentEpochBig) + 1;

      const existingOnChainCommitment = await publicClient.readContract({
        address: vault.vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'commitments',
        args: [BigInt(targetEpochId), address],
      });
      if (existingOnChainCommitment.toLowerCase() !== ZERO_BYTES32) {
        setIsCommitting(false);
        pushToast({
          status: 'error',
          title: `Already Committed to Round #${targetEpochId}`,
          description: 'Your wallet already has a sealed strategy locked on-chain for this round.',
        });
        return;
      }
    } catch (err) {
      setIsCommitting(false);
      pushToast({
        status: 'error',
        title: 'Failed to Verify Live Round State',
        description: getReadableError(err),
      });
      return;
    }

    const toastId = pushToast({
      status: 'pending',
      title: `Entering Round #${targetEpochId}`,
      description: 'Confirm in your wallet to seal your agent on-chain before the round starts.',
    });

    try {
      const salt = generateRandomBytes32();
      const commitmentHash = computeCommitmentHash({
        canonicalDSL: liveParse.canonical,
        asset,
        stopLossBps,
        cooldownBars,
        salt,
      });

      const txHash = await writeContractAsync({
        address: vault.vaultAddress,
        abi: RADEMA_VAULT_ABI,
        functionName: 'commitStrategy',
        args: [BigInt(targetEpochId), commitmentHash],
        chainId: activeChain.id,
      });

      const pendingPayload: PendingCommitPayload = {
        epochId: targetEpochId,
        wallet: address,
        canonicalDSL: liveParse.canonical,
        asset,
        stopLossBps,
        cooldownBars,
        salt,
        commitmentHash,
        txHash,
        name: strategyName.trim() || undefined,
      };
      // Persist salt + payload immediately after broadcast so transient errors or reloads never strand the round.
      setPendingCommit(pendingPayload);
      upsertPendingCommitInStorage(pendingPayload);

      updateToast(toastId, {
        status: 'pending',
        title: `Confirming on Elysium · Round #${targetEpochId}`,
        description: 'Transaction broadcast. Waiting for finality to register your sealed agent.',
        txHash,
      });

      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== 'success') {
        removePendingCommitFromStorage(address, targetEpochId);
        setPendingCommit(null);
        throw new Error('On-chain commitStrategy transaction reverted');
      }

      const registration = await registerPreimageWithRetry(pendingPayload);
      if (!registration.ok) {
        const failedPayload: PendingCommitPayload = {
          ...pendingPayload,
          lastError: registration.error,
        };
        setPendingCommit(failedPayload);
        upsertPendingCommitInStorage(failedPayload);
        updateToast(toastId, {
          status: 'error',
          title: 'On-Chain Lock Confirmed · Registration Pending',
          description: `${registration.error} Use "Retry Strategy Registration" below — your salt is preserved.`,
          txHash,
        });
        return;
      }

      removePendingCommitFromStorage(address, targetEpochId);
      setPendingCommit(null);
      setCommitReceipt({
        epochId: targetEpochId,
        commitmentHash,
        canonicalDSL: liveParse.canonical,
        asset,
        txHash,
      });

      updateToast(toastId, {
        status: 'confirmed',
        title: `Agent Locked for Round #${targetEpochId}`,
        description: `Your ${asset} agent is sealed on-chain and queued for the next round.`,
        txHash,
      });
      refreshAll();
    } catch (err) {
      updateToast(toastId, {
        status: 'error',
        title: 'Commit Failed',
        description: getReadableError(err),
      });
    } finally {
      setIsCommitting(false);
    }
  };

  const handleCopyHash = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedHash(true);
      setTimeout(() => setCopiedHash(false), 1800);
    } catch {
      // Clipboard unavailable in insecure context
    }
  };

  const effectiveDepth = liveParse.valid ? liveParse.depth : (preview?.astStats.depth ?? 0);
  const effectiveNodes = liveParse.valid ? liveParse.nodes : (preview?.astStats.nodes ?? 0);
  const isCrowdedDraft = preview?.diagnostics?.originality?.crowdingLevel === 'CROWDED';
  const receiptStartsIn =
    commitReceipt && nextRoundStartMs !== null
      ? formatMinutesSeconds(nextRoundStartMs - receiptNowMs)
      : null;

  return (
    <motion.div
      variants={PANEL_CONTAINER_VARIANTS}
      initial="hidden"
      animate="visible"
      className="flex flex-col gap-6"
    >
      {/* Clean 1-Line Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F5F2EB]">
            Build Your Trading Agent
          </h1>
          <p className="mt-1 text-sm text-[#8F98AD]">
            Test a strategy on the last 6 hours of live Hyperliquid 1m data, then enter the next 30-minute HYPE round.
          </p>
        </div>

        <span className="whitespace-nowrap rounded-full border border-[#F5A623]/30 bg-[#F5A623]/10 px-3 py-1 font-mono text-xs tabular-nums text-[#FFD166]">
          Next Entry: Round #{nextEpochId}
        </span>
      </div>

      {/* Clone & Beat Context Banner */}
      <AnimatePresence>
        {cloneTemplate && (
          <motion.div
            key="clone-template-banner"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: RADEMA_EASE }}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F5A623]/40 bg-[#F5A623]/[0.09] px-4 py-3 shadow-[inset_0_1px_0_rgba(255,209,102,0.2)]"
          >
            <div className="flex items-center gap-2.5 text-xs text-[#F5F2EB]">
              <Sparkles className="h-4 w-4 shrink-0 text-[#F5A623]" />
              <span>
                Cloning <strong className="text-[#FFD166]">{cloneTemplate.sourceName}</strong> — customize the rules, test on 6h data, and enter Round #{nextEpochId}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                appliedCloneRef.current = null;
                onClearCloneTemplate();
              }}
              aria-label="Dismiss clone banner"
              className="inline-flex items-center gap-1 rounded-lg border border-[#F5A623]/30 bg-[#050608]/60 px-2.5 py-1 font-mono text-[10.5px] text-[#C5CCD9] transition-colors hover:border-[#F5A623]/60 hover:text-[#F5F2EB]"
            >
              <X className="h-3 w-3" />
              Clear
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Plain-English Thesis -> Agent Hero Bar */}
      <motion.section
        variants={PANEL_VARIANTS}
        className="radema-card-amber rounded-2xl p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wand2 className="h-4 w-4 text-[#F5A623]" />
            <h2 className="font-display text-sm font-semibold text-[#F5F2EB]">
              Plain-English Thesis → Agent
            </h2>
            {compiledTier && (
              <span className="whitespace-nowrap rounded-full border border-[#2EE59D]/30 bg-[#2EE59D]/10 px-2 py-0.5 font-mono text-[10px] text-[#2EE59D]">
                {compiledTier === 'llm' ? 'AI Compiled' : 'Strategy Ready'}
              </span>
            )}
          </div>
          <span className="font-mono text-[10px] tabular-nums text-[#8F98AD]">
            {thesisInput.length} / {THESIS_MAX_CHARS} chars
          </span>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleCompileThesis();
          }}
          className="mt-3 flex flex-col gap-2.5 sm:flex-row"
        >
          <input
            id="radema-thesis-input"
            type="text"
            maxLength={THESIS_MAX_CHARS}
            value={thesisInput}
            onChange={(e) => setThesisInput(e.target.value)}
            placeholder="e.g. Buy HYPE dips when traders are overly short, take profits gently"
            className="flex-1 rounded-xl border border-white/[0.1] bg-[#050608]/90 px-4 py-2.5 text-sm text-[#F5F2EB] placeholder:text-[#8F98AD]/55 focus:border-[#F5A623]/60 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#F5A623]/60"
          />
          <button
            type="submit"
            disabled={isCompiling || thesisInput.trim().length === 0}
            className="inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-5 py-2.5 font-display text-xs font-semibold text-[#050608] shadow-[0_8px_24px_-8px_rgba(245,166,35,0.65)] transition-all hover:brightness-105 disabled:cursor-not-allowed disabled:border-white/[0.08] disabled:bg-white/[0.04] disabled:bg-none disabled:text-[#8F98AD] disabled:shadow-none"
          >
            {isCompiling ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Zap className="h-3.5 w-3.5" />
            )}
            Compile &amp; Race #1
          </button>
        </form>

        {/* 4 Curated Thesis Starter Presets */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-[#8F98AD]">
            Try:
          </span>
          {THESIS_STARTER_PRESETS.map((preset) => {
            const cleanLabel = preset.label.replace(new RegExp(`^${preset.asset}\\s+`, 'i'), '');
            return (
              <button
                key={preset.id}
                type="button"
                disabled={isCompiling}
                onClick={() => {
                  setThesisInput(preset.thesis);
                  setAsset(preset.asset);
                  onSelectAsset(preset.asset);
                  void handleCompileThesis(preset.thesis, preset.asset);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#050608]/70 px-2.5 py-1 text-[11px] text-[#C5CCD9] transition-colors hover:border-[#F5A623]/45 hover:bg-[#F5A623]/10 hover:text-[#FFD166] disabled:opacity-45"
              >
                <span className="font-mono text-[9.5px] text-[#F5A623]">{preset.asset}</span>
                <span>{cleanLabel}</span>
              </button>
            );
          })}
        </div>

        {/* Compiled Clause Chips */}
        <AnimatePresence initial={false}>
          {compiledClauses.length > 0 && (
            <motion.div
              key="compiled-clauses"
              initial={prefersReducedMotion ? false : { opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? undefined : { opacity: 0, y: -4 }}
              transition={{ duration: 0.2, ease: RADEMA_EASE }}
              className="mt-3 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3"
            >
              {compiledClauses.map((clause, idx) => (
                <div
                  key={`${clause.label}-${idx}`}
                  title={clause.explanation}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#F5A623]/25 bg-[#050608]/80 px-2.5 py-1 text-[11px]"
                >
                  <span className="font-medium text-[#FFD166]">{clause.label}</span>
                  <span className="font-mono text-[10px] text-[#9FA8BE]">{clause.dslFragment}</span>
                </div>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </motion.section>

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left Column: Step 1 (Design) + Step 3 (Enter Next Round) */}
        <motion.section
          variants={PANEL_VARIANTS}
          className="radema-card flex flex-col gap-6 rounded-2xl p-5 sm:p-6 xl:col-span-6"
        >
          {/* Step 1: Pick a Starting Strategy or Auto-Mutate */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[#F5A623]/40 bg-[#F5A623]/15 font-mono text-xs font-semibold text-[#FFD166]">
                  1
                </span>
                <h2 className="font-display text-sm font-semibold text-[#F5F2EB]">
                  Pick a Starting Strategy or Auto-Mutate
                </h2>
              </div>

              <button
                type="button"
                disabled={isMutating}
                onClick={() => void handleMutate()}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/12 px-3 py-1.5 font-display text-xs font-semibold text-[#FFD166] transition-all hover:border-[#F5A623]/65 hover:bg-[#F5A623]/20 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {isMutating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Dna className="h-3.5 w-3.5" />
                )}
                Auto-Mutate with AI
              </button>
            </div>

            <div className="mt-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {GENESIS_GENOMES.map((genome) => {
                const selected = activePresetId === genome.id;
                const copy = PRESET_COPY[genome.id] ?? {
                  title: genome.name,
                  summary: genome.description,
                };
                return (
                  <button
                    key={genome.id}
                    type="button"
                    onClick={() => handleLoadPreset(genome.id)}
                    className={`group flex h-full flex-col items-start rounded-xl border p-3.5 text-left transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#F5A623]/70 ${
                      selected
                        ? 'border-[#F5A623]/50 bg-[#F5A623]/12 shadow-[inset_0_1px_0_rgba(255,209,102,0.2)]'
                        : 'border-white/[0.07] bg-[#050608]/70 hover:border-[#F5A623]/30 hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="min-w-0 truncate font-display text-xs font-semibold text-[#F5F2EB]">
                        {copy.title}
                      </span>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] font-medium ${
                          isWallStreetAsset(genome.asset)
                            ? 'border border-[#F5A623]/35 bg-[#F5A623]/12 text-[#FFD166]'
                            : 'bg-white/[0.06] text-[#FFD166]'
                        }`}
                      >
                        {genome.asset}
                      </span>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-[11px] leading-snug text-[#8F98AD]">
                      {copy.summary}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Evolutionary Mutator Candidate Card */}
          <AnimatePresence>
            {mutationResult && (
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.25, ease: RADEMA_EASE }}
                className="radema-card-amber rounded-xl p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-[#F5A623]" />
                    <span className="font-display text-xs font-semibold text-[#F5F2EB]">
                      AI Suggestion · {mutationResult.candidate.genome.name}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={handleAdoptMutation}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#2EE59D]/40 bg-[#2EE59D]/15 px-3 py-1 font-display text-xs font-semibold text-[#2EE59D] transition-colors hover:bg-[#2EE59D]/25"
                  >
                    Use This Formula
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>

                <p className="mt-2 text-xs leading-relaxed text-[#C5CCD9]">
                  {mutationResult.candidate.rationale}
                </p>

                <div className="mt-3 rounded-lg border border-white/[0.06] bg-[#050608]/80 p-3 font-mono text-[11px] text-[#2EE59D] break-all">
                  {mutationResult.canonicalDSL}
                </div>

                {mutationResult.preview && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-4 font-mono text-[11px] tabular-nums text-[#8F98AD]">
                    <span>
                      6h Return:{' '}
                      <strong
                        className={
                          mutationResult.preview.metrics.netReturnPct >= 0
                            ? 'text-[#2EE59D]'
                            : 'text-[#FF4D6D]'
                        }
                      >
                        {formatSignedPct(mutationResult.preview.metrics.netReturnPct, 2)}
                      </strong>
                    </span>
                    <span>
                      Sharpe:{' '}
                      <strong className="text-[#F5F2EB]">
                        {mutationResult.preview.metrics.epochSharpe.toFixed(2)}
                      </strong>
                    </span>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Collapsible Advanced Formula Editor */}
          <div className="rounded-xl border border-white/[0.07] bg-[#050608]/60 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <label
                  htmlFor="radema-dsl-editor"
                  className="whitespace-nowrap text-xs font-medium text-[#C5CCD9]"
                >
                  Advanced Formula Editor
                </label>
                {liveParse.valid ? (
                  <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#2EE59D]/30 bg-[#2EE59D]/10 px-2 py-0.5 font-mono text-[10px] font-medium text-[#2EE59D]">
                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                    Valid
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#FF4D6D]/35 bg-[#FF4D6D]/10 px-2 py-0.5 font-mono text-[10px] font-medium text-[#FF4D6D]">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    Check Syntax
                  </span>
                )}
              </div>

              <button
                type="button"
                aria-expanded={showAdvancedFormula}
                onClick={() => setShowAdvancedFormula((prev) => !prev)}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.1] bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-[#C5CCD9] transition-colors hover:border-[#F5A623]/40 hover:text-[#FFD166]"
              >
                {showAdvancedFormula ? 'Hide Formula Code' : 'Edit Formula Code'}
                {showAdvancedFormula ? (
                  <ChevronUp className="h-3.5 w-3.5 text-[#F5A623]" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-[#8F98AD]" />
                )}
              </button>
            </div>

            {!showAdvancedFormula && (
              <div
                title={liveParse.canonical ?? dsl}
                className="mt-2 truncate rounded-lg border border-white/[0.05] bg-[#0B0D12]/80 px-3 py-1.5 font-mono text-[11px] text-[#9FA8BE]"
              >
                {liveParse.canonical ?? dsl}
              </div>
            )}

            <AnimatePresence initial={false}>
              {showAdvancedFormula && (
                <motion.div
                  key="advanced-formula-editor-body"
                  initial={prefersReducedMotion ? false : { opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={prefersReducedMotion ? undefined : { opacity: 0, height: 0 }}
                  transition={{ duration: 0.2, ease: RADEMA_EASE }}
                  className="overflow-hidden"
                >
                  <div className="mt-3 border-t border-white/[0.06] pt-3">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={`font-mono text-[10px] tabular-nums ${
                          byteLength > DSL_MAX_BYTES ? 'text-[#FF4D6D]' : 'text-[#8F98AD]'
                        }`}
                      >
                        {byteLength} / {DSL_MAX_BYTES} B
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowReference((prev) => !prev)}
                        className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-white/[0.08] bg-white/[0.025] px-2.5 py-1 text-[11px] font-medium text-[#9FA8BE] transition-colors hover:border-[#F5A623]/35 hover:text-[#F5F2EB]"
                      >
                        Formula Reference
                        {showReference ? (
                          <ChevronUp className="h-3 w-3 text-[#F5A623]" />
                        ) : (
                          <ChevronDown className="h-3 w-3 text-[#8F98AD]" />
                        )}
                      </button>
                    </div>

                    <textarea
                      id="radema-dsl-editor"
                      ref={textareaRef}
                      value={dsl}
                      onChange={(e) => {
                        setDsl(e.target.value);
                        setActivePresetId(null);
                      }}
                      spellCheck={false}
                      rows={3}
                      placeholder="tanh(-0.85 * funding_z(24) - 0.55 * zscore(24) - 0.3 * funding())"
                      className={`w-full resize-y rounded-xl border bg-[#050608]/90 px-4 py-3 font-mono text-[13px] leading-relaxed text-[#F5F2EB] placeholder:text-[#8F98AD]/45 focus:outline-none focus-visible:ring-1 ${
                        liveParse.valid
                          ? 'border-white/[0.09] focus:border-[#F5A623]/55 focus-visible:ring-[#F5A623]/60'
                          : 'border-[#FF4D6D]/50 focus:border-[#FF4D6D] focus-visible:ring-[#FF4D6D]/60'
                      }`}
                    />

                    <AnimatePresence>
                      {!liveParse.valid && (
                        <motion.div
                          initial={{ opacity: 0, y: -4 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -4 }}
                          className="mt-2 flex items-start gap-2 rounded-lg border border-[#FF4D6D]/35 bg-[#FF4D6D]/10 px-3 py-2 font-mono text-[11px] text-[#FF4D6D]"
                        >
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <div className="min-w-0 flex-1">
                            <span>{liveParse.error}</span>
                            {liveParse.pos !== undefined && (
                              <span className="ml-2 rounded bg-[#FF4D6D]/20 px-1.5 py-0.5 text-[10px]">
                                col {liveParse.pos + 1}
                              </span>
                            )}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {/* Collapsible Reference Chips */}
                    <AnimatePresence initial={false}>
                      {showReference && (
                        <motion.div
                          key="formula-reference-chips"
                          initial={prefersReducedMotion ? false : { opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: 'auto' }}
                          exit={prefersReducedMotion ? undefined : { opacity: 0, height: 0 }}
                          transition={{ duration: 0.2, ease: RADEMA_EASE }}
                          className="overflow-hidden"
                        >
                          <div className="mt-3 rounded-xl border border-white/[0.06] bg-[#050608]/70 p-3">
                            <p className="mb-2 text-[11px] text-[#8F98AD]">
                              Click any market signal or math function to insert at your cursor:
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                              {referenceChips.map((chip) => (
                                <button
                                  key={chip.label}
                                  type="button"
                                  title={chip.hint}
                                  onClick={() => handleInsertChip(chip.snippet)}
                                  className={`whitespace-nowrap rounded-md border px-2 py-1 font-mono text-[11px] transition-colors ${
                                    chip.kind === 'operator'
                                      ? 'border-[#F5A623]/25 bg-[#F5A623]/[0.08] text-[#FFD166] hover:border-[#F5A623]/55 hover:bg-[#F5A623]/15'
                                      : 'border-white/[0.08] bg-[#0B0D12] text-[#C5CCD9] hover:border-[#F5A623]/40 hover:text-[#F5F2EB]'
                                  }`}
                                >
                                  {chip.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Market, Name & Human-Friendly Risk Controls */}
          <div className="grid grid-cols-1 gap-5 rounded-xl border border-white/[0.06] bg-[#050608]/60 p-4 sm:grid-cols-12">
            <div className="sm:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <span className="block text-xs font-medium text-[#C5CCD9]">Target Market</span>
                {isWallStreetAsset(asset) && (
                  <span className="whitespace-nowrap rounded border border-[#F5A623]/35 bg-[#F5A623]/12 px-1.5 py-0.5 font-mono text-[9px] leading-none font-semibold text-[#FFD166]">
                    24/7 HIP-3
                  </span>
                )}
              </div>

              <div className="mt-2 flex flex-col gap-2">
                <div>
                  <span className="block font-mono text-[9.5px] tracking-wider text-[#7D869B] uppercase">
                    Crypto Perps
                  </span>
                  <div className="mt-1 grid grid-cols-4 gap-1.5">
                    {CRYPTO_ASSETS.map((sym) => {
                      const isSelected = asset === sym;
                      return (
                        <button
                          key={sym}
                          type="button"
                          onClick={() => {
                            setAsset(sym);
                            onSelectAsset(sym);
                          }}
                          className={`rounded-lg border py-1.5 font-mono text-xs font-medium transition-all ${
                            isSelected
                              ? 'border-[#F5A623]/55 bg-[#F5A623]/15 text-[#FFD166]'
                              : 'border-white/[0.07] bg-[#0B0D12] text-[#8F98AD] hover:border-white/[0.16] hover:text-[#F5F2EB]'
                          }`}
                        >
                          {sym}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="font-mono text-[9.5px] tracking-wider text-[#FFD166]/90 uppercase">
                      Wall Street 24/7
                    </span>
                    <span className="rounded border border-[#F5A623]/30 bg-[#F5A623]/10 px-1 py-0.5 font-mono text-[8.5px] leading-none font-semibold text-[#FFD166]">
                      24/7 HIP-3
                    </span>
                  </div>
                  <div className="mt-1 grid grid-cols-4 gap-1.5">
                    {WALL_STREET_ASSETS.map((sym) => {
                      const isSelected = asset === sym;
                      return (
                        <button
                          key={sym}
                          type="button"
                          title={`${MARKET_SPECS[sym].label} (${MARKET_SPECS[sym].hlCoin})`}
                          onClick={() => {
                            setAsset(sym);
                            onSelectAsset(sym);
                          }}
                          className={`rounded-lg border py-1.5 font-mono text-[11px] font-medium transition-all ${
                            isSelected
                              ? 'border-[#F5A623]/65 bg-[#F5A623]/18 text-[#FFD166]'
                              : 'border-[#F5A623]/20 bg-[#0B0D12] text-[#C5CCD9] hover:border-[#F5A623]/45 hover:text-[#FFD166]'
                          }`}
                        >
                          {sym}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="mt-3.5">
                <label
                  htmlFor="forge-strategy-name"
                  className="block text-xs font-medium text-[#C5CCD9]"
                >
                  Agent Name <span className="text-[#8F98AD]">(optional)</span>
                </label>
                <input
                  id="forge-strategy-name"
                  type="text"
                  maxLength={64}
                  value={strategyName}
                  onChange={(e) => setStrategyName(e.target.value)}
                  placeholder="e.g. Funding Reversal V1"
                  className="mt-1.5 w-full rounded-lg border border-white/[0.08] bg-[#0B0D12] px-3 py-1.5 text-xs text-[#F5F2EB] placeholder:text-[#8F98AD]/45 focus:border-[#F5A623]/50 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-col justify-between gap-4 sm:col-span-7">
              {/* Stop-Loss (%) */}
              <div>
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="forge-stoploss" className="font-medium text-[#C5CCD9]">
                    Stop-Loss (%)
                  </label>
                  <span className="font-mono font-semibold tabular-nums text-[#F5F2EB]">
                    {(stopLossBps / 100).toFixed(2)}%
                  </span>
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <input
                    id="forge-stoploss"
                    type="range"
                    min={0.5}
                    max={10}
                    step={0.25}
                    value={stopLossBps / 100}
                    onChange={(e) => {
                      const pct = Number(e.target.value);
                      const bps = Math.max(50, Math.min(1000, Math.round(pct * 100)));
                      setStopLossBps(bps);
                      setStopLossPctInput(formatPctInputFromBps(bps));
                    }}
                    className="h-1.5 flex-1 cursor-pointer appearance-none rounded-lg bg-white/[0.1] accent-[#F5A623]"
                  />
                  <div className="relative">
                    <input
                      type="number"
                      min={0.5}
                      max={10}
                      step={0.1}
                      aria-label="Stop-loss percentage"
                      value={stopLossPctInput}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setStopLossPctInput(raw);
                        if (raw.trim() === '') return;
                        const pct = Number(raw);
                        if (Number.isFinite(pct) && pct >= 0.5 && pct <= 10) {
                          setStopLossBps(Math.round(pct * 100));
                        }
                      }}
                      onBlur={() => {
                        const pct = Number(stopLossPctInput);
                        const clampedPct = Number.isFinite(pct)
                          ? Math.max(0.5, Math.min(10, pct))
                          : stopLossBps / 100;
                        const bps = Math.max(50, Math.min(1000, Math.round(clampedPct * 100)));
                        setStopLossBps(bps);
                        setStopLossPctInput(formatPctInputFromBps(bps));
                      }}
                      className="no-spinner w-20 rounded-lg border border-white/[0.08] bg-[#0B0D12] py-1 pr-5 pl-2 text-right font-mono text-xs tabular-nums text-[#F5F2EB] focus:border-[#F5A623]/50 focus:outline-none"
                    />
                    <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 font-mono text-[10px] text-[#8F98AD]">
                      %
                    </span>
                  </div>
                </div>
              </div>

              {/* Cooldown (min) */}
              <div>
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="forge-cooldown" className="font-medium text-[#C5CCD9]">
                    Cooldown After Stop (min)
                  </label>
                  <span className="font-mono font-semibold tabular-nums text-[#F5F2EB]">
                    {cooldownBars} min
                  </span>
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <input
                    id="forge-cooldown"
                    type="range"
                    min={0}
                    max={30}
                    step={1}
                    value={cooldownBars}
                    onChange={(e) => {
                      const bars = Math.max(0, Math.min(30, Math.round(Number(e.target.value))));
                      setCooldownBars(bars);
                      setCooldownMinInput(String(bars));
                    }}
                    className="h-1.5 flex-1 cursor-pointer appearance-none rounded-lg bg-white/[0.1] accent-[#F5A623]"
                  />
                  <div className="relative">
                    <input
                      type="number"
                      min={0}
                      max={30}
                      step={1}
                      aria-label="Cooldown minutes"
                      value={cooldownMinInput}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setCooldownMinInput(raw);
                        if (raw.trim() === '') return;
                        const mins = Number(raw);
                        if (Number.isFinite(mins) && mins >= 0 && mins <= 30) {
                          setCooldownBars(Math.round(mins));
                        }
                      }}
                      onBlur={() => {
                        const mins = Number(cooldownMinInput);
                        const clampedMins = Number.isFinite(mins)
                          ? Math.max(0, Math.min(30, Math.round(mins)))
                          : cooldownBars;
                        setCooldownBars(clampedMins);
                        setCooldownMinInput(String(clampedMins));
                      }}
                      className="no-spinner w-20 rounded-lg border border-white/[0.08] bg-[#0B0D12] py-1 pr-7 pl-2 text-right font-mono text-xs tabular-nums text-[#F5F2EB] focus:border-[#F5A623]/50 focus:outline-none"
                    />
                    <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 font-mono text-[10px] text-[#8F98AD]">
                      m
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Step 2 & Step 3 Primary Actions */}
          <div className="flex flex-col gap-3 border-t border-white/[0.06] pt-5">
            {isCrowdedDraft && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F5A623]/45 bg-[#F5A623]/[0.1] px-3.5 py-2.5 shadow-[inset_0_1px_0_rgba(255,209,102,0.18)]">
                <div className="flex min-w-0 flex-1 items-start gap-2 text-xs leading-relaxed text-[#FFD166]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#F5A623]" />
                  <span>
                    Too similar to an existing public bot — identical copies split or lose HYPE prize weight. Click Auto-Mutate or tweak your idea first.
                  </span>
                </div>
                <button
                  type="button"
                  disabled={isMutating}
                  onClick={() => void handleMutate()}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/55 bg-[#F5A623]/20 px-3 py-1.5 font-display text-xs font-semibold text-[#FFD166] transition-colors hover:bg-[#F5A623]/30 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {isMutating ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  ) : (
                    <Dna className="h-3.5 w-3.5 shrink-0" />
                  )}
                  Auto-Mutate
                </button>
              </div>
            )}

            {hasZeroNativeGas && (
              <div className="flex items-center gap-2 rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/[0.08] px-3.5 py-2 text-xs text-[#FFD166]">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                <span>
                  0 HYPE detected for Elysium gas — add a small amount of HYPE to commit on-chain.
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                disabled={!liveParse.valid || isPreviewing || isCompiling}
                onClick={() => void handleRunPreview()}
                className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-white/[0.12] bg-white/[0.04] px-4 py-3 font-display text-xs font-semibold text-[#F5F2EB] transition-all hover:border-[#F5A623]/45 hover:bg-white/[0.07] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/[0.08] font-mono text-[10px] text-[#FFD166]">
                  2
                </span>
                {isPreviewing ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#F5A623]" />
                ) : (
                  <Play className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
                )}
                Run 6h Test
              </button>

              <button
                type="button"
                disabled={
                  !vaultConfigured ||
                  (!walletDisconnected && !liveParse.valid) ||
                  isCommitting ||
                  isConnecting
                }
                onClick={() => {
                  if (walletDisconnected) {
                    handleConnectWallet();
                    return;
                  }
                  void handleCommitToNextEpoch();
                }}
                className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-4 py-3 font-display text-xs font-semibold text-[#050608] shadow-[0_8px_24px_-8px_rgba(245,166,35,0.65)] transition-all hover:brightness-105 disabled:cursor-not-allowed disabled:border-white/[0.08] disabled:bg-white/[0.04] disabled:bg-none disabled:text-[#8F98AD] disabled:shadow-none"
              >
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-black/15 font-mono text-[10px]">
                  3
                </span>
                {isCommitting || isConnecting ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                ) : walletDisconnected ? (
                  <Wallet className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                )}
                {walletDisconnected
                  ? 'Connect Wallet to Commit'
                  : wrongChain
                    ? 'Switch & Commit'
                    : `Commit Round #${nextEpochId}`}
              </button>
            </div>

            {!vaultConfigured && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#F5A623]/25 bg-[#F5A623]/[0.07] px-3.5 py-2.5 text-xs text-[#FFD166]">
                <span className="inline-flex items-center gap-2 font-medium">
                  <ShieldCheck className="h-4 w-4 text-[#F5A623]" />
                  6h Backtest &amp; AI Mutator are live now
                </span>
                <span className="text-[11px] text-[#9FA8BE]">
                  On-chain Round #{nextEpochId} entry unlocks once RademaVault deploys.
                </span>
              </div>
            )}
          </div>

          {/* Pending Preimage Registration Recovery Card (Zero-Lockout Protection) */}
          <AnimatePresence>
            {pendingCommit && !isCommitting && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="rounded-xl border border-[#F5A623]/40 bg-[#F5A623]/[0.09] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-display text-xs font-semibold text-[#FFD166]">
                    <AlertTriangle className="h-4 w-4 text-[#F5A623]" />
                    On-Chain Commit Saved · Registration Pending (Round #{pendingCommit.epochId})
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isRetryingPreimage}
                      onClick={() => void handleRetryPendingCommit()}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/60 bg-[#F5A623] px-3 py-1.5 font-display text-xs font-semibold text-[#050608] transition-all hover:brightness-105 disabled:opacity-50"
                    >
                      {isRetryingPreimage ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      Retry Strategy Registration
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyBackupJson()}
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-white/[0.12] bg-[#050608]/80 px-2.5 py-1.5 font-mono text-[11px] text-[#C5CCD9] transition-colors hover:border-[#F5A623]/45 hover:text-[#FFD166]"
                    >
                      {copiedBackup ? (
                        <Check className="h-3 w-3 text-[#2EE59D]" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedBackup ? 'Copied JSON' : 'Copy Backup JSON'}
                    </button>
                    <button
                      type="button"
                      onClick={handleDismissPendingCommit}
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-1.5 font-mono text-[11px] text-[#8F98AD] transition-colors hover:border-white/[0.22] hover:text-[#F5F2EB]"
                    >
                      <X className="h-3 w-3" />
                      Dismiss
                    </button>
                  </div>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-[#C5CCD9]">
                  Your strategy hash and secret salt are safely preserved in local storage for this wallet so your Round #{pendingCommit.epochId} slot is never lost.
                  {pendingCommit.lastError ? ` Last error: ${pendingCommit.lastError}` : ''}
                </p>
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#050608]/80 px-3 py-2 font-mono text-[11px]">
                  <span className="truncate text-[#C5CCD9]">
                    hash: {truncateHash(pendingCommit.commitmentHash, 14, 12)} · {pendingCommit.asset}
                  </span>
                  <a
                    href={`${explorerBase}/tx/${pendingCommit.txHash}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[#FFD166] hover:text-[#F5A623]"
                  >
                    View Tx
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Celebratory Molten-Amber Confirmation Banner + 1-Click Jump to Next Round Queue */}
          <AnimatePresence>
            {commitReceipt && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="radema-card-amber rounded-xl p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 font-display text-sm font-semibold text-[#FFD166]">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-[#2EE59D]" />
                    <span>
                      Agent Locked for Round #{commitReceipt.epochId} ({commitReceipt.asset})
                    </span>
                    {receiptStartsIn && (
                      <span className="inline-flex items-center whitespace-nowrap rounded-full border border-[#F5A623]/35 bg-[#F5A623]/12 px-2.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-[#FFD166]">
                        Starts in {receiptStartsIn}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={onOpenNextRound}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-3 py-1.5 font-display text-xs font-semibold text-[#050608] transition-all hover:brightness-105"
                  >
                    View Your Agent in Next Round
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="mt-3 rounded-lg border border-white/[0.06] bg-[#050608]/70 px-3 py-2.5">
                  <div className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em] text-[#8F98AD]">
                    What Happens Next
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#C5CCD9]">
                    <span className="inline-flex items-center gap-1">
                      <strong className="font-mono text-[#FFD166]">1.</strong>
                      {receiptStartsIn ? (
                        <>
                          Round opens in{' '}
                          <span className="font-mono font-semibold tabular-nums text-[#F5F2EB]">
                            {receiptStartsIn}
                          </span>
                        </>
                      ) : (
                        'Round opens shortly'
                      )}
                    </span>
                    <span className="text-[#8F98AD]/60">→</span>
                    <span className="inline-flex items-center gap-1">
                      <strong className="font-mono text-[#FFD166]">2.</strong>
                      Runs sealed for 30m (zero copycats)
                    </span>
                    <span className="text-[#8F98AD]/60">→</span>
                    <span className="inline-flex items-center gap-1">
                      <strong className="font-mono text-[#FFD166]">3.</strong>
                      Claim HYPE in Earn HYPE 1h after settlement
                    </span>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#050608]/80 px-3 py-2 font-mono text-[11px]">
                  <span className="truncate text-[#C5CCD9]">
                    Commitment: {truncateHash(commitReceipt.commitmentHash, 14, 12)}
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void handleCopyHash(commitReceipt.commitmentHash)}
                      className="inline-flex items-center gap-1 text-[#FFD166] hover:text-[#F5A623]"
                    >
                      {copiedHash ? <Check className="h-3 w-3 text-[#2EE59D]" /> : <Copy className="h-3 w-3" />}
                      {copiedHash ? 'Copied' : 'Copy'}
                    </button>
                    <a
                      href={`${explorerBase}/tx/${commitReceipt.txHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[#C5CCD9] hover:text-[#FFD166]"
                    >
                      Tx
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.section>

        {/* Right Column: Step 2 Results Panel + Live #1 Ghost Race + Quant Diagnostics Lab */}
        <motion.section
          variants={PANEL_VARIANTS}
          className="radema-card-amber flex flex-col gap-4 rounded-2xl p-5 sm:p-6 xl:col-span-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-white/[0.06] pb-3.5">
            <div>
              <h2 className="font-display text-base font-semibold tracking-tight text-[#F5F2EB]">
                Live #1 Ghost Race &amp; Strategy Checkup
              </h2>
              <p className="mt-0.5 text-xs text-[#8F98AD]">
                Simulated on live Hyperliquid {MARKET_SPECS[asset].hlCoin} 1m prices with fees &amp; funding.
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {shareGhostUrl && (
                <a
                  href={shareGhostUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#F5A623]/45 bg-[#F5A623]/15 px-2.5 py-1 font-mono text-[10px] leading-none font-semibold text-[#FFD166] transition-colors hover:border-[#F5A623]/80 hover:bg-[#F5A623]/25"
                >
                  Share on X
                  <ArrowUpRight className="h-3 w-3 shrink-0" />
                </a>
              )}
              <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-[#F5A623]/35 bg-[#F5A623]/12 px-2.5 py-1 font-mono text-[9.5px] font-semibold tracking-wider text-[#FFD166]">
                6H PREVIEW · NON-SCORING
              </span>
            </div>
          </div>

          <DiagnosticEquitySvg preview={preview} isRunning={isPreviewing} />

          {previewError && (
            <div className="flex items-center gap-2 rounded-lg border border-[#FF4D6D]/35 bg-[#FF4D6D]/10 px-3 py-2 font-mono text-[11px] text-[#FF4D6D]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{previewError}</span>
            </div>
          )}

          {/* Clean 4 Primary Metrics */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {[
              {
                label: '6h Net Return',
                value: preview ? formatSignedPct(preview.metrics.netReturnPct, 2) : '—',
                tone:
                  preview && preview.metrics.netReturnPct > 0
                    ? 'text-[#2EE59D]'
                    : preview && preview.metrics.netReturnPct < 0
                      ? 'text-[#FF4D6D]'
                      : 'text-[#F5F2EB]',
              },
              {
                label: 'Max Drawdown',
                value: preview ? `-${(preview.metrics.maxDrawdown * 100).toFixed(2)}%` : '—',
                tone:
                  preview && preview.metrics.maxDrawdown > 0.05
                    ? 'text-[#FF4D6D]'
                    : 'text-[#F5F2EB]',
              },
              {
                label: 'Sharpe',
                value: preview ? preview.metrics.epochSharpe.toFixed(2) : '—',
                tone:
                  preview && preview.metrics.epochSharpe >= 0.5
                    ? 'text-[#2EE59D]'
                    : 'text-[#F5F2EB]',
              },
              {
                label: 'Consistency',
                value: preview ? `${preview.metrics.subWinPos}/4 win` : '—',
                tone:
                  preview && preview.metrics.subWinPos >= 3 ? 'text-[#2EE59D]' : 'text-[#F5F2EB]',
              },
            ].map((metric) => (
              <div
                key={metric.label}
                className="rounded-xl border border-white/[0.07] bg-[#050608]/75 px-3 py-2.5"
              >
                <div className="text-[10.5px] text-[#8F98AD]">{metric.label}</div>
                <div className={`mt-1 font-mono text-sm font-semibold tabular-nums ${metric.tone}`}>
                  {metric.value}
                </div>
              </div>
            ))}
          </div>

          {/* Pre-Commit Quant Diagnostics Lab (2x2 Compact Grid) */}
          {preview?.attribution && preview?.diagnostics && (
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#9FA8BE]">
                  Pre-Commit Diagnostics
                </span>
                <span className="font-mono text-[9.5px] text-[#8F98AD]">
                  Advisory Only · Never Blocks Commit
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {/* 1. 3-Way PnL Attribution */}
                {(() => {
                  const attr = preview.attribution;
                  const grossAbs = Math.abs(attr.grossReturnPct);
                  const feeAbs = Math.abs(attr.feeDragPct);
                  const fundAbs = Math.abs(attr.fundingPnlPct);
                  const rawTotal = grossAbs + feeAbs + fundAbs;
                  const grossW = rawTotal > 1e-9 ? Math.round((grossAbs / rawTotal) * 100) : 0;
                  const feeW = rawTotal > 1e-9 ? Math.round((feeAbs / rawTotal) * 100) : 0;
                  const fundW = rawTotal > 1e-9 ? Math.max(0, 100 - grossW - feeW) : 0;

                  return (
                    <div className="flex flex-col justify-between rounded-xl border border-white/[0.07] bg-[#050608]/75 p-3">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-[#C5CCD9]">
                            3-Way PnL Attribution
                          </span>
                          <span
                            className={`font-mono text-[10.5px] font-semibold tabular-nums ${
                              attr.netReturnPct >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                            }`}
                          >
                            Net {formatSignedPct(attr.netReturnPct, 2)}
                          </span>
                        </div>

                        <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                          <div
                            style={{ width: `${grossW}%` }}
                            className={attr.grossReturnPct >= 0 ? 'bg-[#2EE59D]' : 'bg-[#FF4D6D]'}
                            title={`Gross Alpha: ${formatSignedPct(attr.grossReturnPct, 2)}`}
                          />
                          <div
                            style={{ width: `${feeW}%` }}
                            className="bg-[#F5A623]"
                            title={`Fee Drag: -${feeAbs.toFixed(2)}%`}
                          />
                          <div
                            style={{ width: `${fundW}%` }}
                            className="bg-[#94A3B8]"
                            title={`Funding PnL: ${formatSignedPct(attr.fundingPnlPct, 2)}`}
                          />
                        </div>

                        <div className="mt-2.5 grid grid-cols-3 gap-1.5 font-mono text-[10px] tabular-nums">
                          <div>
                            <div className="text-[#8F98AD]">Gross</div>
                            <div
                              className={
                                attr.grossReturnPct >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                              }
                            >
                              {formatSignedPct(attr.grossReturnPct, 2)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[#8F98AD]">Fees</div>
                            <div className="text-[#F5A623]">-{feeAbs.toFixed(2)}%</div>
                          </div>
                          <div>
                            <div className="text-[#8F98AD]">Funding</div>
                            <div
                              className={
                                attr.fundingPnlPct >= 0 ? 'text-[#C5CCD9]' : 'text-[#FF4D6D]'
                              }
                            >
                              {formatSignedPct(attr.fundingPnlPct, 2)}
                            </div>
                          </div>
                        </div>
                      </div>

                      {canApplyFeeShield && (
                        <button
                          type="button"
                          disabled={isPreviewing || isCompiling}
                          onClick={() => void handleApplyFeeShield()}
                          className="mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#F5A623]/45 bg-[#F5A623]/15 px-2.5 py-1.5 font-mono text-[10.5px] font-semibold text-[#FFD166] transition-colors hover:bg-[#F5A623]/25 disabled:opacity-45"
                        >
                          <ShieldCheck className="h-3.5 w-3.5 text-[#F5A623]" />
                          Apply Fee Shield (ntz 0.12)
                        </button>
                      )}
                    </div>
                  );
                })()}

                {/* 2. 12x30m Rolling Rounds */}
                {(() => {
                  const rr = preview.diagnostics.rollingRounds;
                  const maxAbsRound = Math.max(
                    0.15,
                    ...rr.rounds.map((r) => Math.abs(r.netReturnPct)),
                  );

                  return (
                    <div className="flex flex-col rounded-xl border border-white/[0.07] bg-[#050608]/75 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#C5CCD9]">
                          12×30m Rolling Rounds
                        </span>
                        <span className="shrink-0 whitespace-nowrap font-mono text-[10.5px] font-semibold tabular-nums text-[#F5F2EB]">
                          {rr.positiveRounds} / {rr.totalRounds} Positive
                        </span>
                      </div>

                      <div className="mt-auto pt-2.5">
                        <div className="flex h-10 items-end gap-1">
                          {rr.rounds.map((round) => {
                            const heightPct = Math.max(
                              18,
                              Math.min(100, Math.round((Math.abs(round.netReturnPct) / maxAbsRound) * 100)),
                            );
                            return (
                              <div
                                key={round.index}
                                title={`Round ${round.index + 1}: ${formatSignedPct(round.netReturnPct, 2)}`}
                                className="flex h-full flex-1 items-end"
                              >
                                <div
                                  style={{ height: `${heightPct}%` }}
                                  className={`w-full rounded-sm transition-opacity hover:opacity-100 ${
                                    round.passedPositive
                                      ? 'bg-[#2EE59D]/85'
                                      : 'bg-[#FF4D6D]/80'
                                  }`}
                                />
                              </div>
                            );
                          })}
                        </div>

                        <div className="mt-2 flex items-center justify-between font-mono text-[10px] tabular-nums text-[#8F98AD]">
                          <span>
                            Win Rate:{' '}
                            <strong
                              className={
                                rr.winRatePct >= 50 ? 'text-[#2EE59D]' : 'text-[#FFD166]'
                              }
                            >
                              {rr.winRatePct.toFixed(0)}%
                            </strong>
                          </span>
                          <span>
                            {formatSignedPct(rr.worstRoundPct, 2)} /{' '}
                            {formatSignedPct(rr.bestRoundPct, 2)}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* 3. Public-Pool Originality (MMC) */}
                {(() => {
                  const orig = preview.diagnostics.originality;
                  const levelTone =
                    orig.crowdingLevel === 'ORIGINAL'
                      ? 'border-[#2EE59D]/35 bg-[#2EE59D]/12 text-[#2EE59D]'
                      : orig.crowdingLevel === 'MODERATE'
                        ? 'border-[#F5A623]/35 bg-[#F5A623]/12 text-[#FFD166]'
                        : 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]';
                  const barTone =
                    orig.crowdingLevel === 'ORIGINAL'
                      ? 'bg-[#2EE59D]'
                      : orig.crowdingLevel === 'MODERATE'
                        ? 'bg-[#F5A623]'
                        : 'bg-[#FF4D6D]';

                  return (
                    <div className="flex flex-col justify-between rounded-xl border border-white/[0.07] bg-[#050608]/75 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#C5CCD9]">
                          Uniqueness
                        </span>
                        <span
                          className={`whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[9.5px] font-semibold ${levelTone}`}
                        >
                          {orig.crowdingLevel}
                        </span>
                      </div>

                      <div className="mt-2 flex items-baseline justify-between gap-2">
                        <span className="font-mono text-lg font-semibold tabular-nums text-[#F5F2EB]">
                          {orig.originalityPct.toFixed(0)}%
                        </span>
                        <span className="truncate font-mono text-[10px] text-[#9FA8BE]">
                          vs {orig.mostSimilarName ?? 'Protocol Pool'}
                        </span>
                      </div>

                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                        <div
                          style={{ width: `${Math.max(4, Math.min(100, orig.originalityPct))}%` }}
                          className={`h-full rounded-full ${barTone}`}
                        />
                      </div>

                      <div className="mt-2 flex items-center justify-between font-mono text-[9.5px] text-[#8F98AD]">
                        <span>Public protocol pool only</span>
                        <span className="tabular-nums">
                          {orig.crowdingLevel === 'CROWDED'
                            ? 'Low MMC Bonus'
                            : `|r| ${orig.maxAbsCorr.toFixed(2)}`}
                        </span>
                      </div>
                    </div>
                  );
                })()}

                {/* 4. 4-Perturbation Overfit Stress */}
                {(() => {
                  const rob = preview.diagnostics.robustness;
                  const gradeTone =
                    rob.grade === 'ROBUST'
                      ? 'border-[#2EE59D]/35 bg-[#2EE59D]/12 text-[#2EE59D]'
                      : rob.grade === 'MODERATE'
                        ? 'border-[#F5A623]/35 bg-[#F5A623]/12 text-[#FFD166]'
                        : 'border-[#FF4D6D]/35 bg-[#FF4D6D]/12 text-[#FF4D6D]';

                  return (
                    <div className="flex flex-col justify-between rounded-xl border border-white/[0.07] bg-[#050608]/75 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#C5CCD9]">
                          Overfit Stress
                        </span>
                        <span
                          className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[9.5px] font-semibold tabular-nums ${gradeTone}`}
                        >
                          {rob.grade} {rob.passedCount}/{rob.totalChecks}
                        </span>
                      </div>

                      <div className="mt-2.5 grid grid-cols-2 gap-1.5">
                        {rob.checks.map((check) => (
                          <div
                            key={check.id}
                            className={`flex items-center justify-between gap-1 rounded-lg border px-2 py-1 font-mono text-[9.5px] tabular-nums ${
                              check.passed
                                ? 'border-[#2EE59D]/20 bg-[#2EE59D]/[0.07] text-[#C5CCD9]'
                                : 'border-[#FF4D6D]/25 bg-[#FF4D6D]/[0.07] text-[#C5CCD9]'
                            }`}
                          >
                            <span className="inline-flex min-w-0 items-center gap-1 whitespace-nowrap">
                              {check.passed ? (
                                <CheckCircle2 className="h-2.5 w-2.5 shrink-0 text-[#2EE59D]" />
                              ) : (
                                <AlertTriangle className="h-2.5 w-2.5 shrink-0 text-[#FF4D6D]" />
                              )}
                              <span className="truncate">
                                {ROBUSTNESS_CHECK_LABELS[check.id] ?? check.label}
                              </span>
                            </span>
                            <span
                              className={`shrink-0 whitespace-nowrap ${
                                check.passed ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                              }`}
                            >
                              {formatSignedPct(check.netReturnPct, 1)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          )}

          {/* Qualification Readiness + Collapsible Technical Details */}
          <div className="mt-auto flex flex-col gap-3">
            <div className="flex flex-col gap-2.5 rounded-xl border border-white/[0.06] bg-[#050608]/65 px-4 py-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[#9FA8BE]">
                  Arena Readiness:{' '}
                  {preview ? (
                    <strong className={preview.metrics.passedGate ? 'text-[#2EE59D]' : 'text-[#FFD166]'}>
                      {preview.metrics.passedGate ? 'Passes Quality Gate' : 'Below Quality Gate'}
                    </strong>
                  ) : (
                    <strong className="text-[#8F98AD]">Pending</strong>
                  )}
                </span>

                <button
                  type="button"
                  onClick={() => setShowMoreStats((prev) => !prev)}
                  className="inline-flex items-center gap-1 whitespace-nowrap font-mono text-[11px] text-[#8F98AD] transition-colors hover:text-[#F5F2EB]"
                >
                  {showMoreStats ? 'Hide details' : 'More details'}
                  {showMoreStats ? (
                    <ChevronUp className="h-3 w-3" />
                  ) : (
                    <ChevronDown className="h-3 w-3" />
                  )}
                </button>
              </div>

              {preview && (
                <div className="flex flex-wrap gap-1.5">
                  {[
                    {
                      label: 'Active ≥ 6m',
                      passed: preview.metrics.activeBars >= 6,
                      detail: `${preview.metrics.activeBars} active minutes (min 6m)`,
                    },
                    {
                      label: 'Drawdown ≤ 5%',
                      passed: preview.metrics.maxDrawdown <= 0.05,
                      detail: `-${(preview.metrics.maxDrawdown * 100).toFixed(2)}% max drawdown (max 5.00%)`,
                    },
                    {
                      label: 'Signal t ≥ 1.50',
                      passed: preview.metrics.tStat >= 1.5,
                      detail: `Signal Strength t = ${preview.metrics.tStat.toFixed(2)} (min 1.50)`,
                    },
                    {
                      label: 'Steady ≥ 3/4',
                      passed: preview.metrics.subWinPos >= 3,
                      detail: `${preview.metrics.subWinPos}/4 positive quarters (min 3/4)`,
                    },
                  ].map((check) => (
                    <span
                      key={check.label}
                      title={check.detail}
                      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-medium ${
                        check.passed
                          ? 'border-[#2EE59D]/30 bg-[#2EE59D]/10 text-[#2EE59D]'
                          : 'border-[#F5A623]/35 bg-[#F5A623]/12 text-[#FFD166]'
                      }`}
                    >
                      {check.passed ? (
                        <CheckCircle2 className="h-3 w-3 shrink-0 text-[#2EE59D]" />
                      ) : (
                        <AlertTriangle className="h-3 w-3 shrink-0 text-[#F5A623]" />
                      )}
                      {check.label}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <AnimatePresence initial={false}>
              {showMoreStats && (
                <motion.div
                  key="more-diagnostic-details"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.2, ease: RADEMA_EASE }}
                  className="overflow-hidden"
                >
                  <div className="grid grid-cols-3 gap-2 rounded-xl border border-white/[0.06] bg-[#050608]/65 p-3 font-mono text-[11px] tabular-nums">
                    <div>
                      <div className="text-[10px] text-[#8F98AD]">Ann. Sharpe</div>
                      <div className="mt-0.5 text-[#F5F2EB]">
                        {preview ? preview.metrics.annualizedSharpe.toFixed(2) : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#8F98AD]">Signal Strength (t)</div>
                      <div className="mt-0.5 text-[#F5F2EB]">
                        {preview ? preview.metrics.tStat.toFixed(2) : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#8F98AD]">Turnover</div>
                      <div className="mt-0.5 text-[#F5F2EB]">
                        {preview ? `${preview.metrics.totalTurnover.toFixed(2)}×` : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#8F98AD]">Active Bars</div>
                      <div className="mt-0.5 text-[#F5F2EB]">
                        {preview ? preview.metrics.activeBars : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#8F98AD]">Stop Triggers</div>
                      <div className="mt-0.5 text-[#F5F2EB]">
                        {preview ? preview.metrics.stopLossTriggers : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#8F98AD]">Formula Size</div>
                      <div className="mt-0.5 text-[#F5F2EB]">
                        {effectiveNodes}/{DSL_MAX_NODES} · d{effectiveDepth}/{DSL_MAX_DEPTH}
                      </div>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </motion.section>
      </div>
    </motion.div>
  );
}
