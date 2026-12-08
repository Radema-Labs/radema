import {
  MARKET_SPECS,
  getHyperliquidCoin,
  type AlignedAssetSeries,
  type AlignedMarketBundle,
  type AssetSymbol,
  type Candle5m,
  type FundingPoint,
} from '../types.js';

export const BAR_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const WARMUP_BARS = 300;
export const WARMUP_HOURS = 320;
export const EPOCH_BARS = 30;
export const PREVIEW_BARS = 360;
export const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info';

const FETCH_TIMEOUT_MS = 8_000;
const FUNDING_PRE_GRID_HOURS = 300;
const FUNDING_END_BUFFER_MS = 5_000;
const HYPERLIQUID_FUNDING_PAGE_LIMIT = 500;
const MAX_FUNDING_PAGES = 5;
const ASSET_FETCH_CONCURRENCY = 3;
const DEFAULT_RETRY_DELAYS_MS = [350, 900] as const;
const MAX_RETRY_AFTER_MS = 3_000;
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

export interface AlignCandlesAndFundingParams {
  asset: AssetSymbol;
  rawCandles: Candle5m[];
  rawFunding: FundingPoint[];
  evalStartMs: number;
  evalEndMs: number;
  cutoffMs: number;
}

export interface FetchAlignedMarketBundleParams {
  assets: readonly AssetSymbol[];
  evalStartMs: number;
  evalEndMs: number;
  cutoffMs?: number;
  fetcher?: typeof fetch;
  apiUrl?: string;
  retryDelaysMs?: readonly number[];
}

interface RawHyperliquidCandle {
  t: number;
  T: number;
  s?: string;
  i?: string;
  o: string | number;
  h: string | number;
  l: string | number;
  c: string | number;
  v: string | number;
  n?: number;
}

interface RawHyperliquidFunding {
  coin?: string;
  fundingRate: string | number;
  premium?: string | number;
  time: number;
}

function sanitizeCandle(raw: Candle5m): Candle5m | null {
  if (
    !Number.isFinite(raw.t) ||
    !Number.isFinite(raw.T) ||
    !Number.isFinite(raw.c) ||
    raw.c <= 0
  ) {
    return null;
  }
  const c = raw.c;
  const o = Number.isFinite(raw.o) && raw.o > 0 ? raw.o : c;
  const hRaw = Number.isFinite(raw.h) && raw.h > 0 ? raw.h : Math.max(o, c);
  const lRaw = Number.isFinite(raw.l) && raw.l > 0 ? raw.l : Math.min(o, c);
  const h = Math.max(hRaw, o, c);
  const l = Math.min(lRaw, o, c);
  const v = Number.isFinite(raw.v) && raw.v >= 0 ? raw.v : 0;
  return { t: raw.t, T: raw.T, o, h, l, c, v };
}

