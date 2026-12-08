import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { ASSETS, type AssetSymbol, type ScoredStrategy, type StrategyGenome } from '../src/types.js';
import { GENESIS_GENOMES } from '../src/dsl/genesis.js';
import { DSL_MAX_DEPTH, DSL_MAX_NODES, parseRademaDSL } from '../src/dsl/parser.js';
import { canonicalPrint } from '../src/dsl/printer.js';
import {
  createEmptyMapElitesArchive,
  mutateSymbolic,
  updateMapElitesArchive,
} from '../src/evolution/map-elites.js';
import { mutateWithOptionalLLM } from '../src/evolution/llm-mutator.js';
import { computeEnsembleSignals } from '../src/export/ensemble.js';
import { exportRunnableBot } from '../src/export/bot-exporter.js';

function makeScored(overrides: {
  id: string;
  asset?: AssetSymbol;
  passedGate: boolean;
  qualityScore: number;
  epochSharpe: number;
  uniqueness?: number;
  totalTurnover?: number;
  returnStd?: number;
  lastSignal?: number;
  netReturnPct?: number;
}): ScoredStrategy {
  const evalBars = 30;
  const genome: StrategyGenome = {
    id: overrides.id,
    name: `Strategy ${overrides.id}`,
    description: 'Synthetic scored strategy',
    asset: overrides.asset ?? 'HYPE',
    dsl: 'tanh(ret(12))',
    stopLossBps: 200,
    cooldownBars: 4,
    origin: 'genesis',
    generation: 0,
    parentIds: [],
  };

  return {
    genome,
    simulation: {
      returns: new Array<number>(evalBars).fill(0.0005),
      positions: new Array<number>(evalBars).fill(overrides.lastSignal ?? 0.5),
      equityCurve: new Array<number>(evalBars).fill(1.02),
      timestamps: Array.from({ length: evalBars }, (_, i) => 1_700_000_000_000 + i * 60_000),
      activeBars: evalBars,
      totalTurnover: overrides.totalTurnover ?? 3.0,
      netReturnPct: overrides.netReturnPct ?? 2.4,
      grossReturnPct: (overrides.netReturnPct ?? 2.4) + 0.21,
      feeDragPct: 0.21,
      fundingPnlPct: 0,
      maxDrawdown: 0.01,
      realizedVol: overrides.returnStd ?? 0.0015,
      stopLossTriggers: 0,
      lastSignal: overrides.lastSignal ?? 0.5,
    },
    epochSharpe: overrides.epochSharpe,
    annualizedSharpe: overrides.epochSharpe * Math.sqrt(525_600 / evalBars),
    tStat: overrides.epochSharpe,
    epochMmc: overrides.epochSharpe * 0.8,
    annualizedMmc: overrides.epochSharpe * 0.8 * Math.sqrt(525_600 / evalBars),
    subWinPos: overrides.passedGate ? 4 : 1,
    subWindowPosRatio: overrides.passedGate ? 1 : 0.25,
    maxDrawdown: 0.01,
    returnStd: overrides.returnStd ?? 0.0015,
    passedMaxDrawdown: true,
    passedSubWindows: overrides.passedGate,
    passedTStat: overrides.passedGate,
    passedGate: overrides.passedGate,
    uniqueness: overrides.uniqueness ?? 1.0,
    qualityScore: overrides.passedGate ? overrides.qualityScore : 0,
    pureSkillWeight: overrides.passedGate ? Math.pow(overrides.qualityScore, 1.5) : 0,
    stakeBackedWeight: overrides.passedGate ? overrides.qualityScore : 0,
  };
}

