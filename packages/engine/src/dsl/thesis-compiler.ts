import {
  ASSETS,
  MARKET_SPECS,
  type AssetSymbol,
  type StrategyOrigin,
} from '../types.js';
import {
  DSL_MAX_BYTES,
  DSL_MAX_DEPTH,
  DSL_MAX_NODES,
  DSL_NTZ_MAX_DELTA,
  DSL_NTZ_MIN_DELTA,
  parseRademaDSL,
} from './parser.js';
import { canonicalPrint } from './printer.js';

export const THESIS_MAX_CHARS = 400;

const LLM_TIMEOUT_MS = 8_000;
const STOP_LOSS_MIN_BPS = 50;
const STOP_LOSS_MAX_BPS = 1000;
const ASSET_SET: ReadonlySet<string> = new Set(ASSETS);
const TEXT_ENCODER = new TextEncoder();

export interface ThesisCompileInput {
  thesis: string;
  defaultAsset?: AssetSymbol;
  mode?: 'auto' | 'deterministic' | 'llm';
  geminiApiKey?: string;
  groqApiKey?: string;
  fetcher?: typeof fetch;
}

export interface ThesisClause {
  label: string;
  dslFragment: string;
  explanation: string;
}

export interface ThesisCompileResult {
  asset: AssetSymbol;
  name: string;
  dsl: string;
  stopLossBps: number;
  cooldownBars: number;
  clauses: ThesisClause[];
  tier: 'deterministic' | 'llm';
  rationale: string;
}

export interface ThesisStarterPreset {
  id: string;
  label: string;
  thesis: string;
  asset: AssetSymbol;
}

export const THESIS_STARTER_PRESETS: readonly ThesisStarterPreset[] = Object.freeze([
  {
    id: 'funding-fee-shield',
    label: 'Funding & Basis Fade + Fee Shield',
    thesis: 'Fade crowded HYPE funding and perp basis extremes with a 12% fee shield and 2% stop',
    asset: 'HYPE',
  },
  {
    id: 'btc-lead-efficiency',
    label: 'BTC Lead-Lag in Clean Trends',
    thesis: 'Ride BTC lead into HYPE only during clean high-efficiency trends with low churn',
    asset: 'HYPE',
  },
  {
    id: 'vwap-wick-reversion',
    label: 'VWAP + Liquidation Wick Sweep',
    thesis: 'Mean revert stretched SOL VWAP deviations confirmed by liquidation wick sweeps',
    asset: 'SOL',
  },
  {
    id: 'eth-vol-breakout',
    label: 'ETH Volume Breakout + Vol Throttle',
    thesis: 'Trade ETH volume breakout momentum, throttle during volatility shocks, 1.5% stop',
    asset: 'ETH',
  },
  {
    id: 'nvda-sp500-beta-residual',
    label: 'NVDA vs S&P 500 Beta Residual',
    thesis: 'Trade NVDA beta residual relative to S&P 500 with 14% fee shield and 2% stop',
    asset: 'NVDA',
  },
  {
    id: 'brent-oil-shock-momentum',
    label: 'Brent Oil Shock Momentum',
    thesis: 'Trade Brent Oil volume breakout momentum with volatility shock throttle and 14% fee shield',
    asset: 'OIL',
  },
]);

