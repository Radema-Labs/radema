'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ASSETS,
  getHyperliquidCoin,
  getUniqueHip3Dexes,
  MARKET_SPECS,
  type AssetSymbol,
} from '@radema/engine';
import type { MarketSnapshotSummary } from '@/lib/repo/types';

export const HYPERCORE_WS_URL = 'wss://api.hyperliquid.xyz/ws';
export const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000, 10000] as const;
const FLASH_DURATION_MS = 450;
const HEARTBEAT_INTERVAL_MS = 45_000;
const STALE_WATCHDOG_MS = 90_000;
const STALE_CHECK_INTERVAL_MS = 15_000;

export type StreamConnectionStatus = 'CONNECTING' | 'LIVE' | 'RECONNECTING';
export type PriceFlashDirection = 'up' | 'down' | null;

export interface AssetMidState {
  asset: AssetSymbol;
  price: number | null;
  openPrice: number | null;
  deltaPct: number | null;
  flash: PriceFlashDirection;
  updatedAtMs: number | null;
}

export interface BookLevel {
  px: number;
  sz: number;
  n: number;
}

export interface OrderbookMicrostructure {
  asset: AssetSymbol;
  bestBid: number;
  bestAsk: number;
  midPrice: number;
  spreadBps: number;
  bidNotionalTop5: number;
  askNotionalTop5: number;
  imbalancePct: number; // -100 (heavy ask) to +100 (heavy bid)
  topBids: BookLevel[];
  topAsks: BookLevel[];
  timestampMs: number;
}

export interface HyperCoreStreamState {
  status: StreamConnectionStatus;
  retryExhausted: boolean;
  retryCount: number;
  mids: Record<AssetSymbol, AssetMidState>;
  orderbook: OrderbookMicrostructure | null;
  retry: () => void;
}

interface RawBookLevel {
  px?: string;
  sz?: string;
  n?: number;
}

interface WsAllMidsPayload {
  channel: 'allMids';
  data?: {
    mids?: Record<string, string>;
  };
}

interface WsL2BookPayload {
  channel: 'l2Book';
  data?: {
    coin?: string;
    time?: number;
    levels?: [RawBookLevel[], RawBookLevel[]];
  };
}

type WsIncomingMessage = WsAllMidsPayload | WsL2BookPayload | { channel?: string; data?: unknown };

export function createInitialMids(): Record<AssetSymbol, AssetMidState> {
  const mids = {} as Record<AssetSymbol, AssetMidState>;
  for (const asset of ASSETS) {
    mids[asset] = {
      asset,
      price: null,
      openPrice: null,
      deltaPct: null,
      flash: null,
      updatedAtMs: null,
    };
  }
  return mids;
}

export function buildAllMidsSubscriptions(): Array<Record<string, unknown>> {
  return [
    { method: 'subscribe', subscription: { type: 'allMids' } },
    ...getUniqueHip3Dexes().map((dex) => ({
      method: 'subscribe',
      subscription: { type: 'allMids', dex },
    })),
  ];
}

function parseRawLevels(raw: readonly RawBookLevel[] | undefined): BookLevel[] {
  if (!raw || !Array.isArray(raw)) return [];
  const parsed: BookLevel[] = [];
  for (let i = 0; i < Math.min(raw.length, 5); i += 1) {
    const item = raw[i];
    if (!item) continue;
    const px = Number(item.px);
    const sz = Number(item.sz);
    const n = typeof item.n === 'number' && Number.isFinite(item.n) ? item.n : 0;
    if (Number.isFinite(px) && px > 0 && Number.isFinite(sz) && sz >= 0) {
      parsed.push({ px, sz, n });
    }
  }
  return parsed;
}

