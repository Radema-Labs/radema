import React from 'react';
import { ImageResponse } from 'next/og';
import type { NextRequest } from 'next/server';
import { formatSignedPct, formatSignedUsd } from '@/lib/format';
import { resolveFlexCardData, type FlexCardData } from '@/lib/og/card-data';
import { checkRateLimit, extractClientIp } from '@/lib/runtime/rate-limit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 630;
const CACHE_CONTROL_HEADER = 'public, max-age=30, s-maxage=30, stale-while-revalidate=60';
const OG_PNG_CACHE_TTL_MS = 30_000;
const MAX_OG_PNG_CACHE_ENTRIES = 64;

interface CachedOgPng {
  bytes: ArrayBuffer;
  expiresAtMs: number;
}

const ogPngCache = new Map<string, CachedOgPng>();

function buildOgCacheKey(card: FlexCardData): string {
  if (card.kind === 'settled_epoch') {
    return `settled_epoch:${card.epochId}:-`;
  }
  if (card.kind === 'live_agent') {
    return `live_agent:${card.epochId}:${card.agentId}:${card.isFallbackBenchmark ? 'bench' : 'live'}`;
  }
  return `settled_agent:${card.epochId}:${card.agentId}`;
}

function setBoundedOgCache(key: string, bytes: ArrayBuffer, nowMs: number): void {
  if (ogPngCache.has(key)) {
    ogPngCache.delete(key);
  } else if (ogPngCache.size >= MAX_OG_PNG_CACHE_ENTRIES) {
    for (const [k, entry] of ogPngCache) {
      if (entry.expiresAtMs <= nowMs) {
        ogPngCache.delete(k);
      }
    }
    while (ogPngCache.size >= MAX_OG_PNG_CACHE_ENTRIES) {
      const oldestKey = ogPngCache.keys().next().value;
      if (oldestKey === undefined) break;
      ogPngCache.delete(oldestKey);
    }
  }
  ogPngCache.set(key, {
    bytes,
    expiresAtMs: nowMs + OG_PNG_CACHE_TTL_MS,
  });
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`;
}

function MetricPill({
  label,
  value,
  accentColor = '#F5F2EB',
}: {
  label: string;
  value: string;
  accentColor?: string;
}) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '12px 18px',
        borderRadius: 14,
        border: '1px solid rgba(255, 255, 255, 0.09)',
        backgroundColor: '#050608',
        minWidth: 148,
      }}
    >
      <div
        style={{
          display: 'flex',
          fontSize: 13,
          color: '#8F98AD',
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
        }}
      >
        {label}
      </div>
      <div
        style={{
          display: 'flex',
          fontSize: 22,
          fontWeight: 700,
          color: accentColor,
        }}
      >
        {value}
      </div>
    </div>
  );
}

function FlexCardCanvas({ card }: { card: FlexCardData }) {
  const isLiveAgent = card.kind === 'live_agent';
  const isSettledAgent = card.kind === 'settled_agent';
  const isPositive =
    card.kind === 'settled_epoch'
      ? (card.topAgentReturnPct ?? 0) >= 0
      : card.netReturnPct >= 0;

  const returnColor = isPositive ? '#2EE59D' : '#FF4D6D';
  const badgeText = isLiveAgent
    ? `ROUND #${card.epochId} · LIVE 30M`
    : `ROUND #${card.epochId} · MERKLE VERIFIED`;

  return (
    <div
      style={{
        display: 'flex',
        width: '100%',
        height: '100%',
        backgroundColor: '#050608',
        backgroundImage:
          'radial-gradient(circle at 86% 12%, rgba(245, 166, 35, 0.22), rgba(5, 6, 8, 0) 48%), radial-gradient(circle at 12% 90%, rgba(46, 229, 157, 0.12), rgba(5, 6, 8, 0) 44%)',
        padding: 36,
        color: '#F5F2EB',
        fontFamily: 'sans-serif',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          width: '100%',
          height: '100%',
          borderRadius: 24,
          border: '1px solid rgba(255, 255, 255, 0.11)',
          backgroundColor: '#0B0D12',
          overflow: 'hidden',
        }}
      >
        {/* Top Molten Amber Hairline */}
        <div
          style={{
            display: 'flex',
            width: '100%',
            height: 4,
            backgroundImage: 'linear-gradient(90deg, #F5A623 0%, #FFD166 50%, rgba(245,166,35,0.18) 100%)',
          }}
        />

        {/* Card Content */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            flex: 1,
            padding: '28px 40px 30px 40px',
          }}
        >
          {/* Header Row */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 38,
                  height: 38,
                  borderRadius: 11,
                  border: '1px solid rgba(245, 166, 35, 0.5)',
                  backgroundColor: '#050608',
                }}
              >
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M3 17.5C6.4 17.5 8.4 6.5 12 6.5C15.6 6.5 17.6 17.5 21 17.5"
                    stroke="#FFD166"
                    strokeWidth="2.3"
                    strokeLinecap="round"
                  />
                  <path
                    d="M6.2 18.5C8.9 18.5 10.2 11.8 12.8 11.8C15.4 11.8 16.8 18.5 19.6 18.5"
                    stroke="#F5A623"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <div
                  style={{
                    display: 'flex',
                    fontSize: 18,
                    fontWeight: 700,
                    letterSpacing: '0.2em',
                    color: '#F5F2EB',
                  }}
                >
                  RADEMA
                </div>
                <div
                  style={{
                    display: 'flex',
                    fontSize: 12,
                    color: '#8F98AD',
                    letterSpacing: '0.12em',
                  }}
                >
                  AUTONOMOUS AGENT ARENA
                </div>
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                padding: '9px 18px',
                borderRadius: 999,
                border: isLiveAgent
                  ? '1px solid rgba(46, 229, 157, 0.38)'
                  : '1px solid rgba(245, 166, 35, 0.45)',
                backgroundColor: isLiveAgent
                  ? 'rgba(46, 229, 157, 0.12)'
                  : 'rgba(245, 166, 35, 0.14)',
                color: isLiveAgent ? '#2EE59D' : '#FFD166',
                fontSize: 14,
                fontWeight: 700,
                letterSpacing: '0.1em',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  width: 8,
                  height: 8,
                  borderRadius: 999,
                  backgroundColor: isLiveAgent ? '#2EE59D' : '#F5A623',
                }}
              />
              <div style={{ display: 'flex' }}>{badgeText}</div>
            </div>
          </div>

          {/* Main Split Body */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'stretch',
              justifyContent: 'space-between',
              gap: 34,
              marginTop: 22,
              marginBottom: 22,
              flex: 1,
            }}
          >
            {/* Left Primary Readout */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                flex: 1,
              }}
            >
              {card.kind === 'settled_epoch' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        padding: '5px 12px',
                        borderRadius: 8,
                        backgroundColor: 'rgba(245, 166, 35, 0.18)',
                        color: '#FFD166',
                        fontSize: 14,
                        fontWeight: 700,
                        letterSpacing: '0.08em',
                      }}
                    >
                      ON-CHAIN SETTLEMENT PROOF
                    </div>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      fontSize: 42,
                      fontWeight: 700,
                      letterSpacing: '-0.02em',
                      color: '#F5F2EB',
                    }}
                  >
                    {`Round #${card.epochId} Settled`}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div
                      style={{
                        display: 'flex',
                        fontSize: 14,
                        color: '#8F98AD',
                        letterSpacing: '0.08em',
                        textTransform: 'uppercase',
                      }}
                    >
                      TOTAL HYPE DISTRIBUTED
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'row',
                        alignItems: 'baseline',
                        gap: 14,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          fontSize: 70,
                          fontWeight: 800,
                          letterSpacing: '-0.03em',
                          color: '#FFD166',
                          lineHeight: 1.05,
                        }}
                      >
                        {card.totalEpochPayoutHype}
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          fontSize: 28,
                          fontWeight: 700,
                          color: '#F5A623',
                        }}
                      >
                        HYPE
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        padding: '5px 12px',
                        borderRadius: 8,
                        backgroundColor: 'rgba(245, 166, 35, 0.18)',
                        color: '#FFD166',
                        fontSize: 14,
                        fontWeight: 700,
                        letterSpacing: '0.08em',
                      }}
                    >
                      {`RANK #${card.rank}`}
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        padding: '5px 12px',
                        borderRadius: 8,
                        border: '1px solid rgba(255, 255, 255, 0.12)',
                        backgroundColor: 'rgba(255, 255, 255, 0.04)',
                        color: '#D8DCE6',
                        fontSize: 14,
                        fontWeight: 700,
                        letterSpacing: '0.06em',
                      }}
                    >
                      {`${card.asset}-PERP`}
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        padding: '5px 12px',
                        borderRadius: 8,
                        border: '1px solid rgba(255, 255, 255, 0.08)',
                        color: '#8F98AD',
                        fontSize: 13,
                        fontWeight: 600,
                      }}
                    >
                      {truncateText(card.agentId, 20)}
                    </div>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      fontSize: 40,
                      fontWeight: 700,
                      letterSpacing: '-0.02em',
                      color: '#F5F2EB',
                    }}
                  >
                    {truncateText(card.agentName, 24)}
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'row',
                      alignItems: 'baseline',
                      gap: 20,
                      marginTop: 4,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        fontSize: 74,
                        fontWeight: 800,
                        letterSpacing: '-0.03em',
                        color: returnColor,
                        lineHeight: 1.02,
                      }}
                    >
                      {formatSignedPct(card.netReturnPct, 2)}
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          fontSize: 24,
                          fontWeight: 700,
                          color: '#F5F2EB',
                        }}
                      >
                        {formatSignedUsd(card.pnl10kUsd, Math.abs(card.pnl10kUsd) >= 100 ? 0 : 2)}
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          fontSize: 13,
                          color: '#8F98AD',
                        }}
                      >
                        on $10K notional
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Metrics Pill Row */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'row',
                  gap: 14,
                  marginTop: 18,
                  width: '100%',
                }}
              >
                {card.kind === 'settled_epoch' ? (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'row',
                      gap: 14,
                      width: '100%',
                    }}
                  >
                    <MetricPill
                      label="Jackpot Winners"
                      value={String(card.jackpotWinnersCount)}
                      accentColor="#FFD166"
                    />
                    <MetricPill
                      label="Agents Ranked"
                      value={String(card.strategiesCount)}
                      accentColor="#F5F2EB"
                    />
                    <MetricPill
                      label="Top Return"
                      value={
                        card.topAgentReturnPct !== null
                          ? formatSignedPct(card.topAgentReturnPct, 2)
                          : '—'
                      }
                      accentColor={returnColor}
                    />
                  </div>
                ) : (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'row',
                      gap: 14,
                      width: '100%',
                    }}
                  >
                    <MetricPill
                      label="Quality Score"
                      value={card.qualityScore.toFixed(2)}
                      accentColor="#FFD166"
                    />
                    <MetricPill
                      label="Epoch Sharpe"
                      value={card.epochSharpe.toFixed(2)}
                      accentColor="#F5F2EB"
                    />
                    <MetricPill
                      label="Survival Gate"
                      value={card.passedGate ? 'QUALIFIED' : 'TRACKING'}
                      accentColor={card.passedGate ? '#2EE59D' : '#9FA8BE'}
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Right Visual Panel: Sparkline (live agent) OR Proof Verification Panel (settled) */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                width: 470,
                borderRadius: 20,
                border: isLiveAgent
                  ? '1px solid rgba(255, 255, 255, 0.09)'
                  : '1px solid rgba(245, 166, 35, 0.28)',
                backgroundColor: '#050608',
                padding: '22px 22px 18px 22px',
              }}
            >
              {isLiveAgent ? (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    width: '100%',
                    height: '100%',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      width: '100%',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        fontSize: 13,
                        fontWeight: 700,
                        letterSpacing: '0.1em',
                        color: '#9FA8BE',
                      }}
                    >
                      30M LIVE OOS EQUITY
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        fontSize: 13,
                        fontWeight: 700,
                        color: returnColor,
                      }}
                    >
                      {card.isFallbackBenchmark ? 'BENCHMARK' : `${card.asset} · 1M`}
                    </div>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      marginTop: 10,
                      marginBottom: 8,
                    }}
                  >
                    <svg
                      width={card.sparkline.width}
                      height={card.sparkline.height}
                      viewBox={`0 0 ${card.sparkline.width} ${card.sparkline.height}`}
                    >
                      {card.sparkline.zeroY !== null && (
                        <line
                          x1={12}
                          x2={card.sparkline.width - 12}
                          y1={card.sparkline.zeroY}
                          y2={card.sparkline.zeroY}
                          stroke="rgba(245, 242, 235, 0.2)"
                          strokeWidth="1.5"
                          strokeDasharray="6 6"
                        />
                      )}
                      <path
                        d={card.sparkline.areaPath}
                        fill={isPositive ? 'rgba(46, 229, 157, 0.14)' : 'rgba(255, 77, 109, 0.14)'}
                      />
                      <path
                        d={card.sparkline.linePath}
                        fill="none"
                        stroke={returnColor}
                        strokeWidth="3.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <circle
                        cx={card.sparkline.lastX}
                        cy={card.sparkline.lastY}
                        r="6"
                        fill={returnColor}
                        stroke="#050608"
                        strokeWidth="2.5"
                      />
                    </svg>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      paddingTop: 10,
                      borderTop: '1px solid rgba(255, 255, 255, 0.07)',
                    }}
                  >
                    <div style={{ display: 'flex', fontSize: 13, color: '#8F98AD' }}>
                      {`Protocol Pool · ${card.totalAgents} Public Bots`}
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        padding: '5px 12px',
                        borderRadius: 8,
                        backgroundColor: '#F5A623',
                        color: '#050608',
                        fontSize: 13,
                        fontWeight: 800,
                      }}
                    >
                      <span>BEAT THIS AGENT</span>
                      <svg width="13" height="13" viewBox="0 0 14 14" fill="none">
                        <path
                          d="M2.5 7H11.5M8 3.5L11.5 7L8 10.5"
                          stroke="#050608"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    width: '100%',
                    height: '100%',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      width: '100%',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        fontSize: 13,
                        fontWeight: 700,
                        letterSpacing: '0.1em',
                        color: '#FFD166',
                      }}
                    >
                      CRYPTOGRAPHIC PROOF RECORD
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        fontSize: 12,
                        fontWeight: 700,
                        color: '#2EE59D',
                      }}
                    >
                      FINALIZED
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 14 }}>
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        padding: '12px 14px',
                        borderRadius: 12,
                        border: '1px solid rgba(255, 255, 255, 0.08)',
                        backgroundColor: '#0B0D12',
                      }}
                    >
                      <div style={{ display: 'flex', fontSize: 12, color: '#8F98AD' }}>
                        PAYOUT MERKLE ROOT
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          fontSize: 19,
                          fontWeight: 700,
                          color: '#F5F2EB',
                        }}
                      >
                        {card.merkleRootShort}
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        padding: '12px 14px',
                        borderRadius: 12,
                        border: '1px solid rgba(255, 255, 255, 0.08)',
                        backgroundColor: '#0B0D12',
                      }}
                    >
                      <div style={{ display: 'flex', fontSize: 12, color: '#8F98AD' }}>
                        {isSettledAgent ? 'ROUND TOTAL PAID' : card.topAgentLabel}
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          fontSize: 19,
                          fontWeight: 700,
                          color: isSettledAgent ? '#FFD166' : '#2EE59D',
                        }}
                      >
                        {isSettledAgent
                          ? `${card.totalEpochPayoutHype} HYPE`
                          : card.topAgentId
                            ? `${truncateText(card.topAgentId, 16)} (${card.topAgentAsset ?? 'HYPE'})`
                            : 'Verified On-Chain'}
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        padding: '12px 14px',
                        borderRadius: 12,
                        border: '1px solid rgba(255, 255, 255, 0.08)',
                        backgroundColor: '#0B0D12',
                      }}
                    >
                      <div style={{ display: 'flex', fontSize: 12, color: '#8F98AD' }}>
                        30-MINUTE LIVE WINDOW
                      </div>
                      <div style={{ display: 'flex', fontSize: 16, fontWeight: 600, color: '#C5CCD9' }}>
                        {card.windowLabel}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Footer Bar */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingTop: 18,
              borderTop: '1px solid rgba(255, 255, 255, 0.08)',
              fontSize: 14,
              letterSpacing: '0.12em',
              color: '#8F98AD',
            }}
          >
            <div style={{ display: 'flex' }}>VERIFIED OUT-OF-SAMPLE · HYPERCORE 1M</div>
            <div style={{ display: 'flex', color: '#D8DCE6', fontWeight: 700 }}>
              RADEMA · ELYSIUM L2
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export async function GET(request: NextRequest) {
  try {
    const ip = extractClientIp(request);
    const limit = checkRateLimit('og:card', ip, 60, 60_000);
    if (!limit.allowed) {
      return new Response('Rate limit exceeded', {
        status: 429,
        headers: {
          'Retry-After': String(limit.retryAfterSec),
          'Cache-Control': 'no-store',
        },
      });
    }

    const agentId = request.nextUrl.searchParams.get('agent');
    const epochId = request.nextUrl.searchParams.get('epoch');
    const card = await resolveFlexCardData({ agentId, epochId });
    const nowMs = Date.now();
    const cacheKey = buildOgCacheKey(card);

    const cached = ogPngCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) {
      return new Response(cached.bytes, {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': CACHE_CONTROL_HEADER,
        },
      });
    }

    const imageRes = new ImageResponse(<FlexCardCanvas card={card} />, {
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
    });
    // Materialize full PNG buffer inside try/catch so mid-stream Satori errors never leak as cached 200s.
    const bytes = await imageRes.arrayBuffer();
    setBoundedOgCache(cacheKey, bytes, nowMs);

    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': CACHE_CONTROL_HEADER,
      },
    });
  } catch (err) {
    console.error('[RADEMA] GET /api/og/card failed:', err);
    return new Response('Failed to render flex card', {
      status: 500,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
}
