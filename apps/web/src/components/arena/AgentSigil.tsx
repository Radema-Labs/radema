'use client';

import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';

export const AGENT_ACCENT_PALETTE = [
  '#F5A623', // 0: Molten Amber — Chevron Spear
  '#E5E7EB', // 1: Alabaster Bone — Orbital Ring
  '#38BDF8', // 2: Ice Slate — Split Prism
  '#FB7185', // 3: Copper Rose — Iron Anvil
  '#34D399', // 4: Mint Jade — Twin Wave
  '#C084FC', // 5: Muted Violet — Obsidian Diamond
] as const;

export const AGENT_CREST_NAMES = [
  'Chevron Spear',
  'Orbital Ring',
  'Split Prism',
  'Iron Anvil',
  'Twin Wave',
  'Obsidian Diamond',
] as const;

const GENESIS_INDEX_MAP: Record<string, number> = {
  'GEN-001': 0,
  'GEN-002': 1,
  'GEN-003': 2,
  'GEN-004': 3,
  'GEN-005': 4,
  'GEN-006': 5,
};

export function getAgentColorIndex(strategyId: string, fallbackIndex?: number): number {
  const genesisIdx = GENESIS_INDEX_MAP[strategyId];
  if (genesisIdx !== undefined) return genesisIdx;

  if (strategyId.length > 0) {
    let hash = 2166136261;
    for (let i = 0; i < strategyId.length; i += 1) {
      hash ^= strategyId.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0) % AGENT_ACCENT_PALETTE.length;
  }

  if (typeof fallbackIndex === 'number' && Number.isFinite(fallbackIndex)) {
    return Math.abs(Math.floor(fallbackIndex)) % AGENT_ACCENT_PALETTE.length;
  }
  return 0;
}

export function getAgentAccentColor(strategyId: string, index?: number): string {
  const paletteIdx = getAgentColorIndex(strategyId, index);
  return AGENT_ACCENT_PALETTE[paletteIdx] ?? AGENT_ACCENT_PALETTE[0];
}

export function getAgentShortName(name: string, maxLen = 13): string {
  const trimmed = name.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

export function getAgentPlainBio(strategy: PublicScoredStrategy): string {
  const { asset, origin, dsl, stopLossBps } = strategy.genome;
  if (origin === 'user') {
    return `Sealed ${asset} user agent competing for live HYPE rewards`;
  }

  const stopPct = (stopLossBps / 100).toFixed(1);
  const lower = dsl.toLowerCase();

  let style = 'systematic momentum trader';
  if (lower.includes('funding_z') || lower.includes('funding_delta') || lower.includes('funding()')) {
    if (lower.includes('zscore') || lower.includes('-')) {
      style = 'funding-rate mean reversion';
    } else {
      style = 'funding-flow momentum';
    }
  } else if (lower.includes('beta_spread')) {
    style = 'BTC spread relative-value trader';
  } else if (lower.includes('volume_z') || lower.includes('pressure')) {
    style = 'volume & orderflow breakout';
  } else if (lower.includes('vol(')) {
    style = 'volatility-gated trend follower';
  } else if (lower.includes('zscore')) {
    style = 'mean-reversion oscillator';
  } else if (lower.includes('ema') || lower.includes('ret(')) {
    style = 'trend follower';
  }

  return `${asset} ${style} · ${stopPct}% stop-loss`;
}

/**
 * Pure SVG geometric crest primitives positioned in a 24x24 viewBox.
 * Shared between standalone <AgentSigil /> medallions and SVG chart callout pills.
 */
export function AgentSigilCrest({
  crestIndex,
  color,
}: {
  crestIndex: number;
  color: string;
}) {
  const idx = ((crestIndex % 6) + 6) % 6;

  switch (idx) {
    case 0:
      // Chevron Spear
      return (
        <g stroke={color} strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" fill="none">
          <path d="M12 5.2 L16.8 11.4" />
          <path d="M12 5.2 L7.2 11.4" />
          <path d="M12 10.2 L16.2 15.6" opacity="0.72" />
          <path d="M12 10.2 L7.8 15.6" opacity="0.72" />
          <path d="M12 5.8 L12 18.6" />
        </g>
      );
    case 1:
      // Orbital Ring
      return (
        <g stroke={color} strokeWidth="1.55" strokeLinecap="round" fill="none">
          <ellipse cx="12" cy="12" rx="6.6" ry="3.2" transform="rotate(-32 12 12)" />
          <circle cx="12" cy="12" r="2.1" fill={color} stroke="none" />
          <circle cx="16.8" cy="8.4" r="1.15" fill={color} stroke="none" opacity="0.85" />
        </g>
      );
    case 2:
      // Split Prism
      return (
        <g stroke={color} strokeWidth="1.55" strokeLinejoin="round" strokeLinecap="round" fill="none">
          <polygon points="12,5.3 18.2,17.2 5.8,17.2" />
          <line x1="12" y1="5.3" x2="12" y2="17.2" opacity="0.78" />
          <line x1="8.8" y1="13.8" x2="15.2" y2="13.8" opacity="0.45" />
        </g>
      );
    case 3:
      // Iron Anvil
      return (
        <g stroke={color} strokeWidth="1.55" strokeLinejoin="round" strokeLinecap="round" fill="none">
          <path d="M6.2 7.4 H17.8 L15.6 11.4 H8.4 Z" />
          <path d="M9.4 11.4 V14.8 H14.6 V11.4" />
          <path d="M6.8 17.4 H17.2" />
        </g>
      );
    case 4:
      // Twin Wave
      return (
        <g stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none">
          <path d="M5.6 10.4 L8.6 7.4 L12 10.8 L15.4 7.4 L18.4 10.4" />
          <path d="M5.6 15.6 L8.6 12.6 L12 16.0 L15.4 12.6 L18.4 15.6" opacity="0.7" />
        </g>
      );
    default:
      // Obsidian Diamond
      return (
        <g stroke={color} strokeWidth="1.55" strokeLinejoin="round" fill="none">
          <polygon points="12,5 18.4,12 12,19 5.6,12" />
          <polygon points="12,8.6 15,12 12,15.4 9,12" fill={color} fillOpacity="0.22" strokeWidth="1.2" />
        </g>
      );
  }
}

export interface AgentSigilProps {
  strategyId: string;
  index?: number;
  size?: number;
  variant?: 'circle' | 'squircle';
  colorOverride?: string;
  className?: string;
}

export function AgentSigil({
  strategyId,
  index,
  size = 32,
  variant = 'squircle',
  colorOverride,
  className = '',
}: AgentSigilProps) {
  const crestIndex = getAgentColorIndex(strategyId, index);
  const color = colorOverride ?? getAgentAccentColor(strategyId, index);
  const radius = variant === 'circle' ? 11.2 : 6.2;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <rect
        x="1"
        y="1"
        width="22"
        height="22"
        rx={radius}
        fill="#0D1016"
        stroke={color}
        strokeWidth="1.5"
        strokeOpacity="0.88"
      />
      <rect
        x="2.2"
        y="2.2"
        width="19.6"
        height="19.6"
        rx={Math.max(3, radius - 1.2)}
        fill="none"
        stroke="rgba(245, 242, 235, 0.06)"
        strokeWidth="0.75"
      />
      <AgentSigilCrest crestIndex={crestIndex} color={color} />
    </svg>
  );
}
