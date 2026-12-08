import { describe, expect, it } from 'vitest';
import { encodePacked, keccak256 } from 'viem';
import {
  DSL_MAX_BYTES,
  DSL_MAX_DEPTH,
  DSL_MAX_LITERAL,
  DSL_MAX_LOOKBACK,
  DSL_MAX_NODES,
  DSL_MIN_LOOKBACK,
  DslParseError,
  parseRademaDSL,
} from '../src/dsl/parser.js';
import { canonicalPrint, computeCommitmentHash } from '../src/dsl/printer.js';
import { GENESIS_GENOMES } from '../src/dsl/genesis.js';
import { alignCandlesAndFunding, BAR_MS, WARMUP_BARS } from '../src/market/hypercore.js';
import { createFeatureContext } from '../src/eval/features.js';
import type { AlignedMarketBundle, AstNode, AssetSymbol } from '../src/types.js';

function collectFeatures(node: AstNode, acc: Set<string>): void {
  switch (node.kind) {
    case 'num':
      return;
    case 'neg':
    case 'fn1':
      collectFeatures(node.arg, acc);
      return;
    case 'bin':
      collectFeatures(node.left, acc);
      collectFeatures(node.right, acc);
      return;
    case 'fn2':
      collectFeatures(node.a, acc);
      collectFeatures(node.b, acc);
      return;
    case 'clip':
      collectFeatures(node.x, acc);
      collectFeatures(node.lo, acc);
      collectFeatures(node.hi, acc);
      return;
    case 'if_gt':
      collectFeatures(node.a, acc);
      collectFeatures(node.b, acc);
      collectFeatures(node.thenBranch, acc);
      collectFeatures(node.elseBranch, acc);
      return;
    case 'funding':
      acc.add('funding');
      return;
    case 'basis':
      acc.add('basis');
      return;
    case 'feat1n':
      acc.add(node.fn);
      return;
    case 'beta_spread':
      acc.add('beta_spread');
      return;
    case 'lead_ret':
      acc.add('lead_ret');
      return;
    case 'ntz':
      collectFeatures(node.x, acc);
      return;
  }
}

describe('RademaDSL constants', () => {
  it('exports the exact safety limit constants', () => {
    expect(DSL_MAX_BYTES).toBe(1024);
    expect(DSL_MAX_DEPTH).toBe(8);
    expect(DSL_MAX_NODES).toBe(64);
    expect(DSL_MIN_LOOKBACK).toBe(2);
    expect(DSL_MAX_LOOKBACK).toBe(288);
    expect(DSL_MAX_LITERAL).toBe(1e6);
  });
});

