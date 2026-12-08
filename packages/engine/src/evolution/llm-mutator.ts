import {
  ASSETS,
  type AssetSymbol,
  type MutationCandidate,
  type StrategyGenome,
} from '../types.js';
import { DSL_MAX_DEPTH, DSL_MAX_NODES, parseRademaDSL } from '../dsl/parser.js';
import { canonicalPrint } from '../dsl/printer.js';
import { GENESIS_GENOMES } from '../dsl/genesis.js';
import { mutateSymbolic } from './map-elites.js';

const LLM_TIMEOUT_MS = 8_000;
const ASSET_SET: ReadonlySet<string> = new Set(ASSETS);

export interface MutateRequest {
  parents: readonly StrategyGenome[];
  seed: number;
  mode?: 'auto' | 'symbolic' | 'llm';
  geminiApiKey?: string;
  groqApiKey?: string;
  telemetrySummary?: string;
  fetcher?: typeof fetch;
}

interface LlmMutationPayload {
  formula: string;
  asset?: string;
  stopLossBps?: number;
  cooldownBars?: number;
  rationale?: string;
}

function clampInt(value: unknown, fallback: number, lo: number, hi: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  return rounded < lo ? lo : rounded > hi ? hi : rounded;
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

function buildMutationPrompt(
  parents: readonly StrategyGenome[],
  telemetrySummary?: string,
): string {
  const parentLines = parents
    .slice(0, 3)
    .map(
      (p) =>
        `- ${p.id} (${p.asset}, SL=${p.stopLossBps}bps, CD=${p.cooldownBars}): ${p.dsl}`,
    )
    .join('\n');

  return [
    'You are a quantitative researcher designing a mutated RademaDSL perpetual futures strategy.',
    `Allowed assets: ${ASSETS.join(', ')}.`,
    'Allowed features: ret(n), ema(n), zscore(n), vol(n), volume_z(n), hl_range(n), pressure(n), funding(), funding_z(n), funding_delta(n), basis(), basis_z(n), efficiency(n), vwap_z(n), wick_skew(n), beta_spread(ASSET, n), lead_ret(ASSET, n) where n is integer 2..288.',
    'Allowed operators: +, -, *, /, tanh(x), abs(x), sign(x), min(a, b), max(a, b), clip(x, lo, hi), if_gt(a, b, then, else), ntz(x, delta) where delta is a literal in 0.01..0.50.',
    `Strict limits: AST depth <= ${DSL_MAX_DEPTH}, AST nodes <= ${DSL_MAX_NODES}, max 1024 bytes.`,
    'Parent strategies:',
    parentLines,
    telemetrySummary ? `Telemetry context: ${telemetrySummary}` : '',
    'Return ONLY a strict JSON object with keys: formula, asset, stopLossBps (50..1500), cooldownBars (0..24), rationale (concise English).',
  ]
    .filter((line) => line.length > 0)
    .join('\n');
}

async function queryGemini(
  apiKey: string,
  prompt: string,
  fetcher: typeof fetch,
): Promise<string | null> {
  const url =
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent';
  const res = await fetcher(url, {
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
        temperature: 0.7,
        maxOutputTokens: 512,
      },
    }),
  });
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
      temperature: 0.7,
      max_tokens: 512,
      messages: [
        {
          role: 'system',
          content: 'Output strict JSON only matching the requested RademaDSL schema.',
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

function parseAndValidateLlmCandidate(
  rawText: string,
  parents: readonly StrategyGenome[],
  seed: number,
  providerLabel: string,
): MutationCandidate | null {
  const cleaned = stripMarkdownFences(rawText);
  const parsedJson = JSON.parse(cleaned) as Partial<LlmMutationPayload>;
  if (!parsedJson || typeof parsedJson.formula !== 'string' || parsedJson.formula.trim() === '') {
    return null;
  }

  const parsedDsl = parseRademaDSL(parsedJson.formula);
  if (parsedDsl.depth > DSL_MAX_DEPTH || parsedDsl.nodes > DSL_MAX_NODES) {
    return null;
  }
  const canonicalDsl = canonicalPrint(parsedDsl.ast);

  const primaryParent = parents[0] ?? GENESIS_GENOMES[0]!;
  let canonicalParentDsl = primaryParent.dsl;
  try {
    canonicalParentDsl = canonicalPrint(parseRademaDSL(primaryParent.dsl).ast);
  } catch {
    canonicalParentDsl = primaryParent.dsl;
  }
  if (canonicalDsl === primaryParent.dsl || canonicalDsl === canonicalParentDsl) {
    return null;
  }
  let asset: AssetSymbol = primaryParent.asset;
  if (parsedJson.asset !== undefined) {
    if (typeof parsedJson.asset !== 'string' || !ASSET_SET.has(parsedJson.asset)) {
      return null;
    }
    asset = parsedJson.asset as AssetSymbol;
  }

  const stopLossBps = clampInt(parsedJson.stopLossBps, primaryParent.stopLossBps, 50, 1500);
  const cooldownBars = clampInt(parsedJson.cooldownBars, primaryParent.cooldownBars, 0, 24);
  const rationale =
    typeof parsedJson.rationale === 'string' && parsedJson.rationale.trim().length > 0
      ? parsedJson.rationale.trim().slice(0, 240)
      : `Tier-2 ${providerLabel} semantic mutation derived from ${primaryParent.id}.`;

  const parentIds = parents.slice(0, 2).map((p) => p.id);
  const nextGeneration = Math.max(...parents.map((p) => p.generation), 0) + 1;
  const seedHex = (seed >>> 0).toString(16).padStart(4, '0').slice(-4).toUpperCase();
  const childId = `LLM-G${nextGeneration}-${seedHex}`;
  const mutationDiff = `DSL: ${primaryParent.dsl} -> ${canonicalDsl}`;

  const genome: StrategyGenome = {
    id: childId,
    name: `${asset} Semantic G${nextGeneration}`,
    description: rationale,
    asset,
    dsl: canonicalDsl,
    stopLossBps,
    cooldownBars,
    origin: 'llm',
    generation: nextGeneration,
    parentIds: parentIds.length > 0 ? parentIds : [primaryParent.id],
    mutationOp: 'llm_semantic',
    createdAtMs: Date.now(),
  };

  return {
    genome,
    origin: 'llm',
    mutationOp: 'llm_semantic',
    parentIds: genome.parentIds,
    rationale,
    mutationDiff,
    diffSummary: mutationDiff,
  };
}

export async function mutateWithOptionalLLM(
  params: MutateRequest,
): Promise<MutationCandidate> {
  const { parents, seed, mode = 'auto', geminiApiKey, groqApiKey, telemetrySummary } = params;
  const pool = parents.length > 0 ? parents : GENESIS_GENOMES;
  const fetcher = params.fetcher ?? globalThis.fetch;

  const hasGemini = typeof geminiApiKey === 'string' && geminiApiKey.trim().length > 0;
  const hasGroq = typeof groqApiKey === 'string' && groqApiKey.trim().length > 0;

  if (mode === 'symbolic' || (!hasGemini && !hasGroq) || typeof fetcher !== 'function') {
    return mutateSymbolic(pool, seed);
  }

  const prompt = buildMutationPrompt(pool, telemetrySummary);

  const providers: Array<{ name: string; run: () => Promise<string | null> }> = [];
  if (hasGemini) {
    providers.push({
      name: 'Gemini',
      run: () => queryGemini(geminiApiKey.trim(), prompt, fetcher),
    });
  }
  if (hasGroq) {
    providers.push({
      name: 'Groq',
      run: () => queryGroq(groqApiKey.trim(), prompt, fetcher),
    });
  }

  for (const provider of providers) {
    try {
      const text = await provider.run();
      if (!text) {
        continue;
      }
      const candidate = parseAndValidateLlmCandidate(text, pool, seed, provider.name);
      if (candidate) {
        return candidate;
      }
    } catch {
      // Silent fallback to next provider or Tier-1 Symbolic Mutator
    }
  }

  return mutateSymbolic(pool, seed);
}