describe('MAP-Elites Archive & Tier-1 Symbolic Mutator (map-elites.ts)', () => {
  it('bins strategies onto the 4x4 Turnover x Volatility grid and updates cells monotonically without mutating input', () => {
    const empty = createEmptyMapElitesArchive();
    expect(empty.gridSize).toBe(4);
    expect(Object.keys(empty.cells)).toHaveLength(0);

    // Test exact bin edges:
    // meanTurnover = totalTurnover / 30
    // X: [0, 0.05) -> 0, [0.05, 0.15) -> 1, [0.15, 0.35) -> 2, >= 0.35 -> 3
    // Y: [0, 0.0010) -> 0, [0.0010, 0.0025) -> 1, [0.0025, 0.0050) -> 2, >= 0.0050 -> 3
    const s00 = makeScored({
      id: 'S-00',
      passedGate: false,
      qualityScore: 0,
      epochSharpe: 1.5, // fitness = 0.01 * 1.5 = 0.015
      totalTurnover: 0.04 * 30,
      returnStd: 0.0009,
    });
    const s11 = makeScored({
      id: 'S-11',
      passedGate: true,
      qualityScore: 2.5,
      epochSharpe: 2.5,
      totalTurnover: 0.10 * 30,
      returnStd: 0.0020,
    });
    const s22 = makeScored({
      id: 'S-22',
      passedGate: true,
      qualityScore: 3.1,
      epochSharpe: 3.1,
      totalTurnover: 0.25 * 30,
      returnStd: 0.0040,
    });
    const s33 = makeScored({
      id: 'S-33',
      passedGate: true,
      qualityScore: 4.0,
      epochSharpe: 4.0,
      totalTurnover: 0.50 * 30,
      returnStd: 0.0080,
    });

    const arch1 = updateMapElitesArchive(empty, [s00, s11, s22, s33]);
    expect(Object.keys(empty.cells)).toHaveLength(0); // Immutability
    expect(arch1.cells['0:0']?.strategyId).toBe('S-00');
    expect(arch1.cells['1:1']?.strategyId).toBe('S-11');
    expect(arch1.cells['2:2']?.strategyId).toBe('S-22');
    expect(arch1.cells['3:3']?.strategyId).toBe('S-33');

    // Weaker or equal candidate must NOT overwrite cell 1:1; strictly stronger MUST overwrite cell 0:0
    const weaker11 = makeScored({
      id: 'WEAK-11',
      passedGate: true,
      qualityScore: 2.5, // tied -> must NOT replace
      epochSharpe: 2.5,
      totalTurnover: 0.10 * 30,
      returnStd: 0.0020,
    });
    const stronger00 = makeScored({
      id: 'STRONG-00',
      passedGate: true,
      qualityScore: 2.1,
      epochSharpe: 2.1,
      totalTurnover: 0.04 * 30,
      returnStd: 0.0009,
    });

    const arch2 = updateMapElitesArchive(arch1, [weaker11, stronger00]);
    expect(arch2.cells['1:1']?.strategyId).toBe('S-11');
    expect(arch2.cells['0:0']?.strategyId).toBe('STRONG-00');
    expect(arch2.cells['0:0']?.qualityScore).toBe(2.1);
  });

  it('produces valid parseable ASTs across 50 seeded runs covering all 5 symbolic mutation operators', () => {
    const opsSeen = new Set<string>();

    for (let seed = 1; seed <= 50; seed += 1) {
      const candidate = mutateSymbolic(GENESIS_GENOMES, seed);
      expect(candidate.origin).toBe('symbolic');
      expect(candidate.genome.origin).toBe('symbolic');
      expect(candidate.parentIds.length).toBeGreaterThanOrEqual(1);
      expect(candidate.rationale.length).toBeGreaterThan(5);
      expect(candidate.mutationDiff.length).toBeGreaterThan(3);
      expect(candidate.genome.stopLossBps).toBeGreaterThanOrEqual(50);
      expect(candidate.genome.stopLossBps).toBeLessThanOrEqual(1500);
      expect(candidate.genome.cooldownBars).toBeGreaterThanOrEqual(0);
      expect(candidate.genome.cooldownBars).toBeLessThanOrEqual(24);

      const parsed = parseRademaDSL(candidate.genome.dsl);
      expect(parsed.depth).toBeLessThanOrEqual(DSL_MAX_DEPTH);
      expect(parsed.nodes).toBeLessThanOrEqual(DSL_MAX_NODES);
      expect(canonicalPrint(parsed.ast)).toBe(candidate.genome.dsl);

      opsSeen.add(candidate.mutationOp);
    }

    // Deterministic for identical seed
    const repeat = mutateSymbolic(GENESIS_GENOMES, 17);
    const repeat2 = mutateSymbolic(GENESIS_GENOMES, 17);
    expect(repeat.genome.dsl).toBe(repeat2.genome.dsl);
    expect(repeat.mutationOp).toBe(repeat2.mutationOp);

    // All 5 weighted operators exercised across 50 seeds
    expect(opsSeen.has('subtree_crossover')).toBe(true);
    expect(opsSeen.has('lookback_perturb')).toBe(true);
    expect(opsSeen.has('const_jitter')).toBe(true);
    expect(opsSeen.has('op_swap')).toBe(true);
    expect(opsSeen.has('regime_gate_wrap')).toBe(true);
  });

  it('M2: keeps ntz at root when regime_gate_wrap mutates an ntz-wrapped parent (never 0.3 * ntz(...))', () => {
    const ntzParent: StrategyGenome = {
      id: 'NTZ-ROOT-1',
      name: 'HYPE NTZ Root',
      description: 'Parent with ntz at root',
      asset: 'HYPE',
      dsl: 'ntz(tanh(ret(6)), 0.15)',
      stopLossBps: 200,
      cooldownBars: 4,
      origin: 'user',
      generation: 1,
      parentIds: [],
    };

    let sawRegimeGate = false;
    for (let seed = 1; seed <= 120; seed += 1) {
      const candidate = mutateSymbolic([ntzParent], seed);
      if (candidate.mutationOp === 'regime_gate_wrap') {
        sawRegimeGate = true;
        const parsed = parseRademaDSL(candidate.genome.dsl);
        expect(parsed.ast.kind).toBe('ntz');
        expect(candidate.genome.dsl).not.toMatch(/0\.35?\s*\*\s*ntz\(/);
        expect(parsed.nodes).toBeLessThanOrEqual(DSL_MAX_NODES);
        expect(parsed.depth).toBeLessThanOrEqual(DSL_MAX_DEPTH);
      }
    }
    expect(sawRegimeGate).toBe(true);
  });
});

describe('Optional Tier-2 LLM Mutator (llm-mutator.ts)', () => {
  it('falls back silently to Tier-1 symbolic when no API key is configured or mode is symbolic', async () => {
    const res = await mutateWithOptionalLLM({
      parents: GENESIS_GENOMES,
      seed: 42,
    });
    expect(res.origin).toBe('symbolic');
    expect(parseRademaDSL(res.genome.dsl).nodes).toBeLessThanOrEqual(DSL_MAX_NODES);

    let fetchCalled = false;
    const mockFetch: typeof fetch = async () => {
      fetchCalled = true;
      throw new Error('should not be called');
    };
    const forced = await mutateWithOptionalLLM({
      parents: GENESIS_GENOMES,
      seed: 42,
      mode: 'symbolic',
      geminiApiKey: 'test-key',
      fetcher: mockFetch,
    });
    expect(fetchCalled).toBe(false);
    expect(forced.origin).toBe('symbolic');
  });

  it('accepts valid LLM JSON mutation and falls back to symbolic on invalid DSL or HTTP error', async () => {
    let seenGeminiUrl = '';
    let seenGeminiApiKeyHeader: string | null = null;
    let seenGeminiBody: Record<string, unknown> = {};
    const validGeminiFetch: typeof fetch = async (input, init) => {
      seenGeminiUrl =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      seenGeminiApiKeyHeader = new Headers(init?.headers).get('x-goog-api-key');
      seenGeminiBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      formula: 'tanh(-0.9 * funding_z(24) - 0.5 * zscore(18))',
                      asset: 'HYPE',
                      stopLossBps: 325,
                      cooldownBars: 5,
                      rationale: 'Tightens z-score lookback to adapt to faster HYPE mean reversion.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const llmRes = await mutateWithOptionalLLM({
      parents: GENESIS_GENOMES,
      seed: 101,
      geminiApiKey: 'mock-gemini-key',
      fetcher: validGeminiFetch,
    });
    expect(seenGeminiUrl).not.toContain('key=');
    expect(seenGeminiUrl).not.toContain('mock-gemini-key');
    expect(seenGeminiApiKeyHeader).toBe('mock-gemini-key');
    expect(
      (seenGeminiBody.generationConfig as { maxOutputTokens?: number } | undefined)
        ?.maxOutputTokens,
    ).toBe(512);
    expect(llmRes.origin).toBe('llm');
    expect(llmRes.genome.origin).toBe('llm');
    expect(llmRes.genome.dsl).toBe('tanh(-0.9 * funding_z(24) - 0.5 * zscore(18))');
    expect(llmRes.genome.stopLossBps).toBe(325);
    expect(llmRes.genome.cooldownBars).toBe(5);

    // Invalid / malicious DSL from LLM must fall back cleanly to symbolic
    const badDslFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      formula: 'process.exit(1)',
                      asset: 'HYPE',
                      stopLossBps: 300,
                      cooldownBars: 4,
                      rationale: 'malicious payload',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );

    const fallbackFromBadDsl = await mutateWithOptionalLLM({
      parents: GENESIS_GENOMES,
      seed: 102,
      geminiApiKey: 'mock-gemini-key',
      fetcher: badDslFetch,
    });
    expect(fallbackFromBadDsl.origin).toBe('symbolic');
    expect(parseRademaDSL(fallbackFromBadDsl.genome.dsl).depth).toBeLessThanOrEqual(DSL_MAX_DEPTH);

    // Network/HTTP error must also fall back cleanly
    const failingFetch: typeof fetch = async () => new Response('rate limited', { status: 429 });
    const fallbackFromHttp = await mutateWithOptionalLLM({
      parents: GENESIS_GENOMES,
      seed: 103,
      groqApiKey: 'mock-groq-key',
      fetcher: failingFetch,
    });
    expect(fallbackFromHttp.origin).toBe('symbolic');

    // Valid Groq OpenAI-compatible JSON response (with markdown fence) succeeds
    let seenGroqBody: Record<string, unknown> = {};
    const validGroqFetch: typeof fetch = async (_input, init) => {
      seenGroqBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '```json\n{"formula":"tanh(1.5 * pressure(8) - 0.4 * zscore(24))","asset":"ETH","stopLossBps":280,"cooldownBars":3,"rationale":"Combines ETH orderflow with z-score mean reversion."}\n```',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };
    const groqRes = await mutateWithOptionalLLM({
      parents: GENESIS_GENOMES,
      seed: 104,
      groqApiKey: 'mock-groq-key',
      fetcher: validGroqFetch,
    });
    expect(seenGroqBody.max_tokens).toBe(512);
    expect(groqRes.origin).toBe('llm');
    expect(groqRes.genome.asset).toBe('ETH');
    expect(groqRes.genome.dsl).toBe('tanh(1.5 * pressure(8) - 0.4 * zscore(24))');
  });

  it('M5 & L1: rejects verbatim parent echoes from LLM and caps rationale to 240 characters', async () => {
    const parent = GENESIS_GENOMES[0]!;
    const echoFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      formula: parent.dsl,
                      asset: parent.asset,
                      stopLossBps: 200,
                      cooldownBars: 4,
                      rationale: 'Verbatim parent echo should be rejected.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );

    const echoRes = await mutateWithOptionalLLM({
      parents: [parent],
      seed: 201,
      geminiApiKey: 'mock-gemini-key',
      fetcher: echoFetch,
    });
    // Must reject echo and fall back to Tier-1 symbolic mutation
    expect(echoRes.origin).toBe('symbolic');

    const longRationale = 'R'.repeat(400);
    const longRationaleFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      formula: 'tanh(-0.7 * funding_z(24) - 0.4 * vwap_z(18))',
                      asset: 'HYPE',
                      stopLossBps: 250,
                      cooldownBars: 3,
                      rationale: longRationale,
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );

    const cappedRes = await mutateWithOptionalLLM({
      parents: [parent],
      seed: 202,
      geminiApiKey: 'mock-gemini-key',
      fetcher: longRationaleFetch,
    });
    expect(cappedRes.origin).toBe('llm');
    expect(cappedRes.rationale.length).toBe(240);
    expect(cappedRes.genome.description.length).toBe(240);
  });
});