describe('GENESIS_GENOMES', () => {
  it('contains all 10 verified Genesis seed genomes with exact metadata', () => {
    expect(GENESIS_GENOMES).toHaveLength(10);

    const expected: Array<{
      id: string;
      asset: AssetSymbol;
      stopLossBps: number;
      cooldownBars: number;
    }> = [
      { id: 'GEN-001', asset: 'HYPE', stopLossBps: 200, cooldownBars: 4 },
      { id: 'GEN-002', asset: 'HYPE', stopLossBps: 225, cooldownBars: 3 },
      { id: 'GEN-003', asset: 'BTC', stopLossBps: 175, cooldownBars: 6 },
      { id: 'GEN-004', asset: 'HYPE', stopLossBps: 225, cooldownBars: 4 },
      { id: 'GEN-005', asset: 'SOL', stopLossBps: 250, cooldownBars: 5 },
      { id: 'GEN-006', asset: 'ETH', stopLossBps: 150, cooldownBars: 3 },
      { id: 'GEN-007', asset: 'NVDA', stopLossBps: 200, cooldownBars: 4 },
      { id: 'GEN-008', asset: 'TSLA', stopLossBps: 250, cooldownBars: 4 },
      { id: 'GEN-009', asset: 'SP500', stopLossBps: 150, cooldownBars: 5 },
      { id: 'GEN-010', asset: 'OIL', stopLossBps: 225, cooldownBars: 4 },
    ];

    for (let i = 0; i < expected.length; i += 1) {
      const genome = GENESIS_GENOMES[i]!;
      const exp = expected[i]!;
      expect(genome.id).toBe(exp.id);
      expect(genome.asset).toBe(exp.asset);
      expect(genome.stopLossBps).toBe(exp.stopLossBps);
      expect(genome.cooldownBars).toBe(exp.cooldownBars);
      expect(genome.origin).toBe('genesis');
      expect(genome.generation).toBe(0);
      expect(genome.parentIds).toEqual([]);
      expect(genome.name.length).toBeGreaterThan(0);
      expect(genome.description.length).toBeGreaterThan(0);
    }
  });

  it('parses all 6 Genesis genomes within safety bounds and round-trips idempotently', () => {
    const usedFeatures = new Set<string>();

    for (const genome of GENESIS_GENOMES) {
      const parsed1 = parseRademaDSL(genome.dsl);
      expect(parsed1.ast.kind).toBe('ntz');
      expect(parsed1.depth).toBeGreaterThanOrEqual(1);
      expect(parsed1.depth).toBeLessThanOrEqual(DSL_MAX_DEPTH);
      expect(parsed1.nodes).toBeGreaterThanOrEqual(1);
      expect(parsed1.nodes).toBeLessThanOrEqual(DSL_MAX_NODES);

      collectFeatures(parsed1.ast, usedFeatures);

      const printed1 = canonicalPrint(parsed1.ast);
      expect(printed1).toBe(genome.dsl);

      const parsed2 = parseRademaDSL(printed1);
      expect(parsed2.ast).toEqual(parsed1.ast);
      expect(parsed2.nodes).toBe(parsed1.nodes);
      expect(parsed2.depth).toBe(parsed1.depth);

      const printed2 = canonicalPrint(parsed2.ast);
      expect(printed2).toBe(printed1);
    }

    // All 11 built-in HyperCore features must be exercised across the 6 Genesis genomes
    const all11Features = [
      'ret',
      'ema',
      'zscore',
      'vol',
      'volume_z',
      'hl_range',
      'pressure',
      'funding',
      'funding_z',
      'funding_delta',
      'beta_spread',
    ];
    for (const feat of all11Features) {
      expect(usedFeatures.has(feat)).toBe(true);
    }
  });
});