interface AssetMention {
  asset: AssetSymbol;
  index: number;
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function clampInt(value: unknown, fallback: number, lo: number, hi: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  return rounded < lo ? lo : rounded > hi ? hi : rounded;
}

function detectAssetMentions(thesis: string): AssetMention[] {
  const patterns: Array<{ asset: AssetSymbol; regex: RegExp }> = [
    { asset: 'HYPE', regex: /\bhype\b/gi },
    { asset: 'BTC', regex: /\b(?:btc|bitcoin)\b/gi },
    { asset: 'ETH', regex: /\b(?:eth|ethereum)\b/gi },
    { asset: 'SOL', regex: /\b(?:sol|solana)\b/gi },
    { asset: 'NVDA', regex: /\b(?:nvda|nvidia)\b/gi },
    { asset: 'TSLA', regex: /\b(?:tsla|tesla)\b/gi },
    { asset: 'SP500', regex: /\b(?:sp500|s&p\s*500|s&p|spy|spx)\b/gi },
    { asset: 'OIL', regex: /\b(?:brent\s*oil|brentoil|brent|crude\s*oil|crude|oil)\b/gi },
  ];

  const mentions: AssetMention[] = [];
  for (const { asset, regex } of patterns) {
    const match = regex.exec(thesis);
    if (match) {
      mentions.push({ asset, index: match.index });
    }
  }
  mentions.sort((a, b) => a.index - b.index);
  return mentions;
}

function resolveAssets(
  thesis: string,
  defaultAsset: AssetSymbol,
): { targetAsset: AssetSymbol; refAsset: AssetSymbol } {
  const mentions = detectAssetMentions(thesis);

  // If phrasing explicitly targets an asset ("into HYPE", "on SOL", "trade NVDA"), prefer it as target.
  const targetMatch =
    /\b(?:into|on|for|trade|trading|long|short)\s+(hype|btc|bitcoin|eth|ethereum|sol|solana|nvda|nvidia|tsla|tesla|sp500|s&p\s*500|s&p|spy|spx|brent\s*oil|brentoil|brent|crude\s*oil|crude|oil)\b/i.exec(
      thesis,
    );
  const normalizeToken = (tok: string): AssetSymbol => {
    const up = tok.toUpperCase().replace(/\s+/g, '');
    if (up === 'BITCOIN') return 'BTC';
    if (up === 'ETHEREUM') return 'ETH';
    if (up === 'SOLANA') return 'SOL';
    if (up === 'NVIDIA') return 'NVDA';
    if (up === 'TESLA') return 'TSLA';
    if (up === 'S&P500' || up === 'S&P' || up === 'SPY' || up === 'SPX') return 'SP500';
    if (up === 'BRENTOIL' || up === 'BRENT' || up === 'CRUDEOIL' || up === 'CRUDE') return 'OIL';
    return ASSET_SET.has(up) ? (up as AssetSymbol) : defaultAsset;
  };

  let targetAsset: AssetSymbol = defaultAsset;
  if (targetMatch && targetMatch[1]) {
    targetAsset = normalizeToken(targetMatch[1]);
  } else if (mentions.length > 0) {
    targetAsset = mentions[0]!.asset;
  }

  const otherMention = mentions.find((m) => m.asset !== targetAsset);
  const refAsset: AssetSymbol =
    otherMention?.asset ?? MARKET_SPECS[targetAsset].defaultRefAsset;

  return { targetAsset, refAsset };
}

function extractStopLossBps(thesis: string): number {
  const pctMatch =
    /(\d+(?:\.\d+)?)\s*%\s*(?:stop(?:\s*-?\s*loss)?|sl)\b|\b(?:stop(?:\s*-?\s*loss)?|sl)\s*(?:at|of|=|:)?\s*(\d+(?:\.\d+)?)\s*%/i.exec(
      thesis,
    );
  if (pctMatch) {
    const num = Number(pctMatch[1] ?? pctMatch[2]);
    if (Number.isFinite(num)) {
      return clampInt(num * 100, 200, STOP_LOSS_MIN_BPS, STOP_LOSS_MAX_BPS);
    }
  }

  const bpsMatch =
    /(?:stop(?:\s*-?\s*loss)?|sl)\s*(?:at|of|=|:)?\s*(\d+)\s*bps\b|\b(\d+)\s*bps\s*(?:stop(?:\s*-?\s*loss)?|sl)\b/i.exec(
      thesis,
    );
  if (bpsMatch) {
    const num = Number(bpsMatch[1] ?? bpsMatch[2]);
    if (Number.isFinite(num)) {
      return clampInt(num, 200, STOP_LOSS_MIN_BPS, STOP_LOSS_MAX_BPS);
    }
  }

  return 200;
}

function extractCooldownBars(thesis: string): number {
  const match =
    /(\d+)\s*(?:bar|min|minute)s?\s*cooldown\b|\bcooldown\s*(?:of|:)?\s*(\d+)\b/i.exec(thesis);
  if (match) {
    const num = Number(match[1] ?? match[2]);
    if (Number.isFinite(num)) {
      return clampInt(num, 4, 0, 24);
    }
  }
  return 4;
}

function extractNtzDelta(thesis: string): number {
  const pctMatch =
    /(\d+(?:\.\d+)?)\s*%\s*(?:fee[- ]?shield|deadband|hysteresis|buffer|band)\b|\b(?:fee[- ]?shield|deadband|hysteresis)\s*(?:of|at|:)?\s*(\d+(?:\.\d+)?)\s*%/i.exec(
      thesis,
    );
  if (pctMatch) {
    const pct = Number(pctMatch[1] ?? pctMatch[2]);
    if (Number.isFinite(pct)) {
      return Math.round(clamp(pct / 100, DSL_NTZ_MIN_DELTA, DSL_NTZ_MAX_DELTA) * 100) / 100;
    }
  }

  const decMatch =
    /\b(?:ntz|deadband|fee[- ]?shield|hysteresis)\s*(?:\(|of|at|:)?\s*(0?\.\d+)\b/i.exec(thesis);
  if (decMatch && decMatch[1]) {
    const val = Number(decMatch[1]);
    if (Number.isFinite(val)) {
      return Math.round(clamp(val, DSL_NTZ_MIN_DELTA, DSL_NTZ_MAX_DELTA) * 100) / 100;
    }
  }

  return 0.12;
}

function tryCanonicalParse(formula: string): string | null {
  try {
    const parsed = parseRademaDSL(formula);
    if (parsed.depth > DSL_MAX_DEPTH || parsed.nodes > DSL_MAX_NODES) {
      return null;
    }
    const canonical = canonicalPrint(parsed.ast);
    if (TEXT_ENCODER.encode(canonical).byteLength > DSL_MAX_BYTES) {
      return null;
    }
    return canonical;
  } catch {
    return null;
  }
}

interface SignalCandidate {
  label: string;
  fragment: string;
  explanation: string;
  nameTag: string;
}

function combineSignalFragments(signals: readonly SignalCandidate[]): string {
  if (signals.length === 0) {
    return '-0.65 * vwap_z(24) + 10 * ema(18)';
  }
  if (signals.length === 1) {
    return signals[0]!.fragment;
  }
  // Balanced binary grouping keeps AST depth minimal when combining multi-term signals under gates + ntz.
  const mid = Math.ceil(signals.length / 2);
  const left = combineSignalFragments(signals.slice(0, mid));
  const right = combineSignalFragments(signals.slice(mid));
  return `(${left}) + (${right})`;
}

interface BuiltDslResult {
  dsl: string;
  signals: readonly SignalCandidate[];
  gate: 'efficiency' | 'vol_throttle' | null;
  ntzDelta: number | null;
}

function buildFinalDsl(
  signals: readonly SignalCandidate[],
  gate: 'efficiency' | 'vol_throttle' | null,
  ntzDelta: number | null,
): BuiltDslResult {
  const wrapExpr = (
    core: string,
    activeGate: 'efficiency' | 'vol_throttle' | null,
    activeNtz: number | null,
  ): string => {
    let body = core;
    if (activeGate === 'efficiency') {
      body = `if_gt(efficiency(18), 0.35, ${core}, 0.25 * (${core}))`;
    } else if (activeGate === 'vol_throttle') {
      body = `if_gt(hl_range(12), 1.45 * hl_range(72), 0.3 * (${core}), ${core})`;
    }
    const bounded = `tanh(${body})`;
    return activeNtz !== null ? `ntz(${bounded}, ${activeNtz})` : bounded;
  };

  // Attempt full composition first, then gracefully simplify while preserving exact clause parity.
  const plans: Array<{
    signals: readonly SignalCandidate[];
    gate: 'efficiency' | 'vol_throttle' | null;
    ntzDelta: number | null;
  }> = [
    { signals, gate, ntzDelta },
    { signals: signals.slice(0, 2), gate, ntzDelta },
    { signals: signals.slice(0, 2), gate: null, ntzDelta },
    { signals: signals.slice(0, 1), gate, ntzDelta },
    { signals: signals.slice(0, 1), gate: null, ntzDelta },
  ];

  for (const plan of plans) {
    const candidate = wrapExpr(combineSignalFragments(plan.signals), plan.gate, plan.ntzDelta);
    const canonical = tryCanonicalParse(candidate);
    if (canonical !== null) {
      return { dsl: canonical, signals: plan.signals, gate: plan.gate, ntzDelta: plan.ntzDelta };
    }
  }

  const fallbackSignal: SignalCandidate = {
    label: 'Hybrid VWAP & EMA Core',
    fragment: '-0.65 * vwap_z(24) + 10 * ema(18)',
    explanation: 'Balances volume-anchored reversion with medium-horizon trend drift.',
    nameTag: 'Quant Alpha',
  };
  return {
    dsl: canonicalPrint(parseRademaDSL('tanh(-0.65 * vwap_z(24) + 10 * ema(18))').ast),
    signals: [fallbackSignal],
    gate: null,
    ntzDelta: null,
  };
}

export function compileThesisDeterministic(input: ThesisCompileInput): ThesisCompileResult {
  const thesis = typeof input.thesis === 'string' ? input.thesis.trim() : '';
  if (thesis.length === 0) {
    throw new Error('Thesis cannot be empty');
  }
  if (thesis.length > THESIS_MAX_CHARS) {
    throw new Error(`Thesis exceeds maximum length of ${THESIS_MAX_CHARS} characters`);
  }

  const defaultAsset =
    input.defaultAsset && ASSET_SET.has(input.defaultAsset) ? input.defaultAsset : 'HYPE';
  const { targetAsset, refAsset } = resolveAssets(thesis, defaultAsset);
  const stopLossBps = extractStopLossBps(thesis);
  const cooldownBars = extractCooldownBars(thesis);

  const lower = thesis.toLowerCase();
  const wantsFollowFunding =
    /\b(?:follow|ride|long)\s+(?:high\s+|positive\s+)?funding\b/.test(lower);
  const wantsFollowBasis = /\b(?:follow|ride|chase)\s+(?:perp\s+)?(?:basis|premium)\b/.test(lower);
  const wantsTrendVwap = /\b(?:vwap\s+breakout|above\s+vwap\s+long|ride\s+vwap)\b/.test(lower);

  const signals: SignalCandidate[] = [];

  if (/\b(?:funding|carry|crowded)\b/.test(lower)) {
    const fragment = wantsFollowFunding
      ? '0.75 * funding_z(24) + 0.2 * funding()'
      : '-0.8 * funding_z(24) - 0.25 * funding()';
    signals.push({
      label: wantsFollowFunding ? 'Funding Momentum' : 'Funding Fade',
      fragment,
      explanation: wantsFollowFunding
        ? 'Follows elevated hourly HyperCore funding regimes.'
        : 'Fades crowded perpetual funding extremes to harvest mean reversion and carry.',
      nameTag: wantsFollowFunding ? 'Funding Rider' : 'Funding Fade',
    });
  }

  if (/\b(?:basis|premium|dislocation)\b/.test(lower)) {
    const fragment = wantsFollowBasis
      ? '0.65 * basis_z(24) + 0.15 * basis()'
      : '-0.7 * basis_z(24) - 0.15 * basis()';
    signals.push({
      label: wantsFollowBasis ? 'Perp Basis Trend' : 'Perp Basis Reversion',
      fragment,
      explanation: wantsFollowBasis
        ? 'Rides expanding perpetual premium relative to spot.'
        : 'Fades extreme perpetual basis dislocations before funding resets.',
      nameTag: 'Basis Edge',
    });
  }

  if (/\b(?:beta|residual|spread|relative|decouple)\b/.test(lower)) {
    signals.push({
      label: `${refAsset} Beta Residual`,
      fragment: `-18 * beta_spread(${refAsset}, 24)`,
      explanation: `Mean-reverts ${targetAsset} idiosyncratic moves against rolling ${refAsset} beta.`,
      nameTag: `${refAsset} Spread`,
    });
  } else if (
    /\b(?:leads?|lags?|lagging|spillover|cross[- ]?asset)\b/.test(lower) ||
    /\bfollow\s+(?:btc|bitcoin|eth|ethereum|sol|solana|hype|nvda|nvidia|tsla|tesla|sp500|s&p\s*500|s&p|spy|spx|brent\s*oil|brentoil|brent|crude\s*oil|crude|oil)\b/.test(
      lower,
    )
  ) {
    signals.push({
      label: `${refAsset} Lead-Lag`,
      fragment: `28 * lead_ret(${refAsset}, 6)`,
      explanation: `Captures short-horizon ${refAsset} lead momentum spilling into ${targetAsset}.`,
      nameTag: `${refAsset} Lead`,
    });
  }

  if (/\b(?:vwap|volume[- ]?weighted)\b/.test(lower)) {
    const fragment = wantsTrendVwap ? '0.75 * vwap_z(24)' : '-0.75 * vwap_z(24)';
    signals.push({
      label: wantsTrendVwap ? 'VWAP Breakout' : 'VWAP Mean Reversion',
      fragment,
      explanation: wantsTrendVwap
        ? 'Follows directional extensions away from rolling volume-weighted price.'
        : 'Fades stretched price deviations relative to rolling 24m VWAP.',
      nameTag: 'VWAP Rev',
    });
  }

  if (/\b(?:wick|sweep|liquidation|rejection|stop[- ]?hunt|pin)\b/.test(lower)) {
    signals.push({
      label: 'Wick Sweep Rejection',
      fragment: '1.4 * wick_skew(6)',
      explanation: 'Detects asymmetric lower/upper candle wicks signaling liquidation sweeps.',
      nameTag: 'Wick Sweep',
    });
  }

  if (/\b(?:volume|breakout|orderflow|pressure|surge)\b/.test(lower)) {
    signals.push({
      label: 'Volume Orderflow Breakout',
      fragment: '1.2 * pressure(6) + 0.55 * volume_z(24)',
      explanation: 'Combines intrabar candle orderflow pressure with volume expansion z-score.',
      nameTag: 'Vol Breakout',
    });
  }

  if (
    /\b(?:momentum|trend|ema|rally|chase)\b/.test(lower) &&
    !signals.some((s) => s.label.includes('Lead-Lag') || s.label.includes('Breakout'))
  ) {
    signals.push({
      label: 'Trend Momentum',
      fragment: '14 * ema(18) + 10 * ret(12)',
      explanation: 'Tracks directional trend slope using medium EMA deviation and 12m log return.',
      nameTag: 'Momentum',
    });
  }

  if (
    signals.length === 0 &&
    /\b(?:revert|reversion|fade|mean|oversold|overbought|dip|zscore)\b/.test(lower)
  ) {
    signals.push({
      label: 'Price Mean Reversion',
      fragment: '-0.8 * zscore(24)',
      explanation: 'Fades short-term price z-score extensions back toward rolling equilibrium.',
      nameTag: 'Mean Rev',
    });
  }

  if (signals.length === 0) {
    signals.push({
      label: 'Hybrid VWAP & EMA Core',
      fragment: '-0.65 * vwap_z(24) + 10 * ema(18)',
      explanation: 'Balances volume-anchored reversion with medium-horizon trend drift.',
      nameTag: 'Quant Alpha',
    });
  }

  const selectedSignals = signals.slice(0, 3);

  let gate: 'efficiency' | 'vol_throttle' | null = null;
  if (/\b(?:clean|chop|efficiency|smooth|filter)\b/.test(lower)) {
    gate = 'efficiency';
  } else if (
    /\b(?:vol(?:atility)?\s*(?:shock|throttle|spike|regime|protect|calm)|shock|throttle)\b/.test(
      lower,
    )
  ) {
    gate = 'vol_throttle';
  }

  const wantsFeeShield =
    /\b(?:fee[- ]?shield|low[- ]?churn|deadband|hysteresis|ntz|cut\s+fees|reduce\s+fees|less\s+churn|save\s+fees)\b/.test(
      lower,
    );
  const ntzDelta = wantsFeeShield ? extractNtzDelta(thesis) : null;

  const built = buildFinalDsl(selectedSignals, gate, ntzDelta);
  const clauses: ThesisClause[] = built.signals.map((s) => ({
    label: s.label,
    dslFragment: s.fragment,
    explanation: s.explanation,
  }));
  if (built.gate === 'efficiency') {
    clauses.push({
      label: 'Trend Efficiency Gate',
      dslFragment: 'if_gt(efficiency(18), 0.35, signal, 0.25 * signal)',
      explanation: 'Cuts exposure to 25% when Kaufman efficiency signals choppy range conditions.',
    });
  } else if (built.gate === 'vol_throttle') {
    clauses.push({
      label: 'Volatility Shock Throttle',
      dslFragment: 'if_gt(hl_range(12), 1.45 * hl_range(72), 0.3 * signal, signal)',
      explanation: 'Scales exposure down to 30% during Parkinson range expansion shocks.',
    });
  }
  if (built.ntzDelta !== null) {
    clauses.push({
      label: 'Fee-Shield Hysteresis',
      dslFragment: `ntz(signal, ${built.ntzDelta})`,
      explanation: `Holds prior position whenever target change is under ${Math.round(built.ntzDelta * 100)}%, cutting 1m turnover drag.`,
    });
  }

  const primaryTag = built.signals[0]?.nameTag ?? 'Quant Alpha';
  const suffixTag = built.ntzDelta !== null ? ' Shield' : built.gate === 'efficiency' ? ' Clean' : '';
  const name = `${targetAsset} ${primaryTag}${suffixTag}`.slice(0, 40);
  const rationale = `Compiled deterministic DSL v2 strategy on ${targetAsset} (${clauses.map((c) => c.label).join(' + ')}, SL ${stopLossBps} bps, CD ${cooldownBars}m).`;

  return {
    asset: targetAsset,
    name,
    dsl: built.dsl,
    stopLossBps,
    cooldownBars,
    clauses,
    tier: 'deterministic',
    rationale,
  };
}

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('```')) {
    return trimmed;
  }
  const firstNewline = trimmed.indexOf('\n');
  const lastFence = trimmed.lastIndexOf('```');
  if (firstNewline === -1 || lastFence <= firstNewline) {
    return trimmed;
  }
  return trimmed.slice(firstNewline + 1, lastFence).trim();
}