describe('Ensemble Meta-Signal & 10,000 sRDMA Staker Gate (ensemble.ts)', () => {
  it('computes per-asset consensus, volRegime, VERIFIED_OOS vs BENCHMARK_WARMUP, and masks non-staker payloads', () => {
    const genomes: ScoredStrategy[] = [
      // HYPE has 2 verified passing strategies leaning LONG
      makeScored({ id: 'H1', asset: 'HYPE', passedGate: true, qualityScore: 3.5, epochSharpe: 3.2, lastSignal: 0.8 }),
      makeScored({ id: 'H2', asset: 'HYPE', passedGate: true, qualityScore: 2.0, epochSharpe: 2.2, lastSignal: 0.6 }),
      // BTC has 0 passing strategies -> BENCHMARK_WARMUP leaning SHORT
      makeScored({ id: 'B1', asset: 'BTC', passedGate: false, qualityScore: 0, epochSharpe: 1.2, lastSignal: -0.7 }),
      makeScored({ id: 'B2', asset: 'BTC', passedGate: false, qualityScore: 0, epochSharpe: 0.5, lastSignal: -0.5 }),
      // ETH neutral
      makeScored({ id: 'E1', asset: 'ETH', passedGate: true, qualityScore: 2.5, epochSharpe: 2.5, lastSignal: 0.02 }),
      // SOL short
      makeScored({ id: 'S1', asset: 'SOL', passedGate: true, qualityScore: 3.0, epochSharpe: 3.0, lastSignal: -0.9 }),
    ];

    const volRatios: Record<AssetSymbol, number> = {
      HYPE: 0.60, // CALM
      BTC: 1.10, // NORMAL
      ETH: 1.80, // ELEVATED
      SOL: 2.40, // STRESS
      NVDA: 1.15, // NORMAL
      TSLA: 1.90, // ELEVATED
      SP500: 0.65, // CALM
      OIL: 1.25, // NORMAL
    };

    const currentPositions: Record<string, number> = {
      H1: 0.85,
      H2: 0.65,
      B1: -0.75,
      B2: -0.45,
      E1: 0.02,
      S1: -0.90,
    };

    const lockedSignals = computeEnsembleSignals({
      genomes,
      currentPositions,
      assetVolRatios: volRatios,
      unlocked: false,
    });
    const unlockedSignals = computeEnsembleSignals({
      genomes,
      currentPositions,
      assetVolRatios: volRatios,
      unlocked: true,
    });

    expect(lockedSignals.map((s) => s.asset)).toEqual([...ASSETS]);
    expect(unlockedSignals.map((s) => s.asset)).toEqual([...ASSETS]);

    const lockedHype = lockedSignals.find((s) => s.asset === 'HYPE')!;
    const unlockedHype = unlockedSignals.find((s) => s.asset === 'HYPE')!;
    const unlockedBtc = unlockedSignals.find((s) => s.asset === 'BTC')!;
    const unlockedEth = unlockedSignals.find((s) => s.asset === 'ETH')!;
    const unlockedSol = unlockedSignals.find((s) => s.asset === 'SOL')!;

    // Gating invariants for non-staker (< 10,000 sRDMA)
    expect(lockedHype.unlocked).toBe(false);
    expect(lockedHype.consensusPos).toBeNull();
    expect(lockedHype.conviction).toBeNull();
    expect(lockedHype.contributors).toEqual([]);
    expect(['LOW', 'MEDIUM', 'HIGH']).toContain(lockedHype.convictionBand);
    expect(lockedHype.bias).toBe('LONG');
    expect(lockedHype.volRegime).toBe('CALM');

    // Unlocked staker (>= 10,000 sRDMA)
    expect(unlockedHype.unlocked).toBe(true);
    expect(unlockedHype.mode).toBe('VERIFIED_OOS');
    expect(unlockedHype.bias).toBe('LONG');
    expect(unlockedHype.consensusPos).toBeGreaterThan(0.7);
    expect(unlockedHype.conviction).toBeGreaterThanOrEqual(65);
    expect(unlockedHype.convictionBand).toBe('HIGH');
    expect(unlockedHype.contributors).toHaveLength(2);
    const weightSum = unlockedHype.contributors.reduce((acc, c) => acc + c.weight, 0);
    expect(weightSum).toBeCloseTo(1.0, 9);

    expect(unlockedBtc.mode).toBe('BENCHMARK_WARMUP');
    expect(unlockedBtc.bias).toBe('SHORT');
    expect(unlockedBtc.volRegime).toBe('NORMAL');

    expect(unlockedEth.bias).toBe('NEUTRAL');
    expect(unlockedEth.volRegime).toBe('ELEVATED');

    expect(unlockedSol.bias).toBe('SHORT');
    expect(unlockedSol.volRegime).toBe('STRESS');
  });
});