describe('parseRademaDSL & canonicalPrint grammar and round-trip', () => {
  it('preserves exact operator precedence and associativity across round-trips', () => {
    const expressions = [
      'ret(6) + ema(12) * 2',
      '(ret(6) + ema(12)) * 2',
      'ret(6) - ema(12) - zscore(24)',
      'ret(6) - (ema(12) - zscore(24))',
      'ret(6) / vol(12) / 2',
      'ret(6) / (vol(12) / 2)',
      'ret(6) + (ema(12) + zscore(24))',
      'ret(6) * (ema(12) * zscore(24))',
      '-ret(12)',
      '-(ret(6) + ema(6))',
      '-(ret(6) * ema(6))',
      '-(-0.85)',
      'ret(6) - -0.5',
      'min(abs(ret(2)), max(sign(ema(288)), funding()))',
      'clip(beta_spread(HYPE, 2) + beta_spread(ETH, 288) - beta_spread(SOL, 12), -1, 1)',
      'if_gt(funding_z(24), 0, 1e6, -1e6)',
    ];

    for (const src of expressions) {
      const p1 = parseRademaDSL(src);
      const s1 = canonicalPrint(p1.ast);
      const p2 = parseRademaDSL(s1);
      const s2 = canonicalPrint(p2.ast);
      expect(p2.ast).toEqual(p1.ast);
      expect(s2).toBe(s1);
    }
  });

  it('normalizes unary plus, extra whitespace, trailing zeros, and negative zero', () => {
    expect(canonicalPrint(parseRademaDSL('  +1.500000  ').ast)).toBe('1.5');
    expect(canonicalPrint(parseRademaDSL('24.000').ast)).toBe('24');
    expect(canonicalPrint(parseRademaDSL('0.1234567').ast)).toBe('0.123457');
    expect(canonicalPrint(parseRademaDSL('-0').ast)).toBe('0');
    expect(canonicalPrint(parseRademaDSL('-0.0').ast)).toBe('0');
    expect(canonicalPrint(parseRademaDSL('-(0)').ast)).toBe('0');
    expect(canonicalPrint(parseRademaDSL('-0.0000001').ast)).toBe('0');
    expect(canonicalPrint({ kind: 'num', value: -0 })).toBe('0');
    expect(canonicalPrint({ kind: 'neg', arg: { kind: 'num', value: 0 } })).toBe('0');
  });

  it('H3: normalizes sub-micro numeric literals at parse time so raw AST and canonical AST evaluate identically', () => {
    const evalStartMs = Date.UTC(2026, 5, 1, 12, 0, 0, 0);
    const evalEndMs = evalStartMs + 5 * BAR_MS;
    const rawCandles = Array.from({ length: WARMUP_BARS + 5 }, (_, i) => {
      const t = evalStartMs - WARMUP_BARS * BAR_MS + i * BAR_MS;
      return { t, T: t + BAR_MS - 1, o: 100, h: 101, l: 99, c: 100, v: 100 };
    });
    const aligned = alignCandlesAndFunding({
      asset: 'HYPE',
      rawCandles,
      rawFunding: [],
      evalStartMs,
      evalEndMs,
      cutoffMs: evalEndMs,
    });
    const bundle: AlignedMarketBundle = {
      fetchedAtMs: evalEndMs,
      cutoffMs: evalEndMs,
      evalStartMs,
      evalEndMs,
      series: {
        HYPE: aligned,
        BTC: aligned,
        ETH: aligned,
        SOL: aligned,
        NVDA: aligned,
        TSLA: aligned,
        SP500: aligned,
        OIL: aligned,
      },
    };
    const ctx = createFeatureContext(bundle);

    const cases = [
      { expr: 'if_gt(1e-7, 0, 1, -1)', expectedValue: -1, expectedCanonical: 'if_gt(0, 0, 1, -1)' },
      { expr: 'sign(1e-7)', expectedValue: 0, expectedCanonical: 'sign(0)' },
      { expr: '1 / 1e-7', expectedValue: 0, expectedCanonical: '1 / 0' },
      { expr: '--1e-7', expectedValue: 0, expectedCanonical: '0' },
      { expr: '-(-1e-7)', expectedValue: 0, expectedCanonical: '0' },
    ];

    for (const tc of cases) {
      const rawParsed = parseRademaDSL(tc.expr);
      const canonical = canonicalPrint(rawParsed.ast);
      const reparsed = parseRademaDSL(canonical);

      expect(canonical).toBe(tc.expectedCanonical);
      expect(reparsed.ast).toEqual(rawParsed.ast);

      const rawEval = ctx.evalAstAt(rawParsed.ast, 'HYPE', WARMUP_BARS);
      const canonEval = ctx.evalAstAt(reparsed.ast, 'HYPE', WARMUP_BARS);
      expect(rawEval).toBe(tc.expectedValue);
      expect(canonEval).toBe(rawEval);
    }
  });

  it('accepts exact boundary limits (1024 bytes, depth 8, 64 nodes, lookback 2 & 288, literal 1e6)', () => {
    // Exactly 1024 bytes
    const core = 'ret(2) + ret(288)';
    const padded = ' '.repeat(DSL_MAX_BYTES - core.length) + core;
    expect(new TextEncoder().encode(padded).byteLength).toBe(1024);
    expect(parseRademaDSL(padded).nodes).toBe(3);

    // Exactly depth 8: 7 nested tanh around ret(6)
    const depth8 = 'tanh('.repeat(7) + 'ret(6)' + ')'.repeat(7);
    const parsedDepth8 = parseRademaDSL(depth8);
    expect(parsedDepth8.depth).toBe(8);
    expect(parsedDepth8.nodes).toBe(8);

    // Exactly 64 nodes with balanced tree (depth 7 <= 8):
    // block8 = 8 leaves + 7 ops = 15 nodes (depth 4)
    // block16 = 31 nodes (depth 5), block32 = 63 nodes (depth 6), tanh(block32) = 64 nodes (depth 7)
    const block8 = '((1 + 1) + (1 + 1)) + ((1 + 1) + (1 + 1))';
    const block16 = `(${block8}) + (${block8})`;
    const nodes64 = `tanh((${block16}) + (${block16}))`;
    const parsedNodes64 = parseRademaDSL(nodes64);
    expect(parsedNodes64.nodes).toBe(64);
    expect(parsedNodes64.depth).toBe(7);

    // Literal +/- 1e6
    expect(parseRademaDSL('1000000').ast).toEqual({ kind: 'num', value: 1e6 });
    expect(parseRademaDSL('-1000000').ast).toEqual({ kind: 'num', value: -1e6 });
  });
});