function buildThesisPrompt(thesis: string, defaultAsset: AssetSymbol): string {
  return [
    'Compile this plain-English perpetual futures trading thesis into a valid RademaDSL v2 formula.',
    `Default asset if unspecified: ${defaultAsset}. Allowed assets: ${ASSETS.join(', ')}.`,
    'Allowed features: ret(n), ema(n), zscore(n), vol(n), volume_z(n), hl_range(n), pressure(n), funding(), funding_z(n), funding_delta(n), basis(), basis_z(n), efficiency(n), vwap_z(n), wick_skew(n), beta_spread(ASSET, n), lead_ret(ASSET, n) where n is integer 2..288.',
    'Allowed operators: +, -, *, /, tanh(x), abs(x), sign(x), min(a, b), max(a, b), clip(x, lo, hi), if_gt(a, b, then, else), ntz(x, delta) where delta is numeric literal 0.01..0.50.',
    `Strict limits: AST depth <= ${DSL_MAX_DEPTH}, AST nodes <= ${DSL_MAX_NODES}, max ${DSL_MAX_BYTES} bytes.`,
    `User thesis: ${thesis}`,
    `Return ONLY strict JSON with keys: name (concise English, max 40 chars), asset, formula, stopLossBps (${STOP_LOSS_MIN_BPS}..${STOP_LOSS_MAX_BPS}), cooldownBars (0..24), rationale (concise English), clauses (array of {label, dslFragment, explanation}).`,
  ].join('\n');
}