export function alignCandlesAndFunding(
  params: AlignCandlesAndFundingParams,
): AlignedAssetSeries & { matchedEvalBars: number; hasFinalEvalBar: boolean } {
  const { asset, rawCandles, rawFunding, evalStartMs, evalEndMs, cutoffMs } = params;

  const alignedEvalStartMs = Math.floor(evalStartMs / BAR_MS) * BAR_MS;
  const alignedEvalEndMs = Math.floor(evalEndMs / BAR_MS) * BAR_MS;
  const evalBars = Math.max(0, Math.floor((alignedEvalEndMs - alignedEvalStartMs) / BAR_MS));
  const gridStartMs = alignedEvalStartMs - WARMUP_BARS * BAR_MS;
  const totalBars = WARMUP_BARS + evalBars;

  // Strictly exclude any unclosed/forming bar with T >= cutoffMs.
  const closedCandles: Candle5m[] = [];
  for (let i = 0; i < rawCandles.length; i += 1) {
    const raw = rawCandles[i];
    if (!raw || raw.T >= cutoffMs) {
      continue;
    }
    const clean = sanitizeCandle(raw);
    if (clean !== null) {
      closedCandles.push(clean);
    }
  }

  if (closedCandles.length === 0) {
    throw new Error(`No valid closed candles available for ${asset}`);
  }

  // Stable sort ascending by open timestamp; deduplicate keeping last record for any bar t.
  closedCandles.sort((a, b) => a.t - b.t);
  const candleByTs = new Map<number, Candle5m>();
  let preGridLatest: Candle5m | null = null;
  let onOrAfterGridEarliest: Candle5m | null = null;

  for (let i = 0; i < closedCandles.length; i += 1) {
    const bar = closedCandles[i]!;
    candleByTs.set(bar.t, bar);
    if (bar.t < gridStartMs) {
      preGridLatest = bar;
    } else if (onOrAfterGridEarliest === null) {
      onOrAfterGridEarliest = bar;
    }
  }

  const initialClose =
    preGridLatest !== null
      ? preGridLatest.c
      : onOrAfterGridEarliest !== null
        ? onOrAfterGridEarliest.c
        : closedCandles[0]!.c;

  const candles: Candle5m[] = new Array(totalBars);
  let prevClose = initialClose;
  let matchedEvalBars = 0;
  let hasFinalEvalBar = false;
  const evalEndIdx = WARMUP_BARS + evalBars;
  const finalEvalIdx = evalBars > 0 ? evalEndIdx - 1 : -1;

  for (let i = 0; i < totalBars; i += 1) {
    const t = gridStartMs + i * BAR_MS;
    const T = t + BAR_MS - 1;
    const matched = candleByTs.get(t);
    if (matched !== undefined) {
      candles[i] = {
        t,
        T,
        o: matched.o,
        h: matched.h,
        l: matched.l,
        c: matched.c,
        v: matched.v,
      };
      prevClose = matched.c;
      if (i >= WARMUP_BARS && i < evalEndIdx) {
        matchedEvalBars += 1;
        if (i === finalEvalIdx) {
          hasFinalEvalBar = true;
        }
      }
    } else {
      candles[i] = {
        t,
        T,
        o: prevClose,
        h: prevClose,
        l: prevClose,
        c: prevClose,
        v: 0,
      };
    }
  }

  // Bucket hourly funding records to UTC hour floor (absorbs Hyperliquid +3..+93ms jitter).
  const fundingGridStartMs =
    Math.floor(gridStartMs / HOUR_MS) * HOUR_MS - FUNDING_PRE_GRID_HOURS * HOUR_MS;
  const fundingGridEndMs = Math.floor(alignedEvalEndMs / HOUR_MS) * HOUR_MS;
  const fundingLen = Math.max(
    1,
    Math.floor((fundingGridEndMs - fundingGridStartMs) / HOUR_MS) + 1,
  );

  const maxAllowedFundingBucket = Math.floor(cutoffMs / HOUR_MS) * HOUR_MS;
  const fundingByBucket = new Map<number, FundingPoint>();
  for (let i = 0; i < rawFunding.length; i += 1) {
    const rec = rawFunding[i];
    if (!rec || !Number.isFinite(rec.time) || !Number.isFinite(rec.fundingRate)) {
      continue;
    }
    const bucket = Math.floor(rec.time / HOUR_MS) * HOUR_MS;
    if (bucket > maxAllowedFundingBucket) {
      continue;
    }
    const entry: FundingPoint =
      rec.premium !== undefined && Number.isFinite(rec.premium)
        ? { time: bucket, fundingRate: rec.fundingRate, premium: rec.premium }
        : { time: bucket, fundingRate: rec.fundingRate };
    fundingByBucket.set(bucket, entry);
  }

  const fundingRates = new Float64Array(fundingLen);
  const fundingPremiums = new Float64Array(fundingLen);
  const hourlyFunding: FundingPoint[] = [];

  for (let h = 0; h < fundingLen; h += 1) {
    const hourTs = fundingGridStartMs + h * HOUR_MS;
    const point = fundingByBucket.get(hourTs);
    if (point !== undefined) {
      fundingRates[h] = point.fundingRate;
      fundingPremiums[h] =
        point.premium !== undefined && Number.isFinite(point.premium) ? point.premium : 0;
      hourlyFunding.push(point);
    }
  }

  // Strict causality: at bar i close (bar[i].T), latest settled funding hour is floor(bar[i].t / HOUR_MS) * HOUR_MS.
  const fundingByBar: number[] = new Array(totalBars);
  for (let i = 0; i < totalBars; i += 1) {
    const latestHour = Math.floor(candles[i]!.t / HOUR_MS) * HOUR_MS;
    const hIdx = Math.floor((latestHour - fundingGridStartMs) / HOUR_MS);
    fundingByBar[i] = hIdx >= 0 && hIdx < fundingLen ? fundingRates[hIdx]! : 0;
  }

  return {
    asset,
    candles,
    fundingByBar,
    hourlyFunding,
    fundingRates,
    fundingPremiums,
    fundingGridStartMs,
    evalStartIndex: WARMUP_BARS,
    evalBars,
    matchedEvalBars,
    hasFinalEvalBar,
  };
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.min(MAX_RETRY_AFTER_MS, Math.round(seconds * 1000));
}

