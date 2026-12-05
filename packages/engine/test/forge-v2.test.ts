import { describe, expect, it } from 'vitest';
import {
  ASSETS,
  BAR_MS,
  DSL_MAX_BYTES,
  DSL_MAX_DEPTH,
  DSL_MAX_NODES,
  GENESIS_GENOMES,
  HOUR_MS,
  PREVIEW_BARS,
  THESIS_MAX_CHARS,
  THESIS_STARTER_PRESETS,
  WARMUP_BARS,
  WARMUP_HOURS,
  alignCandlesAndFunding,
  canonicalPrint,
  compileThesisDeterministic,
  compileThesisToStrategy,
  createFeatureContext,
  evaluateStrategy,
  parseRademaDSL,
  runStrategyDiagnostics,
  type AlignedAssetSeries,
  type AlignedMarketBundle,
  type AssetSymbol,
  type Candle5m,
  type FundingPoint,
  type StrategyGenome,
} from '../src/index.js';

const BASE_EVAL_START_MS = Date.UTC(2026, 6, 1, 12, 0, 0, 0);

function makePreviewBundle(evalBars = PREVIEW_BARS): AlignedMarketBundle {
  const evalStartMs = BASE_EVAL_START_MS;
  const evalEndMs = evalStartMs + evalBars * BAR_MS;
  const gridStartMs = evalStartMs - WARMUP_BARS * BAR_MS;
  const totalBars = WARMUP_BARS + evalBars;
  const basePrices: Record<AssetSymbol, number> = {
    HYPE: 28,
    BTC: 98_000,
    ETH: 3_400,
    SOL: 190,
  };

  const series = {} as Record<AssetSymbol, AlignedAssetSeries>;
  for (let aIdx = 0; aIdx < ASSETS.length; aIdx += 1) {
    const asset = ASSETS[aIdx]!;
    const base = basePrices[asset];
    const rawCandles: Candle5m[] = [];
    for (let i = 0; i < totalBars; i += 1) {
      const t = gridStartMs + i * BAR_MS;
      const drift = i * 0.00025; // clean positive upward drift
      const wave = Math.sin((i + aIdx * 5) * 0.17) * 0.006;
      const c = base * Math.exp(drift + wave);
      const o = base * Math.exp(drift + Math.sin((i - 0.5 + aIdx * 5) * 0.17) * 0.006);
      const h = Math.max(o, c) * 1.002;
      const l = Math.min(o, c) * 0.997;
      const v = 800 + (i % 7) * 140;
      rawCandles.push({ t, T: t + BAR_MS - 1, o, h, l, c, v });
    }

    const fundingHours = WARMUP_HOURS + Math.ceil((evalBars * BAR_MS) / HOUR_MS) + 2;
    const rawFunding: FundingPoint[] = Array.from({ length: fundingHours }, (_, h) => {
      const hourTs =
        Math.floor((evalStartMs - WARMUP_HOURS * HOUR_MS) / HOUR_MS) * HOUR_MS + h * HOUR_MS;
      return {
        time: hourTs + 25,
        fundingRate: 0.00004 * Math.sin(h * 0.25 + aIdx),
        premium: 0.00008 * Math.cos(h * 0.2 + aIdx),
      };
    });

    series[asset] = alignCandlesAndFunding({
      asset,
      rawCandles,
      rawFunding,
      evalStartMs,
      evalEndMs,
      cutoffMs: evalEndMs,
    });
  }

  return {
    fetchedAtMs: evalEndMs,
    cutoffMs: evalEndMs,
    evalStartMs,
    evalEndMs,
    series,
  };
}