async function queryGemini(
  apiKey: string,
  prompt: string,
  fetcher: typeof fetch,
): Promise<string | null> {
  const res = await fetcher(
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.3,
          maxOutputTokens: 512,
        },
      }),
    },
  );
  if (!res.ok) {
    return null;
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  return data.candidates?.[0]?.content?.parts?.[0]?.text ?? null;
}

async function queryGroq(
  apiKey: string,
  prompt: string,
  fetcher: typeof fetch,
): Promise<string | null> {
  const res = await fetcher('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      response_format: { type: 'json_object' },
      temperature: 0.3,
      max_tokens: 512,
      messages: [
        {
          role: 'system',
          content: 'Output strict JSON only matching the requested RademaDSL v2 compiler schema.',
        },
        { role: 'user', content: prompt },
      ],
    }),
  });
  if (!res.ok) {
    return null;
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content ?? null;
}

interface LlmThesisPayload {
  name?: unknown;
  asset?: unknown;
  formula?: unknown;
  stopLossBps?: unknown;
  cooldownBars?: unknown;
  rationale?: unknown;
  clauses?: unknown;
}

function parseLlmThesisResponse(
  rawText: string,
  fallback: ThesisCompileResult,
): ThesisCompileResult | null {
  const parsed = JSON.parse(stripMarkdownFences(rawText)) as LlmThesisPayload;
  if (!parsed || typeof parsed.formula !== 'string' || parsed.formula.trim().length === 0) {
    return null;
  }

  const canonicalDsl = tryCanonicalParse(parsed.formula);
  if (canonicalDsl === null) {
    return null;
  }

  let asset: AssetSymbol = fallback.asset;
  if (parsed.asset !== undefined) {
    if (typeof parsed.asset !== 'string' || !ASSET_SET.has(parsed.asset)) {
      return null;
    }
    asset = parsed.asset as AssetSymbol;
  }

  const name =
    typeof parsed.name === 'string' && parsed.name.trim().length > 0
      ? parsed.name.trim().slice(0, 40)
      : fallback.name;
  const stopLossBps = clampInt(
    parsed.stopLossBps,
    fallback.stopLossBps,
    STOP_LOSS_MIN_BPS,
    STOP_LOSS_MAX_BPS,
  );
  const cooldownBars = clampInt(parsed.cooldownBars, fallback.cooldownBars, 0, 24);
  const rationale =
    typeof parsed.rationale === 'string' && parsed.rationale.trim().length > 0
      ? parsed.rationale.trim().slice(0, 240)
      : fallback.rationale;

  const clauses: ThesisClause[] = [];
  if (Array.isArray(parsed.clauses)) {
    for (const item of parsed.clauses.slice(0, 5)) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as Record<string, unknown>).label === 'string' &&
        typeof (item as Record<string, unknown>).dslFragment === 'string' &&
        typeof (item as Record<string, unknown>).explanation === 'string'
      ) {
        const rec = item as Record<string, string>;
        const label = rec.label!.trim().slice(0, 60);
        const explanation = rec.explanation!.trim().slice(0, 200);
        const canonicalFragment = tryCanonicalParse(rec.dslFragment!.trim());
        if (label.length === 0 || explanation.length === 0 || canonicalFragment === null) {
          continue;
        }
        clauses.push({
          label,
          dslFragment: canonicalFragment,
          explanation,
        });
      }
    }
  }

  return {
    asset,
    name,
    dsl: canonicalDsl,
    stopLossBps,
    cooldownBars,
    clauses:
      clauses.length > 0
        ? clauses
        : [{ label: 'Compiled Signal', dslFragment: canonicalDsl, explanation: rationale }],
    tier: 'llm',
    rationale,
  };
}