describe('Runnable Hyperliquid bot.ts Exporter (bot-exporter.ts)', () => {
  it('emits valid standalone English TypeScript with DRY_RUN, MAX_NOTIONAL_USD, canonicalDSL, and zero hardcoded keys', () => {
    const genome = GENESIS_GENOMES[0]!;
    const commitmentHash =
      '0x1111111111111111111111111111111111111111111111111111111111111111' as const;
    const code = exportRunnableBot(genome, commitmentHash);

    expect(code).toContain('DRY_RUN = true');
    expect(code).toContain('MAX_NOTIONAL_USD = 100');
    expect(code).toContain("interval: '1m'");
    expect(code).toContain('const BAR_MS = 60_000;');
    expect(code).toContain('interface Candle1m');
    expect(code).not.toContain('Candle5m');
    expect(code).toContain(genome.dsl);
    expect(code).toContain(commitmentHash);
    expect(code).toContain('https://api.hyperliquid.xyz/info');
    expect(code).not.toMatch(/PRIVATE_KEY\s*=\s*['"`]?0x[a-fA-F0-9]{64}/);
    expect(code).not.toContain('eval(');
    expect(code).not.toContain('new Function');

    // Verify the generated bot.ts parses cleanly as TypeScript with zero syntax diagnostics
    const transpiled = ts.transpileModule(code, {
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        strict: true,
      },
    });
    expect(transpiled.diagnostics ?? []).toHaveLength(0);
  });

  it('neutralizes JSDoc comment breakout payloads in genome fields and rejects non-finite risk params', () => {
    const hostileGenome: StrategyGenome = {
      ...GENESIS_GENOMES[0]!,
      id: 'EVIL-*/1',
      name: 'Malicious */ process.exit(99); /* bot',
    };
    const hostileCommit = "0x1111*/ throw new Error('injected'); /*" as `0x${string}`;

    const code = exportRunnableBot(hostileGenome, hostileCommit);

    // Header comment before `export const DRY_RUN` must contain exactly one closing `*/`
    const headerEnd = code.indexOf('export const DRY_RUN = true;');
    expect(headerEnd).toBeGreaterThan(0);
    const header = code.slice(0, headerEnd);
    expect(header.match(/\*\//g)).toHaveLength(1);

    // Parsed AST must have `export const DRY_RUN = true;` as the very first statement (zero injected code)
    const sourceFile = ts.createSourceFile('bot.ts', code, ts.ScriptTarget.ES2022, true);
    expect(sourceFile.statements.length).toBeGreaterThan(0);
    expect(sourceFile.statements[0]!.getText(sourceFile)).toBe('export const DRY_RUN = true;');

    const transpiled = ts.transpileModule(code, {
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        strict: true,
      },
    });
    expect(transpiled.diagnostics ?? []).toHaveLength(0);

    // Reject non-finite / out-of-range numeric risk parameters before unquoted interpolation
    expect(() =>
      exportRunnableBot({ ...GENESIS_GENOMES[0]!, stopLossBps: Number.NaN }),
    ).toThrow(/stopLossBps/i);
    expect(() =>
      exportRunnableBot({ ...GENESIS_GENOMES[0]!, cooldownBars: Number.POSITIVE_INFINITY }),
    ).toThrow(/cooldownBars/i);
  });

  it('aligns cross-asset candle grids via initialClose so beta_spread never misaligns when one asset has leading gaps', async () => {
    // GEN-004 uses beta_spread(BTC, 24) on HYPE
    const betaGenome = GENESIS_GENOMES[3]!;
    expect(betaGenome.dsl).toContain('beta_spread(BTC, 24)');

    const code = exportRunnableBot(betaGenome);
    expect(code).toContain('initialClose');
    expect(code).not.toContain('else if (prevClose > 0)');

    // Transpile and execute exported runOnce() with HYPE missing its first 30 bars while BTC has all 301 bars
    const js = ts.transpileModule(code, {
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    });
    expect(js.diagnostics ?? []).toHaveLength(0);

    const BAR_MS = 60_000;
    const origFetch = globalThis.fetch;
    const origLog = console.log;
    console.log = () => {};
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        type?: string;
        coin?: string;
        req?: { coin: string; startTime: number; endTime: number };
      };
      if (body.type === 'candleSnapshot' && body.req) {
        const { coin, startTime, endTime } = body.req;
        const lastClosedOpen = Math.floor(endTime / BAR_MS) * BAR_MS - BAR_MS;
        const rows = [];
        // HYPE is missing the first 30 leading bars; BTC has the full grid
        const skipBars = coin === 'HYPE' ? 30 : 0;
        let idx = 0;
        for (let tsBar = startTime; tsBar <= lastClosedOpen; tsBar += BAR_MS) {
          if (idx >= skipBars) {
            const base = coin === 'HYPE' ? 20 * Math.exp(0.002 * idx) : 80_000 * Math.exp(0.0005 * idx);
            rows.push({
              t: tsBar,
              T: tsBar + BAR_MS - 1,
              o: String(base * 0.999),
              h: String(base * 1.002),
              l: String(base * 0.998),
              c: String(base),
              v: '1000',
            });
          }
          idx += 1;
        }
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as typeof fetch;

    try {
      const dataUrl = `data:text/javascript;base64,${Buffer.from(js.outputText, 'utf8').toString('base64')}`;
      const mod = (await import(dataUrl)) as {
        runOnce: () => Promise<{
          asset: string;
          targetPosition: number;
          targetNotionalUsd: number;
          dryRun: boolean;
        }>;
      };
      const out = await mod.runOnce();
      expect(out.asset).toBe('HYPE');
      expect(out.dryRun).toBe(true);
      expect(Number.isFinite(out.targetPosition)).toBe(true);
      // With aligned grids, HYPE outperforming BTC gives positive beta_spread -> negative signal from -22 * beta_spread
      expect(out.targetPosition).toBeLessThan(-0.1);
    } finally {
      globalThis.fetch = origFetch;
      console.log = origLog;
    }
  });

  it('exports and executes DSL v2 strategies (basis, basis_z, efficiency, vwap_z, wick_skew, lead_ret, ntz) with prevPos hysteresis', async () => {
    const v2Genome: StrategyGenome = {
      id: 'USR-V2-001',
      name: 'V2 Perp Microstructure Shield',
      description: 'Exercises all DSL v2 primitives in standalone bot export',
      asset: 'HYPE',
      dsl: 'ntz(tanh((20 * lead_ret(BTC, 5) - 0.5 * vwap_z(12) + 0.8 * wick_skew(4)) + (0.2 * efficiency(10) - 0.1 * basis() - 0.1 * basis_z(4))), 0.15)',
      stopLossBps: 200,
      cooldownBars: 4,
      origin: 'user',
      generation: 1,
      parentIds: [],
    };

    const code = exportRunnableBot(v2Genome);
    expect(code).toContain('premiumByHour');
    expect(code).toContain('"BTC"');
    expect(code).toContain('"HYPE"');

    const js = ts.transpileModule(code, {
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        strict: true,
      },
    });
    expect(js.diagnostics ?? []).toHaveLength(0);

    const BAR_MS = 60_000;
    const HOUR_MS = 3_600_000;
    const origFetch = globalThis.fetch;
    const origLog = console.log;
    console.log = () => {};
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        type?: string;
        coin?: string;
        startTime?: number;
        endTime?: number;
        req?: { coin: string; startTime: number; endTime: number };
      };
      if (body.type === 'candleSnapshot' && body.req) {
        const { coin, startTime, endTime } = body.req;
        const lastClosedOpen = Math.floor(endTime / BAR_MS) * BAR_MS - BAR_MS;
        const rows = [];
        let idx = 0;
        for (let tsBar = startTime; tsBar <= lastClosedOpen; tsBar += BAR_MS) {
          const base = coin === 'BTC' ? 90_000 * Math.exp(0.001 * idx) : 25 + Math.sin(idx * 0.2) * 0.4;
          rows.push({
            t: tsBar,
            T: tsBar + BAR_MS - 1,
            o: String(base * 0.999),
            h: String(base * 1.003),
            l: String(base * 0.995),
            c: String(base),
            v: String(500 + (idx % 5) * 100),
          });
          idx += 1;
        }
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (body.type === 'fundingHistory' && body.endTime) {
        const endHour = Math.floor(body.endTime / HOUR_MS) * HOUR_MS;
        const rows = Array.from({ length: 8 }, (_, h) => ({
          time: endHour - (7 - h) * HOUR_MS,
          fundingRate: '0.0001',
          premium: String(0.0001 * (h + 1)),
        }));
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as typeof fetch;

    try {
      const dataUrl = `data:text/javascript;base64,${Buffer.from(js.outputText, 'utf8').toString('base64')}`;
      const mod = (await import(dataUrl)) as {
        runOnce: (prevPos?: number) => Promise<{
          asset: string;
          targetPosition: number;
          targetNotionalUsd: number;
          dryRun: boolean;
        }>;
      };
      const fresh = await mod.runOnce(0);
      expect(fresh.asset).toBe('HYPE');
      expect(Number.isFinite(fresh.targetPosition)).toBe(true);
      expect(Math.abs(fresh.targetPosition)).toBeGreaterThan(0.15);

      // Passing prevPos within delta=0.15 of fresh.targetPosition must hold prevPos via ntz hysteresis
      const nearbyPrev = Math.max(-1, Math.min(1, fresh.targetPosition - 0.05));
      const held = await mod.runOnce(nearbyPrev);
      expect(held.targetPosition).toBeCloseTo(nearbyPrev, 9);
    } finally {
      globalThis.fetch = origFetch;
      console.log = origLog;
    }
  });

  it('H3, H4 & L3: serializes canonical AST, uses pathToFileURL for isDirectRun, sanitizes corrupt candles, and defaults prevPos from RADEMA_PREV_POS', async () => {
    const genome: StrategyGenome = {
      id: 'USR-HARDEN-1',
      name: 'Hardened Bot',
      description: 'Tests canonical AST parity, candle sanitization, pathToFileURL, and RADEMA_PREV_POS',
      asset: 'HYPE',
      dsl: 'ntz(if_gt(1e-7, 0, 1, 0.6), 0.2)',
      stopLossBps: 200,
      cooldownBars: 4,
      origin: 'user',
      generation: 1,
      parentIds: [],
    };

    const code = exportRunnableBot(genome);
    expect(code).toContain("import { pathToFileURL } from 'node:url';");
    expect(code).toContain('pathToFileURL(process.argv[1]).href');
    expect(code).toContain('RADEMA_PREV_POS');
    expect(code).toContain('CANONICAL_DSL = "ntz(if_gt(0, 0, 1, 0.6), 0.2)"');
    expect(code).not.toContain('1e-7');

    const js = ts.transpileModule(code, {
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        strict: true,
      },
    });
    expect(js.diagnostics ?? []).toHaveLength(0);

    const BAR_MS = 60_000;
    const origFetch = globalThis.fetch;
    const origLog = console.log;
    const origEnv = process.env.RADEMA_PREV_POS;
    console.log = () => {};
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        type?: string;
        req?: { startTime: number; endTime: number };
      };
      if (body.type === 'candleSnapshot' && body.req) {
        const { startTime, endTime } = body.req;
        const lastClosedOpen = Math.floor(endTime / BAR_MS) * BAR_MS - BAR_MS;
        const rows = [];
        for (let tsBar = startTime; tsBar <= lastClosedOpen; tsBar += BAR_MS) {
          if (tsBar === lastClosedOpen) {
            // Corrupt close <= 0 must be rejected by sanitizeCandle; previous bar forward-fills
            rows.push({
              t: tsBar,
              T: tsBar + BAR_MS - 1,
              o: '25',
              h: '26',
              l: '24',
              c: '0',
              v: '-5',
            });
          } else {
            // Inverted high/low and negative volume must be clamped cleanly
            rows.push({
              t: tsBar,
              T: tsBar + BAR_MS - 1,
              o: '0',
              h: '10',
              l: '50',
              c: '25',
              v: '-100',
            });
          }
        }
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as typeof fetch;

    try {
      const dataUrl = `data:text/javascript;base64,${Buffer.from(js.outputText, 'utf8').toString('base64')}`;
      const mod = (await import(dataUrl)) as {
        runOnce: (prevPos?: number) => Promise<{
          asset: string;
          targetPosition: number;
          targetNotionalUsd: number;
          dryRun: boolean;
        }>;
      };

      // With RADEMA_PREV_POS unset -> defaults to 0 -> if_gt(0, 0, 1, 0.6) evaluates to 0.6
      delete process.env.RADEMA_PREV_POS;
      const fresh = await mod.runOnce();
      expect(fresh.targetPosition).toBeCloseTo(0.6, 9);

      // With RADEMA_PREV_POS=0.5 (within delta=0.2 of 0.6) -> ntz holds 0.5!
      process.env.RADEMA_PREV_POS = '0.5';
      const held = await mod.runOnce();
      expect(held.targetPosition).toBeCloseTo(0.5, 9);

      // Non-finite RADEMA_PREV_POS falls back cleanly to 0 -> evaluates to 0.6
      process.env.RADEMA_PREV_POS = 'not-a-number';
      const invalidEnv = await mod.runOnce();
      expect(invalidEnv.targetPosition).toBeCloseTo(0.6, 9);
    } finally {
      globalThis.fetch = origFetch;
      console.log = origLog;
      if (origEnv === undefined) {
        delete process.env.RADEMA_PREV_POS;
      } else {
        process.env.RADEMA_PREV_POS = origEnv;
      }
    }
  });
});
