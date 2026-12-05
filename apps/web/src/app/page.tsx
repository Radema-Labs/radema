import type { Metadata } from 'next';
import { TerminalShell } from '@/components/TerminalShell';
import type { TerminalDeepLink } from '@/lib/api-types';
import { formatSignedPct } from '@/lib/format';
import {
  buildOgCardImagePath,
  resolveFlexCardData,
  sanitizeAgentId,
  sanitizeEpochId,
  sanitizeTerminalTab,
} from '@/lib/og/card-data';

type RawSearchParams = Record<string, string | string[] | undefined>;

interface HomePageProps {
  searchParams: Promise<RawSearchParams>;
}

const DEFAULT_TITLE = 'RADEMA — Autonomous Agent Arena';
const DEFAULT_DESCRIPTION = 'Where backtests die and out-of-sample alpha survives.';

function firstParam(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return undefined;
}

export async function generateMetadata({ searchParams }: HomePageProps): Promise<Metadata> {
  try {
    const params = await searchParams;
    const agentId = sanitizeAgentId(firstParam(params.agent));
    const cloneAgentId = sanitizeAgentId(firstParam(params.clone));
    const epochId = sanitizeEpochId(firstParam(params.epoch));
    const targetAgentId = cloneAgentId ?? agentId;

    const card = await resolveFlexCardData({
      agentId: targetAgentId,
      epochId,
    });

    const imageUrl =
      card.kind === 'settled_epoch'
        ? buildOgCardImagePath({ epochId: card.epochId })
        : card.kind === 'settled_agent'
          ? buildOgCardImagePath({ epochId: card.epochId, agentId: card.agentId })
          : buildOgCardImagePath({ agentId: card.agentId });

    const title =
      cloneAgentId && card.kind !== 'settled_epoch'
        ? `Beat ${card.agentName} (${formatSignedPct(card.netReturnPct, 2)}) · RADEMA`
        : card.shareTitle;
    const description = card.shareDescription;

    return {
      title,
      description,
      openGraph: {
        title,
        description,
        siteName: 'RADEMA',
        type: 'website',
        images: [
          {
            url: imageUrl,
            width: 1200,
            height: 630,
            alt: title,
          },
        ],
      },
      twitter: {
        card: 'summary_large_image',
        title,
        description,
        images: [imageUrl],
      },
    };
  } catch {
    return {
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      openGraph: {
        title: DEFAULT_TITLE,
        description: DEFAULT_DESCRIPTION,
        siteName: 'RADEMA',
        type: 'website',
        images: [
          {
            url: '/api/og/card',
            width: 1200,
            height: 630,
            alt: DEFAULT_TITLE,
          },
        ],
      },
      twitter: {
        card: 'summary_large_image',
        title: DEFAULT_TITLE,
        description: DEFAULT_DESCRIPTION,
        images: ['/api/og/card'],
      },
    };
  }
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const params = await searchParams;
  const tab = sanitizeTerminalTab(firstParam(params.tab)) ?? undefined;
  const agentId = sanitizeAgentId(firstParam(params.agent)) ?? undefined;
  const cloneAgentId = sanitizeAgentId(firstParam(params.clone)) ?? undefined;
  const epochId = sanitizeEpochId(firstParam(params.epoch)) ?? undefined;

  const hasDeepLink =
    tab !== undefined ||
    agentId !== undefined ||
    cloneAgentId !== undefined ||
    epochId !== undefined;

  const initialDeepLink: TerminalDeepLink | undefined = hasDeepLink
    ? { tab, agentId, cloneAgentId, epochId }
    : undefined;

  return <TerminalShell initialDeepLink={initialDeepLink} />;
}