describe('parseRademaDSL hard safety rejections', () => {
  it('rejects inputs exceeding 1024 bytes (ASCII and multi-byte UTF-8)', () => {
    const asciiTooLong = ' '.repeat(1020) + 'ret(6)';
    expect(new TextEncoder().encode(asciiTooLong).byteLength).toBe(1026);
    expect(() => parseRademaDSL(asciiTooLong)).toThrow(DslParseError);

    // Multi-byte chars: 400 x 3-byte chars = 1200 bytes > 1024 even though .length = 400
    const utf8TooLong = '\u2014'.repeat(400);
    expect(utf8TooLong.length).toBe(400);
    expect(new TextEncoder().encode(utf8TooLong).byteLength).toBe(1200);
    expect(() => parseRademaDSL(utf8TooLong)).toThrow(DslParseError);
  });

  it('rejects compact DSL whose canonical printed form exceeds 1024 bytes', () => {
    const leaf = 'beta_spread(HYPE,288)';
    const g4 = `if_gt(${leaf},${leaf},${leaf},${leaf})`;
    const g13 = `if_gt(${g4},${g4},${g4},${leaf})`;
    // 13 if_gt + 40 beta_spread leaves = 53 nodes (<= 64), depth 4 (<= 8)
    // Raw compact: 970 bytes (<= 1024); canonical printed with spaces: 1049 bytes (> 1024)
    const compact = `if_gt(${g13},${g13},${g13},${leaf})`;
    const rawBytes = new TextEncoder().encode(compact).byteLength;
    expect(rawBytes).toBeLessThanOrEqual(DSL_MAX_BYTES);
    expect(() => parseRademaDSL(compact)).toThrow(DslParseError);
    expect(() => parseRademaDSL(compact)).toThrow(/Canonical DSL exceeds maximum size/);
  });

  it('rejects AST depth > 8', () => {
    const depth9 = 'tanh('.repeat(8) + 'ret(6)' + ')'.repeat(8);
    expect(() => parseRademaDSL(depth9)).toThrow(DslParseError);

    const deepNeg = '-'.repeat(9) + 'ret(6)';
    expect(() => parseRademaDSL(deepNeg)).toThrow(DslParseError);
  });

  it('rejects AST node count > 64', () => {
    // 1 (if_gt) + 15 + 15 + 15 + (15 + 4) = 65 nodes with depth 6 <= 8
    const block8 = '((1 + 1) + (1 + 1)) + ((1 + 1) + (1 + 1))';
    const over64 = `if_gt(${block8}, ${block8}, ${block8}, (${block8}) + (1 + 1))`;
    expect(() => parseRademaDSL(over64)).toThrow(DslParseError);
  });

  it('rejects non-integer and out-of-range lookbacks', () => {
    const invalidLookbacks = [
      'ret(0)',
      'ret(1)',
      'ret(289)',
      'ret(-5)',
      'ret(12.5)',
      'ret(12.0)',
      'ret(1e2)',
      'zscore(2 + 2)',
      'beta_spread(BTC, 1)',
      'beta_spread(BTC, 289)',
      'beta_spread(BTC, 12.5)',
    ];
    for (const src of invalidLookbacks) {
      expect(() => parseRademaDSL(src)).toThrow(DslParseError);
    }
  });

  it('rejects unknown identifiers, forbidden features, and invalid assets', () => {
    const forbidden = [
      'eval(1)',
      'process',
      'process.exit(0)',
      'imbalance(6)',
      'oi_delta(6)',
      'basis(6)',
      'Function(1)',
      '__proto__',
      'beta_spread(DOGE, 24)',
      'beta_spread(btc, 24)',
      'beta_spread(123, 24)',
      'BTC',
    ];
    for (const src of forbidden) {
      expect(() => parseRademaDSL(src)).toThrow(DslParseError);
    }
  });

  it('rejects literal overflow, wrong arity, and malformed syntax', () => {
    const malformed = [
      '',
      '   \t\n ',
      '1000001',
      '-1000001',
      '1e7',
      '1e309',
      'ret(6) 12',
      'ret(6) +',
      '(ret(6) + 1',
      'ret(6))',
      'funding(1)',
      'ret()',
      'ret(6, 12)',
      'tanh()',
      'tanh(1, 2)',
      'min(1)',
      'min(1, 2, 3)',
      'clip(1, 2)',
      'if_gt(1, 2, 3)',
      'min(1, 2,)',
      '1.2.3',
      '12.',
      '1e',
      '1e+',
      'ret(6); 1',
      'ret(6) & 1',
    ];
    for (const src of malformed) {
      expect(() => parseRademaDSL(src)).toThrow(DslParseError);
    }
  });
});