export async function compileThesisToStrategy(
  input: ThesisCompileInput,
): Promise<ThesisCompileResult> {
  // Always validate input and build Tier 1 deterministic baseline first.
  const deterministic = compileThesisDeterministic(input);
  const { mode = 'auto', geminiApiKey, groqApiKey } = input;
  const fetcher = input.fetcher ?? globalThis.fetch;

  const hasGemini = typeof geminiApiKey === 'string' && geminiApiKey.trim().length > 0;
  const hasGroq = typeof groqApiKey === 'string' && groqApiKey.trim().length > 0;

  if (mode === 'deterministic' || (!hasGemini && !hasGroq) || typeof fetcher !== 'function') {
    return deterministic;
  }

  const prompt = buildThesisPrompt(input.thesis.trim(), deterministic.asset);
  const providers: Array<() => Promise<string | null>> = [];
  if (hasGemini) {
    providers.push(() => queryGemini(geminiApiKey.trim(), prompt, fetcher));
  }
  if (hasGroq) {
    providers.push(() => queryGroq(groqApiKey.trim(), prompt, fetcher));
  }

  for (const runProvider of providers) {
    try {
      const raw = await runProvider();
      if (!raw) {
        continue;
      }
      const validated = parseLlmThesisResponse(raw, deterministic);
      if (validated) {
        return validated;
      }
    } catch {
      // Fall back cleanly to next provider or Tier 1 deterministic compiler.
    }
  }

  return deterministic;
}

// Re-export type guard helper used by consumers inspecting strategy origins.
export type { StrategyOrigin };