describe('Plain-English Thesis -> Agent Compiler (thesis-compiler.ts)', () => {
  it('compiles all 4 THESIS_STARTER_PRESETS into canonical, parse-verified DSL v2 within limits', () => {
    expect(THESIS_STARTER_PRESETS).toHaveLength(4);
    const enc = new TextEncoder();

    for (const preset of THESIS_STARTER_PRESETS) {
      const compiled = compileThesisDeterministic({
        thesis: preset.thesis,
        defaultAsset: preset.asset,
      });
      expect(compiled.tier).toBe('deterministic');
      expect(compiled.asset).toBe(preset.asset);
      expect(compiled.name.length).toBeGreaterThan(2);
      expect(compiled.clauses.length).toBeGreaterThanOrEqual(1);
      expect(compiled.stopLossBps).toBeGreaterThanOrEqual(50);
      expect(compiled.stopLossBps).toBeLessThanOrEqual(1500);
      expect(compiled.cooldownBars).toBeGreaterThanOrEqual(0);
      expect(compiled.cooldownBars).toBeLessThanOrEqual(24);

      const parsed = parseRademaDSL(compiled.dsl);
      expect(parsed.depth).toBeLessThanOrEqual(DSL_MAX_DEPTH);
      expect(parsed.nodes).toBeLessThanOrEqual(DSL_MAX_NODES);
      expect(canonicalPrint(parsed.ast)).toBe(compiled.dsl);
      expect(enc.encode(compiled.dsl).byteLength).toBeLessThanOrEqual(DSL_MAX_BYTES);
    }
  });

  it('extracts target/lead assets, DSL v2 primitives, fee-shield delta, stop-loss, and cooldown accurately', () => {
    const leadRes = compileThesisDeterministic({
      thesis:
        'Ride BTC lead into HYPE only in clean efficiency trends with 15% fee shield, 1.5% stop and 6 bar cooldown',
    });
    expect(leadRes.asset).toBe('HYPE');
    expect(leadRes.dsl).toContain('lead_ret(BTC, 6)');
    expect(leadRes.dsl).toContain('efficiency(18)');
    expect(leadRes.dsl).toContain('ntz(');
    expect(leadRes.dsl).toContain('0.15)');
    expect(leadRes.stopLossBps).toBe(150);
    expect(leadRes.cooldownBars).toBe(6);

    const basisRes = compileThesisDeterministic({
      thesis: 'Fade extreme SOL funding and perp basis dislocations with 275 bps stop',
    });
    expect(basisRes.asset).toBe('SOL');
    expect(basisRes.dsl).toContain('funding_z(24)');
    expect(basisRes.dsl).toContain('basis_z(24)');
    expect(basisRes.stopLossBps).toBe(275);

    const wickRes = compileThesisDeterministic({
      thesis: 'Mean revert ETH VWAP extensions confirmed by liquidation wick sweeps',
    });
    expect(wickRes.asset).toBe('ETH');
    expect(wickRes.dsl).toContain('vwap_z(24)');
    expect(wickRes.dsl).toContain('wick_skew(6)');

    // Multi-term signals + efficiency gate + fee shield keeps exact clause/DSL parity within DSL_MAX_DEPTH
    const denseRes = compileThesisDeterministic({
      thesis: 'Fade crowded HYPE funding and perp basis extremes in clean trends with 12% fee shield',
    });
    const denseParsed = parseRademaDSL(denseRes.dsl);
    expect(denseParsed.depth).toBeLessThanOrEqual(DSL_MAX_DEPTH);
    expect(denseRes.clauses.some((c) => c.label === 'Trend Efficiency Gate')).toBe(
      denseRes.dsl.includes('efficiency(18)'),
    );
    expect(denseRes.clauses.some((c) => c.label === 'Fee-Shield Hysteresis')).toBe(
      denseRes.dsl.includes('ntz('),
    );

    // Rejects empty and >400 char theses
    expect(() => compileThesisDeterministic({ thesis: '   ' })).toThrow(/empty/i);
    expect(() =>
      compileThesisDeterministic({ thesis: 'a'.repeat(THESIS_MAX_CHARS + 1) }),
    ).toThrow(/maximum length/i);
  });

  it('supports optional Tier 2 LLM compilation and falls back cleanly on invalid DSL or HTTP failure', async () => {
    const validFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      name: 'HYPE Basis Shield',
                      asset: 'HYPE',
                      formula: 'ntz(tanh(-0.75 * basis_z(24) - 0.5 * vwap_z(24)), 0.14)',
                      stopLossBps: 180,
                      cooldownBars: 5,
                      rationale: 'Fades HYPE perp basis and VWAP extensions with a 14% deadband.',
                      clauses: [
                        {
                          label: 'Basis & VWAP Fade',
                          dslFragment: '-0.75 * basis_z(24) - 0.5 * vwap_z(24)',
                          explanation: 'Contrarian entry on stretched basis and VWAP.',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const llmRes = await compileThesisToStrategy({
      thesis: 'Fade HYPE basis and VWAP with deadband',
      geminiApiKey: 'test-gemini-key',
      fetcher: validFetch,
    });
    expect(llmRes.tier).toBe('llm');
    expect(llmRes.dsl).toBe('ntz(tanh(-0.75 * basis_z(24) - 0.5 * vwap_z(24)), 0.14)');
    expect(llmRes.stopLossBps).toBe(180);
    expect(llmRes.cooldownBars).toBe(5);

    // Malicious / unparseable LLM response falls back seamlessly to deterministic Tier 1
    const badFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"formula":"eval(process.env)"}' }] } }],
        }),
        { status: 200 },
      );

    const fallbackRes = await compileThesisToStrategy({
      thesis: 'Fade crowded HYPE funding with fee shield',
      geminiApiKey: 'test-gemini-key',
      fetcher: badFetch,
    });
    expect(fallbackRes.tier).toBe('deterministic');
    expect(fallbackRes.dsl).toContain('funding_z(24)');
    expect(fallbackRes.dsl).toContain('ntz(');
  });
});