function isRetryableFetchError(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  if (typeof err === 'object' && err !== null && 'name' in err) {
    const name = (err as { name?: unknown }).name;
    return name === 'TypeError' || name === 'AbortError' || name === 'TimeoutError';
  }
  return false;
}

async function postHyperliquidInfo<T>(
  apiUrl: string,
  payload: Record<string, unknown>,
  fetcher: typeof fetch,
  label: string,
  retryDelaysMs: readonly number[] = DEFAULT_RETRY_DELAYS_MS,
): Promise<T> {
  const maxAttempts = retryDelaysMs.length + 1;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let response: Response;
    try {
      response = await fetcher(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (err: unknown) {
      if (attempt < retryDelaysMs.length && isRetryableFetchError(err)) {
        await sleepMs(retryDelaysMs[attempt]!);
        continue;
      }
      throw err;
    }

    if (response.ok) {
      return (await response.json()) as T;
    }

    if (attempt < retryDelaysMs.length && RETRYABLE_HTTP_STATUSES.has(response.status)) {
      const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after') ?? null);
      await sleepMs(retryAfterMs ?? retryDelaysMs[attempt]!);
      continue;
    }

    throw new Error(`Hyperliquid ${label} request failed with HTTP ${response.status}`);
  }

  throw new Error(`Hyperliquid ${label} request failed after ${maxAttempts} attempts`);
}

async function fetchAssetCandles(
  asset: AssetSymbol,
  startTime: number,
  endTime: number,
  apiUrl: string,
  fetcher: typeof fetch,
  retryDelaysMs: readonly number[],
): Promise<Candle5m[]> {
  const hlCoin = getHyperliquidCoin(asset);
  const raw = await postHyperliquidInfo<RawHyperliquidCandle[]>(
    apiUrl,
    {
      type: 'candleSnapshot',
      req: {
        coin: hlCoin,
        interval: '1m',
        startTime,
        endTime,
      },
    },
    fetcher,
    `candleSnapshot(${hlCoin})`,
    retryDelaysMs,
  );

  if (!Array.isArray(raw)) {
    throw new Error(`Hyperliquid candleSnapshot(${hlCoin}) returned non-array payload`);
  }

  const out: Candle5m[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item) {
      continue;
    }
    out.push({
      t: Number(item.t),
      T: Number(item.T),
      o: Number(item.o),
      h: Number(item.h),
      l: Number(item.l),
      c: Number(item.c),
      v: Number(item.v),
    });
  }
  return out;
}

async function fetchAssetFunding(
  asset: AssetSymbol,
  startTime: number,
  endTime: number,
  apiUrl: string,
  fetcher: typeof fetch,
  retryDelaysMs: readonly number[],
): Promise<FundingPoint[]> {
  const hlCoin = getHyperliquidCoin(asset);
  const collected: FundingPoint[] = [];
  // Add 5s buffer so Hyperliquid's +3..+93ms boundary-hour jitter is never dropped by endTime.
  const requestEndTime = endTime + FUNDING_END_BUFFER_MS;
  let cursorStart = startTime;

  for (let page = 0; page < MAX_FUNDING_PAGES; page += 1) {
    const raw = await postHyperliquidInfo<RawHyperliquidFunding[]>(
      apiUrl,
      {
        type: 'fundingHistory',
        coin: hlCoin,
        startTime: cursorStart,
        endTime: requestEndTime,
      },
      fetcher,
      `fundingHistory(${hlCoin})`,
      retryDelaysMs,
    );

    if (!Array.isArray(raw)) {
      throw new Error(`Hyperliquid fundingHistory(${hlCoin}) returned non-array payload`);
    }

    let maxTime = cursorStart;
    for (let i = 0; i < raw.length; i += 1) {
      const item = raw[i];
      if (!item) {
        continue;
      }
      const time = Number(item.time);
      const fundingRate = Number(item.fundingRate);
      const premium = item.premium !== undefined ? Number(item.premium) : undefined;
      if (Number.isFinite(time) && time > maxTime) {
        maxTime = time;
      }
      collected.push(
        premium !== undefined && Number.isFinite(premium)
          ? { time, fundingRate, premium }
          : { time, fundingRate },
      );
    }

    if (raw.length < HYPERLIQUID_FUNDING_PAGE_LIMIT || maxTime >= endTime) {
      break;
    }
    cursorStart = maxTime + 1;
  }

  return collected;
}