export function computeOrderbookMicrostructure(
  asset: AssetSymbol,
  rawBids: readonly RawBookLevel[] | undefined,
  rawAsks: readonly RawBookLevel[] | undefined,
  timestampMs: number,
): OrderbookMicrostructure | null {
  const topBids = parseRawLevels(rawBids);
  const topAsks = parseRawLevels(rawAsks);
  const bestBid = topBids[0]?.px ?? 0;
  const bestAsk = topAsks[0]?.px ?? 0;
  if (bestBid <= 0 || bestAsk <= 0) {
    return null;
  }

  const midPrice = (bestBid + bestAsk) / 2;
  const spreadBps = midPrice > 0 ? Math.max(0, ((bestAsk - bestBid) / midPrice) * 10_000) : 0;

  let bidNotionalTop5 = 0;
  for (const level of topBids) {
    bidNotionalTop5 += level.px * level.sz;
  }
  let askNotionalTop5 = 0;
  for (const level of topAsks) {
    askNotionalTop5 += level.px * level.sz;
  }

  const totalNotional = bidNotionalTop5 + askNotionalTop5;
  const rawImbalance = totalNotional > 0 ? ((bidNotionalTop5 - askNotionalTop5) / totalNotional) * 100 : 0;
  const imbalancePct = Math.max(-100, Math.min(100, rawImbalance));

  return {
    asset,
    bestBid,
    bestAsk,
    midPrice,
    spreadBps,
    bidNotionalTop5,
    askNotionalTop5,
    imbalancePct,
    topBids,
    topAsks,
    timestampMs,
  };
}

export function applyMidSnapshot(
  prev: Record<AssetSymbol, AssetMidState>,
  rawMids: Record<string, string>,
  nowMs: number,
): { next: Record<AssetSymbol, AssetMidState>; flashedAssets: AssetSymbol[] } {
  let changed = false;
  const flashedSet = new Set<AssetSymbol>();
  const next: Record<AssetSymbol, AssetMidState> = { ...prev };

  for (const asset of ASSETS) {
    const hlCoin = MARKET_SPECS[asset].hlCoin;
    const raw = Object.prototype.hasOwnProperty.call(rawMids, hlCoin) ? rawMids[hlCoin] : undefined;
    if (raw === undefined) continue;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) continue;

    const current = prev[asset];
    const openPrice = current.openPrice ?? parsed;
    const deltaPct = openPrice > 0 ? ((parsed - openPrice) / openPrice) * 100 : 0;

    let flash: PriceFlashDirection = current.flash;
    if (current.price !== null && parsed !== current.price) {
      flash = parsed > current.price ? 'up' : 'down';
      flashedSet.add(asset);
    }

    if (
      current.price !== parsed ||
      current.openPrice !== openPrice ||
      current.flash !== flash
    ) {
      next[asset] = {
        asset,
        price: parsed,
        openPrice,
        deltaPct,
        flash,
        updatedAtMs: nowMs,
      };
      changed = true;
    }
  }

  return { next: changed ? next : prev, flashedAssets: Array.from(flashedSet) };
}

/**
 * Computes live 30m percentage delta anchored to the 30m window start price so WebSocket ticks
 * never snap back to a 0.00% tab-session delta.
 */
export function computeLive30mDeltaPct(
  liveMid: AssetMidState | undefined,
  snapshot: MarketSnapshotSummary | null | undefined,
): number | null {
  const livePx =
    liveMid && typeof liveMid.price === 'number' && Number.isFinite(liveMid.price) && liveMid.price > 0
      ? liveMid.price
      : null;
  const snapPct =
    snapshot && typeof snapshot.change30mPct === 'number' && Number.isFinite(snapshot.change30mPct)
      ? snapshot.change30mPct
      : snapshot && typeof snapshot.change4hPct === 'number' && Number.isFinite(snapshot.change4hPct)
        ? snapshot.change4hPct
        : null;

  let windowStartPx: number | null = null;
  if (
    snapshot &&
    typeof snapshot.windowStartPrice === 'number' &&
    Number.isFinite(snapshot.windowStartPrice) &&
    snapshot.windowStartPrice > 0
  ) {
    windowStartPx = snapshot.windowStartPrice;
  } else if (
    snapshot &&
    Number.isFinite(snapshot.lastPrice) &&
    snapshot.lastPrice > 0 &&
    snapPct !== null
  ) {
    const denom = 1 + snapPct / 100;
    if (denom > 0.01) {
      windowStartPx = snapshot.lastPrice / denom;
    }
  }

  if (livePx !== null && windowStartPx !== null) {
    const pct = ((livePx - windowStartPx) / windowStartPx) * 100;
    return Number.isFinite(pct) ? pct : snapPct;
  }
  if (snapPct !== null) {
    return snapPct;
  }
  return liveMid?.deltaPct ?? null;
}

function sendJson(ws: WebSocket | null, payload: Record<string, unknown>): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Ignore transient send errors during disconnect transitions.
  }
}