describe('Pre-Commit Quant Diagnostics (diagnostics.ts)', () => {
  it('computes 12x30m rolling rounds, filters out private user peers in originality radar, and grades 4-perturbation robustness', () => {
    const bundle = makePreviewBundle(PREVIEW_BARS);
    const ctx = createFeatureContext(bundle);

    const draftGenome: StrategyGenome = {
      id: 'DRAFT-USER-1',
      name: 'HYPE Steady Trend',
      description: 'Draft long trend strategy on HYPE',
      asset: 'HYPE',
      dsl: 'tanh(18 * ema(24) + 0.6)',
      stopLossBps: 250,
      cooldownBars: 3,
      origin: 'user',
      generation: 1,
      parentIds: [],
    };
    const draftSim = evaluateStrategy({
      ast: parseRademaDSL(draftGenome.dsl).ast,
      asset: draftGenome.asset,
      stopLossBps: draftGenome.stopLossBps,
      cooldownBars: draftGenome.cooldownBars,
      bundle,
      evalBars: PREVIEW_BARS,
      featureContext: ctx,
    });

    // Public Genesis peers
    const publicPeers = GENESIS_GENOMES.map((g) => ({
      genome: g,
      simulation: evaluateStrategy({
        ast: parseRademaDSL(g.dsl).ast,
        asset: g.asset,
        stopLossBps: g.stopLossBps,
        cooldownBars: g.cooldownBars,
        bundle,
        evalBars: PREVIEW_BARS,
        featureContext: ctx,
      }),
    }));

    // Inject an IDENTICAL private user peer (`origin: 'user'`) — MUST be ignored by originality radar!
    const leakedUserPeer = {
      genome: {
        ...draftGenome,
        id: 'SECRET-USER-COMMIT-99',
        name: 'Secret User Alpha',
        origin: 'user' as const,
      },
      simulation: draftSim,
    };

    const diag = runStrategyDiagnostics({
      genome: draftGenome,
      simulation: draftSim,
      bundle,
      publicPeers: [...publicPeers, leakedUserPeer],
      featureContext: ctx,
    });

    // 1. 12 x 30m Rolling Round Replay
    expect(diag.rollingRounds.totalRounds).toBe(12);
    expect(diag.rollingRounds.rounds).toHaveLength(12);
    expect(diag.rollingRounds.positiveRounds).toBeGreaterThanOrEqual(8);
    expect(diag.rollingRounds.winRatePct).toBeCloseTo(
      (diag.rollingRounds.positiveRounds / 12) * 100,
      9,
    );
    expect(diag.rollingRounds.bestRoundPct).toBeGreaterThanOrEqual(
      diag.rollingRounds.worstRoundPct,
    );

    // 2. Public-Pool MMC Originality Radar strictly ignores private user peer
    expect(diag.originality.peersCompared).toBe(GENESIS_GENOMES.length);
    expect(diag.originality.mostSimilarId).not.toBe('SECRET-USER-COMMIT-99');
    expect(diag.originality.mostSimilarName).not.toBe('Secret User Alpha');

    // 3. 4-Perturbation Overfit Stress Check
    expect(diag.robustness.totalChecks).toBe(4);
    expect(diag.robustness.checks.map((c) => c.id)).toEqual([
      'lookback_down',
      'lookback_up',
      'fee_stress_1_5x',
      'delay_plus_1',
    ]);
    // Steady uptrend draft should pass all 4 perturbations -> ROBUST
    expect(diag.robustness.passedCount).toBe(4);
    expect(diag.robustness.grade).toBe('ROBUST');

    // Cloning a public Genesis bot MUST trigger CROWDED originality warning
    const cloneDraft: StrategyGenome = {
      ...GENESIS_GENOMES[0]!,
      id: 'DRAFT-CLONE',
      name: 'Cloned Genesis',
      origin: 'user',
    };
    const cloneDiag = runStrategyDiagnostics({
      genome: cloneDraft,
      simulation: publicPeers[0]!.simulation,
      bundle,
      publicPeers,
      featureContext: ctx,
    });
    expect(cloneDiag.originality.maxAbsCorr).toBeCloseTo(1, 6);
    expect(cloneDiag.originality.originalityPct).toBeCloseTo(0, 6);
    expect(cloneDiag.originality.crowdingLevel).toBe('CROWDED');
    expect(cloneDiag.originality.mostSimilarId).toBe(GENESIS_GENOMES[0]!.id);

    // Always-short strategy on an uptrend fails all 4 perturbations -> FRAGILE
    const fragileDraft: StrategyGenome = {
      ...draftGenome,
      id: 'DRAFT-FRAGILE',
      dsl: '-1',
    };
    const fragileSim = evaluateStrategy({
      ast: parseRademaDSL(fragileDraft.dsl).ast,
      asset: fragileDraft.asset,
      stopLossBps: 0,
      cooldownBars: 0,
      bundle,
      evalBars: PREVIEW_BARS,
      featureContext: ctx,
    });
    const fragileDiag = runStrategyDiagnostics({
      genome: fragileDraft,
      simulation: fragileSim,
      bundle,
      publicPeers,
      featureContext: ctx,
    });
    expect(fragileDiag.robustness.passedCount).toBe(0);
    expect(fragileDiag.robustness.grade).toBe('FRAGILE');
  });
});