export async function fetchAlignedMarketBundle(
  params: FetchAlignedMarketBundleParams,
): Promise<AlignedMarketBundle> {
  const {
    assets,
    evalStartMs,
    evalEndMs,
    cutoffMs = Math.floor(Date.now() / BAR_MS) * BAR_MS,
    fetcher = globalThis.fetch,
    apiUrl = HYPERLIQUID_INFO_URL,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  } = params;

  const alignedEvalStartMs = Math.floor(evalStartMs / BAR_MS) * BAR_MS;
  const alignedEvalEndMs = Math.floor(evalEndMs / BAR_MS) * BAR_MS;
  const candleStartMs = alignedEvalStartMs - WARMUP_BARS * BAR_MS;
  const fundingStartMs = alignedEvalStartMs - WARMUP_HOURS * HOUR_MS;

  const alignedEntries: Array<readonly [AssetSymbol, AlignedAssetSeries] | null> = new Array(
    assets.length,
  ).fill(null);
  const degradedByIndex: Array<AssetSymbol | null> = new Array(assets.length).fill(null);

  const workerCount = Math.min(ASSET_FETCH_CONCURRENCY, assets.length);
  let nextIdx = 0;
  let aborted = false;

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!aborted && nextIdx < assets.length) {
        const idx = nextIdx;
        nextIdx += 1;
        const asset = assets[idx]!;
        const isHip3 = MARKET_SPECS[asset].dex !== null;
        const loadAsset = async (): Promise<readonly [AssetSymbol, AlignedAssetSeries]> => {
          const [rawCandles, rawFunding] = await Promise.all([
            fetchAssetCandles(asset, candleStartMs, alignedEvalEndMs, apiUrl, fetcher, retryDelaysMs),
            isHip3
              ? fetchAssetFunding(
                  asset,
                  fundingStartMs,
                  alignedEvalEndMs,
                  apiUrl,
                  fetcher,
                  retryDelaysMs,
                ).catch((err: unknown) => {
                  console.warn(
                    `[RADEMA] HIP-3 fundingHistory(${getHyperliquidCoin(asset)}) failed; continuing with zero funding:`,
                    err,
                  );
                  return [] as FundingPoint[];
                })
              : fetchAssetFunding(
                  asset,
                  fundingStartMs,
                  alignedEvalEndMs,
                  apiUrl,
                  fetcher,
                  retryDelaysMs,
                ),
          ]);
          const aligned = alignCandlesAndFunding({
            asset,
            rawCandles,
            rawFunding,
            evalStartMs: alignedEvalStartMs,
            evalEndMs: alignedEvalEndMs,
            cutoffMs,
          });
          return [asset, aligned] as const;
        };

        if (!isHip3) {
          try {
            alignedEntries[idx] = await loadAsset();
          } catch (err) {
            aborted = true;
            throw err;
          }
          continue;
        }

        // Isolate transient HIP-3 market failures so a single Wall Street perp never stalls the crypto arena.
        try {
          alignedEntries[idx] = await loadAsset();
        } catch (err) {
          console.warn(
            `[RADEMA] HIP-3 market ${asset} (${getHyperliquidCoin(asset)}) transiently unavailable:`,
            err,
          );
          degradedByIndex[idx] = asset;
        }
      }
    }),
  );

  const degradedAssets = degradedByIndex.filter((asset): asset is AssetSymbol => asset !== null);

  const series = {} as Record<AssetSymbol, AlignedAssetSeries>;
  for (const entry of alignedEntries) {
    if (entry !== null) {
      series[entry[0]] = entry[1];
    }
  }

  return {
    fetchedAtMs: Date.now(),
    cutoffMs,
    evalStartMs: alignedEvalStartMs,
    evalEndMs: alignedEvalEndMs,
    series,
    ...(degradedAssets.length > 0 ? { degradedAssets } : {}),
  };
}
