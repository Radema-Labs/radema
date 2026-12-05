import type { TerminalTab } from '@/lib/api-types';

const AGENT_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_EPOCH_ID = 1_000_000;
const VALID_TABS: ReadonlySet<string> = new Set<TerminalTab>(['arena', 'forge', 'vault', 'proofs']);

export function sanitizeAgentId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  if (!AGENT_ID_REGEX.test(trimmed)) return null;
  return trimmed;
}

export function sanitizeEpochId(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 1 || raw > MAX_EPOCH_ID) return null;
    return raw;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_EPOCH_ID) return null;
  return parsed;
}

export function sanitizeTerminalTab(raw: string | null | undefined): TerminalTab | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (!VALID_TABS.has(normalized)) return null;
  return normalized as TerminalTab;
}

export function buildOgCardImagePath(opts: {
  agentId?: string | null;
  epochId?: number | string | null;
}): string {
  const agent = sanitizeAgentId(opts.agentId);
  const epoch = sanitizeEpochId(opts.epochId);
  const params: string[] = [];
  if (epoch !== null) {
    params.push(`epoch=${encodeURIComponent(String(epoch))}`);
  }
  if (agent !== null) {
    params.push(`agent=${encodeURIComponent(agent)}`);
  }
  return params.length > 0 ? `/api/og/card?${params.join('&')}` : '/api/og/card';
}

export function buildFlexShareUrl(
  baseUrl: string,
  opts: {
    agentId?: string | null;
    cloneAgentId?: string | null;
    epochId?: number | string | null;
    tab?: TerminalTab | null;
  },
): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const cloneId = sanitizeAgentId(opts.cloneAgentId);
  const agentId = sanitizeAgentId(opts.agentId);
  const epochId = sanitizeEpochId(opts.epochId);
  const tab = sanitizeTerminalTab(opts.tab);

  const params: string[] = [];
  if (cloneId) {
    params.push(`clone=${encodeURIComponent(cloneId)}`);
    if (epochId !== null) {
      params.push(`epoch=${encodeURIComponent(String(epochId))}`);
    }
  } else if (agentId) {
    params.push(`agent=${encodeURIComponent(agentId)}`);
    if (epochId !== null) {
      params.push(`epoch=${encodeURIComponent(String(epochId))}`);
    }
  } else if (epochId !== null) {
    params.push(`epoch=${encodeURIComponent(String(epochId))}`);
  } else if (tab) {
    params.push(`tab=${encodeURIComponent(tab)}`);
  }

  const query = params.length > 0 ? `?${params.join('&')}` : '';
  return `${cleanBase}/${query}`;
}

export function buildXIntentUrl(text: string, shareUrl: string): string {
  return `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(shareUrl)}`;
}