export function useHyperCoreStream(activeAsset: AssetSymbol): HyperCoreStreamState {
  const [status, setStatus] = useState<StreamConnectionStatus>('CONNECTING');
  const [retryExhausted, setRetryExhausted] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [mids, setMids] = useState<Record<AssetSymbol, AssetMidState>>(createInitialMids);
  const [orderbook, setOrderbook] = useState<OrderbookMicrostructure | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const midsRef = useRef<Record<AssetSymbol, AssetMidState>>(createInitialMids());
  const activeAssetRef = useRef<AssetSymbol>(activeAsset);
  const subscribedBookAssetRef = useRef<AssetSymbol | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const watchdogTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastMessageAtRef = useRef<number>(Date.now());
  const flashTimersRef = useRef<Partial<Record<AssetSymbol, ReturnType<typeof setTimeout>>>>({});
  const retryAttemptRef = useRef(0);
  const unmountedRef = useRef(false);
  const connectRef = useRef<() => void>(() => {});

  const clearHeartbeat = useCallback(() => {
    if (heartbeatTimerRef.current !== null) {
      clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    if (watchdogTimerRef.current !== null) {
      clearInterval(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }
  }, []);

  const clearAllTimers = useCallback(() => {
    clearHeartbeat();
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    for (const asset of ASSETS) {
      const timer = flashTimersRef.current[asset];
      if (timer !== undefined) {
        clearTimeout(timer);
        delete flashTimersRef.current[asset];
      }
    }
  }, [clearHeartbeat]);

  const scheduleReconnect = useCallback(() => {
    if (unmountedRef.current) return;
    setStatus('RECONNECTING');

    const attempt = retryAttemptRef.current;
    if (attempt >= RECONNECT_DELAYS_MS.length) {
      setRetryExhausted(true);
      return;
    }

    const delay = RECONNECT_DELAYS_MS[attempt] ?? 10_000;
    retryAttemptRef.current = attempt + 1;
    setRetryCount(attempt + 1);
    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      connectRef.current();
    }, delay);
  }, []);

  const scheduleFlashClear = useCallback((asset: AssetSymbol) => {
    const existing = flashTimersRef.current[asset];
    if (existing !== undefined) {
      clearTimeout(existing);
    }
    flashTimersRef.current[asset] = setTimeout(() => {
      delete flashTimersRef.current[asset];
      if (unmountedRef.current) return;
      const current = midsRef.current;
      const entry = current[asset];
      if (entry.flash === null) return;
      const next: Record<AssetSymbol, AssetMidState> = {
        ...current,
        [asset]: { ...entry, flash: null },
      };
      midsRef.current = next;
      setMids(next);
    }, FLASH_DURATION_MS);
  }, []);

  const connect = useCallback(() => {
    if (unmountedRef.current || typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      return;
    }

    clearHeartbeat();
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }

    const previousSocket = wsRef.current;
    if (previousSocket) {
      previousSocket.onopen = null;
      previousSocket.onmessage = null;
      previousSocket.onerror = null;
      previousSocket.onclose = null;
      try {
        previousSocket.close();
      } catch {
        // Ignore close errors on stale socket.
      }
      wsRef.current = null;
      subscribedBookAssetRef.current = null;
    }

    setStatus(retryAttemptRef.current === 0 ? 'CONNECTING' : 'RECONNECTING');

    let ws: WebSocket;
    try {
      ws = new WebSocket(HYPERCORE_WS_URL);
    } catch {
      scheduleReconnect();
      return;
    }
    wsRef.current = ws;

    ws.onopen = () => {
      if (unmountedRef.current || wsRef.current !== ws) {
        ws.close();
        return;
      }
      retryAttemptRef.current = 0;
      setRetryCount(0);
      setRetryExhausted(false);
      setStatus('LIVE');

      for (const sub of buildAllMidsSubscriptions()) {
        sendJson(ws, sub);
      }

      const active = activeAssetRef.current;
      sendJson(ws, {
        method: 'subscribe',
        subscription: { type: 'l2Book', coin: getHyperliquidCoin(active) },
      });
      subscribedBookAssetRef.current = active;

      // Hyperliquid closes idle sockets after ~60s without client ping
      clearHeartbeat();
      lastMessageAtRef.current = Date.now();
      heartbeatTimerRef.current = setInterval(() => {
        if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
          sendJson(ws, { method: 'ping' });
        }
      }, HEARTBEAT_INTERVAL_MS);

      // 90s stale-message watchdog so laptops waking from sleep auto-reconnect.
      watchdogTimerRef.current = setInterval(() => {
        if (unmountedRef.current || wsRef.current !== ws) return;
        if (Date.now() - lastMessageAtRef.current >= STALE_WATCHDOG_MS) {
          retryAttemptRef.current = 0;
          setRetryCount(0);
          setRetryExhausted(false);
          connectRef.current();
        }
      }, STALE_CHECK_INTERVAL_MS);
    };

    ws.onmessage = (event: MessageEvent) => {
      if (unmountedRef.current || typeof event.data !== 'string') return;
      lastMessageAtRef.current = Date.now();
      let parsed: WsIncomingMessage;
      try {
        parsed = JSON.parse(event.data) as WsIncomingMessage;
      } catch {
        return;
      }

      if (parsed.channel === 'allMids') {
        const rawMids = (parsed as WsAllMidsPayload).data?.mids;
        if (!rawMids || typeof rawMids !== 'object') return;
        const nowMs = Date.now();
        const { next, flashedAssets } = applyMidSnapshot(midsRef.current, rawMids, nowMs);
        if (next !== midsRef.current) {
          midsRef.current = next;
          setMids(next);
        }
        for (const asset of flashedAssets) {
          scheduleFlashClear(asset);
        }
        return;
      }

      if (parsed.channel === 'l2Book') {
        const payload = (parsed as WsL2BookPayload).data;
        const expectedCoin = MARKET_SPECS[activeAssetRef.current].hlCoin;
        if (!payload || payload.coin !== expectedCoin || !payload.levels) return;
        const [rawBids, rawAsks] = payload.levels;
        const micro = computeOrderbookMicrostructure(
          activeAssetRef.current,
          rawBids,
          rawAsks,
          typeof payload.time === 'number' ? payload.time : Date.now(),
        );
        if (micro) {
          setOrderbook(micro);
        }
      }
    };

    ws.onerror = () => {
      // onclose handles backoff state transition cleanly.
    };

    ws.onclose = () => {
      if (unmountedRef.current || wsRef.current !== ws) return;
      clearHeartbeat();
      wsRef.current = null;
      subscribedBookAssetRef.current = null;
      scheduleReconnect();
    };
  }, [clearHeartbeat, scheduleFlashClear, scheduleReconnect]);

  useEffect(() => {
    connectRef.current = connect;
  }, [connect]);

  // Initial mount, online-event wake recovery, & clean teardown
  useEffect(() => {
    unmountedRef.current = false;
    connect();

    const handleOnline = () => {
      if (unmountedRef.current) return;
      const ws = wsRef.current;
      const stale = Date.now() - lastMessageAtRef.current >= STALE_WATCHDOG_MS;
      if (!ws || ws.readyState !== WebSocket.OPEN || stale) {
        retryAttemptRef.current = 0;
        setRetryCount(0);
        setRetryExhausted(false);
        connectRef.current();
      }
    };

    window.addEventListener('online', handleOnline);

    return () => {
      unmountedRef.current = true;
      window.removeEventListener('online', handleOnline);
      clearAllTimers();
      const ws = wsRef.current;
      wsRef.current = null;
      subscribedBookAssetRef.current = null;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          ws.close();
        } catch {
          // Ignore close errors during unmount.
        }
      }
    };
  }, [clearAllTimers, connect]);

  // Cleanly swap l2Book subscription when activeAsset changes
  useEffect(() => {
    const prevCoin = activeAssetRef.current;
    activeAssetRef.current = activeAsset;

    if (prevCoin !== activeAsset) {
      setOrderbook((current) => (current?.asset === activeAsset ? current : null));
    }

    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return;
    }

    const subscribed = subscribedBookAssetRef.current;
    if (subscribed && subscribed !== activeAsset) {
      sendJson(ws, {
        method: 'unsubscribe',
        subscription: { type: 'l2Book', coin: getHyperliquidCoin(subscribed) },
      });
    }
    if (subscribed !== activeAsset) {
      sendJson(ws, {
        method: 'subscribe',
        subscription: { type: 'l2Book', coin: getHyperliquidCoin(activeAsset) },
      });
      subscribedBookAssetRef.current = activeAsset;
    }
  }, [activeAsset]);

  const retry = useCallback(() => {
    retryAttemptRef.current = 0;
    setRetryCount(0);
    setRetryExhausted(false);
    connect();
  }, [connect]);

  return {
    status,
    retryExhausted,
    retryCount,
    mids,
    orderbook,
    retry,
  };
}