describe('computeCommitmentHash', () => {
  const baseSalt =
    '0x1111111111111111111111111111111111111111111111111111111111111111' as const;
  const baseParams = {
    canonicalDSL: 'tanh(-0.85 * funding_z(24) - 0.55 * zscore(24) - 0.3 * funding())',
    asset: 'HYPE' as AssetSymbol,
    stopLossBps: 300,
    cooldownBars: 4,
    salt: baseSalt,
  };

  it('matches viem keccak256(encodePacked(...)) deterministically', () => {
    const hash1 = computeCommitmentHash(baseParams);
    const hash2 = computeCommitmentHash({ ...baseParams });
    const expected = keccak256(
      encodePacked(
        ['string', 'string', 'uint16', 'uint16', 'bytes32'],
        [
          baseParams.canonicalDSL,
          baseParams.asset,
          baseParams.stopLossBps,
          baseParams.cooldownBars,
          baseParams.salt,
        ],
      ),
    );

    expect(hash1).toBe(expected);
    expect(hash2).toBe(hash1);
    expect(hash1).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('changes when any field changes', () => {
    const base = computeCommitmentHash(baseParams);

    expect(
      computeCommitmentHash({ ...baseParams, canonicalDSL: 'tanh(ret(12))' }),
    ).not.toBe(base);
    expect(computeCommitmentHash({ ...baseParams, asset: 'BTC' })).not.toBe(base);
    expect(computeCommitmentHash({ ...baseParams, stopLossBps: 301 })).not.toBe(base);
    expect(computeCommitmentHash({ ...baseParams, cooldownBars: 5 })).not.toBe(base);
    expect(
      computeCommitmentHash({
        ...baseParams,
        salt: '0x2222222222222222222222222222222222222222222222222222222222222222',
      }),
    ).not.toBe(base);
  });

  it('validates stopLossBps, cooldownBars, and 32-byte hex salt bounds', () => {
    // Valid extremes
    expect(() =>
      computeCommitmentHash({ ...baseParams, stopLossBps: 0, cooldownBars: 0 }),
    ).not.toThrow();
    expect(() =>
      computeCommitmentHash({ ...baseParams, stopLossBps: 10000, cooldownBars: 1000 }),
    ).not.toThrow();

    // Invalid stopLossBps
    expect(() => computeCommitmentHash({ ...baseParams, stopLossBps: -1 })).toThrow();
    expect(() => computeCommitmentHash({ ...baseParams, stopLossBps: 10001 })).toThrow();
    expect(() => computeCommitmentHash({ ...baseParams, stopLossBps: 250.5 })).toThrow();

    // Invalid cooldownBars
    expect(() => computeCommitmentHash({ ...baseParams, cooldownBars: -1 })).toThrow();
    expect(() => computeCommitmentHash({ ...baseParams, cooldownBars: 1001 })).toThrow();
    expect(() => computeCommitmentHash({ ...baseParams, cooldownBars: 2.5 })).toThrow();

    // Invalid salt
    expect(() =>
      computeCommitmentHash({ ...baseParams, salt: '0x1234' }),
    ).toThrow();
    expect(() =>
      computeCommitmentHash({
        ...baseParams,
        salt: '0xgggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggg',
      }),
    ).toThrow();
  });
});

describe('Perp-Microstructure DSL v2 grammar, canonical round-trip, and validation', () => {
  it('parses and canonically round-trips all 7 DSL v2 primitives', () => {
    const expressions = [
      'basis()',
      'basis_z(24)',
      'efficiency(18)',
      'vwap_z(24)',
      'wick_skew(6)',
      'lead_ret(BTC, 5)',
      'lead_ret(HYPE, 2)',
      'lead_ret(ETH, 288)',
      'ntz(tanh(-0.8 * funding_z(24) - 0.3 * basis()), 0.12)',
      'ntz(tanh(if_gt(efficiency(18), 0.35, 25 * lead_ret(BTC, 6) + 1.2 * wick_skew(6), -0.7 * vwap_z(24))), 0.01)',
      'ntz(clip(basis_z(12), -1, 1), 0.5)',
    ];

    for (const src of expressions) {
      const p1 = parseRademaDSL(src);
      const s1 = canonicalPrint(p1.ast);
      const p2 = parseRademaDSL(s1);
      const s2 = canonicalPrint(p2.ast);
      expect(p2.ast).toEqual(p1.ast);
      expect(s2).toBe(s1);
      expect(s1).toBe(src);
    }

    // Trailing zero normalization on ntz delta
    expect(canonicalPrint(parseRademaDSL('ntz(tanh(ret(6)), 0.50)').ast)).toBe(
      'ntz(tanh(ret(6)), 0.5)',
    );
  });

  it('rejects invalid DSL v2 arguments, non-literal/out-of-range ntz delta, and invalid assets', () => {
    const invalid = [
      'basis(1)',
      'basis(6)',
      'basis_z(1)',
      'basis_z(289)',
      'efficiency(1)',
      'efficiency(289)',
      'vwap_z(0)',
      'vwap_z(12.5)',
      'wick_skew(1)',
      'wick_skew(300)',
      'lead_ret(DOGE, 5)',
      'lead_ret(btc, 5)',
      'lead_ret(BTC, 1)',
      'lead_ret(BTC, 289)',
      'lead_ret(BTC, 5.5)',
      'ntz(ret(6), 0.009)',
      'ntz(ret(6), 0.51)',
      'ntz(ret(6), 0)',
      'ntz(ret(6), -0.12)',
      'ntz(ret(6), 0.1 + 0.02)',
      'ntz(ret(6), vol(12))',
      'ntz(ret(6))',
      'ntz(ret(6), 0.12, 1)',
    ];

    for (const src of invalid) {
      expect(() => parseRademaDSL(src)).toThrow(DslParseError);
    }
  });
});
