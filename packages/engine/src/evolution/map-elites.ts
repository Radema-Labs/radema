import {
  ASSETS,
  type AssetSymbol,
  type AstNode,
  type BinaryFn,
  type BinaryOp,
  type Feature1N,
  type MapElitesArchive,
  type MapElitesCell,
  type MutationCandidate,
  type ScoredStrategy,
  type StrategyGenome,
  type UnaryFn,
} from '../types.js';
import {
  DSL_MAX_DEPTH,
  DSL_MAX_LOOKBACK,
  DSL_MAX_NODES,
  DSL_MIN_LOOKBACK,
  DSL_NTZ_MAX_DELTA,
  DSL_NTZ_MIN_DELTA,
  parseRademaDSL,
} from '../dsl/parser.js';
import { canonicalPrint } from '../dsl/printer.js';
import { GENESIS_GENOMES } from '../dsl/genesis.js';

export type SymbolicMutationOp =
  | 'subtree_crossover'
  | 'lookback_perturb'
  | 'const_jitter'
  | 'op_swap'
  | 'regime_gate_wrap';

const BINARY_OPS: readonly BinaryOp[] = ['+', '-', '*', '/'];
const UNARY_FNS: readonly UnaryFn[] = ['tanh', 'abs', 'sign'];
const BINARY_FNS: readonly BinaryFn[] = ['min', 'max'];

const FEATURE_FAMILIES: readonly (readonly Feature1N[])[] = [
  ['ret', 'ema', 'zscore', 'vwap_z'],
  ['vol', 'hl_range', 'efficiency'],
  ['funding_z', 'funding_delta', 'basis_z'],
  ['pressure', 'volume_z', 'wick_skew'],
];

const OP_LABELS: Record<SymbolicMutationOp, string> = {
  subtree_crossover: 'Crossover',
  lookback_perturb: 'Lookback',
  const_jitter: 'Param',
  op_swap: 'OpSwap',
  regime_gate_wrap: 'RegimeGate',
};

const STOP_LOSS_MIN = 50;
const STOP_LOSS_MAX = 1500;
const COOLDOWN_MIN = 0;
const COOLDOWN_MAX = 24;
const CONST_JITTER_MIN = -100;
const CONST_JITTER_MAX = 100;
const MAX_MUTATION_RETRIES = 12;

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickRandom<T>(items: readonly T[], rng: () => number): T {
  const idx = Math.min(items.length - 1, Math.floor(rng() * items.length));
  return items[idx]!;
}

export function createEmptyMapElitesArchive(): MapElitesArchive {
  return {
    gridSize: 4,
    cells: {},
  };
}

export function computeTurnoverBin(meanPerBarTurnover: number): number {
  if (!Number.isFinite(meanPerBarTurnover) || meanPerBarTurnover < 0.05) {
    return 0;
  }
  if (meanPerBarTurnover < 0.15) {
    return 1;
  }
  if (meanPerBarTurnover < 0.35) {
    return 2;
  }
  return 3;
}

export function computeVolatilityBin(returnStd: number): number {
  if (!Number.isFinite(returnStd) || returnStd < 0.001) {
    return 0;
  }
  if (returnStd < 0.0025) {
    return 1;
  }
  if (returnStd < 0.005) {
    return 2;
  }
  return 3;
}

export function computeMapElitesFitness(scored: ScoredStrategy): number {
  if (scored.passedGate) {
    return Number.isFinite(scored.qualityScore) ? scored.qualityScore : 0;
  }
  const sharpe = Number.isFinite(scored.epochSharpe) ? scored.epochSharpe : 0;
  return 0.01 * clamp(sharpe, -5, 5);
}

export function updateMapElitesArchive(
  archive: MapElitesArchive,
  scored: readonly ScoredStrategy[],
): MapElitesArchive {
  const nextCells: Record<string, MapElitesCell> = { ...archive.cells };
  const nowMs = Date.now();

  for (const item of scored) {
    const evalBars = Math.max(1, item.simulation.returns.length);
    const meanTurnover = item.simulation.totalTurnover / evalBars;
    const turnoverBin = computeTurnoverBin(meanTurnover);
    const volBin = computeVolatilityBin(item.returnStd);
    const fitness = computeMapElitesFitness(item);
    const key = `${turnoverBin}:${volBin}`;
    const incumbent = nextCells[key];

    if (!incumbent || fitness > incumbent.fitness) {
      nextCells[key] = {
        turnoverBin,
        volBin,
        strategyId: item.genome.id,
        genome: item.genome,
        fitness,
        qualityScore: item.qualityScore,
        netReturnPct: item.simulation.netReturnPct,
        updatedAtMs: nowMs,
      };
    }
  }

  return {
    gridSize: 4,
    cells: nextCells,
  };
}

function cloneAst(node: AstNode): AstNode {
  switch (node.kind) {
    case 'num':
      return { kind: 'num', value: node.value };
    case 'funding':
      return { kind: 'funding' };
    case 'basis':
      return { kind: 'basis' };
    case 'feat1n':
      return { kind: 'feat1n', fn: node.fn, n: node.n };
    case 'beta_spread':
      return { kind: 'beta_spread', refAsset: node.refAsset, n: node.n };
    case 'lead_ret':
      return { kind: 'lead_ret', refAsset: node.refAsset, n: node.n };
    case 'ntz':
      return { kind: 'ntz', x: cloneAst(node.x), delta: node.delta };
    case 'neg':
      return { kind: 'neg', arg: cloneAst(node.arg) };
    case 'fn1':
      return { kind: 'fn1', fn: node.fn, arg: cloneAst(node.arg) };
    case 'bin':
      return { kind: 'bin', op: node.op, left: cloneAst(node.left), right: cloneAst(node.right) };
    case 'fn2':
      return { kind: 'fn2', fn: node.fn, a: cloneAst(node.a), b: cloneAst(node.b) };
    case 'clip':
      return {
        kind: 'clip',
        x: cloneAst(node.x),
        lo: cloneAst(node.lo),
        hi: cloneAst(node.hi),
      };
    case 'if_gt':
      return {
        kind: 'if_gt',
        a: cloneAst(node.a),
        b: cloneAst(node.b),
        thenBranch: cloneAst(node.thenBranch),
        elseBranch: cloneAst(node.elseBranch),
      };
  }
}

interface NodeSlot {
  node: AstNode;
  depthFromRoot: number;
  subtreeDepth: number;
  subtreeNodes: number;
  replace: (next: AstNode) => void;
}

function collectNodeSlots(root: AstNode): {
  slots: NodeSlot[];
  getRoot: () => AstNode;
} {
  let currentRoot = root;
  const slots: NodeSlot[] = [];

  function visit(node: AstNode, depthFromRoot: number, replace: (next: AstNode) => void): {
    depth: number;
    nodes: number;
  } {
    let subDepth = 1;
    let subNodes = 1;

    switch (node.kind) {
      case 'num':
      case 'funding':
      case 'basis':
      case 'feat1n':
      case 'beta_spread':
      case 'lead_ret':
        break;
      case 'ntz': {
        const c = visit(node.x, depthFromRoot + 1, (n) => {
          node.x = n;
        });
        subDepth = 1 + c.depth;
        subNodes = 1 + c.nodes;
        break;
      }
      case 'neg':
      case 'fn1': {
        const c = visit(node.arg, depthFromRoot + 1, (n) => {
          node.arg = n;
        });
        subDepth = 1 + c.depth;
        subNodes = 1 + c.nodes;
        break;
      }
      case 'bin': {
        const l = visit(node.left, depthFromRoot + 1, (n) => {
          node.left = n;
        });
        const r = visit(node.right, depthFromRoot + 1, (n) => {
          node.right = n;
        });
        subDepth = 1 + Math.max(l.depth, r.depth);
        subNodes = 1 + l.nodes + r.nodes;
        break;
      }
      case 'fn2': {
        const a = visit(node.a, depthFromRoot + 1, (n) => {
          node.a = n;
        });
        const b = visit(node.b, depthFromRoot + 1, (n) => {
          node.b = n;
        });
        subDepth = 1 + Math.max(a.depth, b.depth);
        subNodes = 1 + a.nodes + b.nodes;
        break;
      }
      case 'clip': {
        const x = visit(node.x, depthFromRoot + 1, (n) => {
          node.x = n;
        });
        const lo = visit(node.lo, depthFromRoot + 1, (n) => {
          node.lo = n;
        });
        const hi = visit(node.hi, depthFromRoot + 1, (n) => {
          node.hi = n;
        });
        subDepth = 1 + Math.max(x.depth, lo.depth, hi.depth);
        subNodes = 1 + x.nodes + lo.nodes + hi.nodes;
        break;
      }
      case 'if_gt': {
        const a = visit(node.a, depthFromRoot + 1, (n) => {
          node.a = n;
        });
        const b = visit(node.b, depthFromRoot + 1, (n) => {
          node.b = n;
        });
        const th = visit(node.thenBranch, depthFromRoot + 1, (n) => {
          node.thenBranch = n;
        });
        const el = visit(node.elseBranch, depthFromRoot + 1, (n) => {
          node.elseBranch = n;
        });
        subDepth = 1 + Math.max(a.depth, b.depth, th.depth, el.depth);
        subNodes = 1 + a.nodes + b.nodes + th.nodes + el.nodes;
        break;
      }
    }

    slots.push({
      node,
      depthFromRoot,
      subtreeDepth: subDepth,
      subtreeNodes: subNodes,
      replace,
    });
    return { depth: subDepth, nodes: subNodes };
  }

  visit(currentRoot, 0, (next) => {
    currentRoot = next;
  });

  return { slots, getRoot: () => currentRoot };
}

function selectWeightedOp(rng: () => number): SymbolicMutationOp {
  const r = rng();
  if (r < 0.3) return 'subtree_crossover';
  if (r < 0.55) return 'lookback_perturb';
  if (r < 0.75) return 'const_jitter';
  if (r < 0.9) return 'op_swap';
  return 'regime_gate_wrap';
}

function swapFeature1N(current: Feature1N, rng: () => number): Feature1N {
  for (const family of FEATURE_FAMILIES) {
    if (family.includes(current)) {
      const alts = family.filter((f) => f !== current);
      if (alts.length > 0) {
        return pickRandom(alts, rng);
      }
    }
  }
  return current === 'ret' ? 'ema' : 'ret';
}

function applyMutationOp(
  op: SymbolicMutationOp,
  astA: AstNode,
  astB: AstNode,
  asset: AssetSymbol,
  rng: () => number,
): { ast: AstNode; detail: string } | null {
  const clonedA = cloneAst(astA);
  const { slots: slotsA, getRoot } = collectNodeSlots(clonedA);
  const totalNodesA = slotsA.length > 0 ? slotsA[slotsA.length - 1]!.subtreeNodes : 1;

  switch (op) {
    case 'subtree_crossover': {
      const { slots: slotsB } = collectNodeSlots(cloneAst(astB));
      const targetCandidates = slotsA.filter((s) => s.depthFromRoot > 0);
      const targetPool = targetCandidates.length > 0 ? targetCandidates : slotsA;
      const target = pickRandom(targetPool, rng);

      const donorCandidates = slotsB.filter(
        (d) =>
          target.depthFromRoot + d.subtreeDepth <= DSL_MAX_DEPTH &&
          totalNodesA - target.subtreeNodes + d.subtreeNodes <= DSL_MAX_NODES,
      );
      if (donorCandidates.length === 0) {
        return null;
      }
      const donor = pickRandom(donorCandidates, rng);
      const before = canonicalPrint(target.node);
      const replacement = cloneAst(donor.node);
      target.replace(replacement);
      return {
        ast: getRoot(),
        detail: `grafted subtree ${canonicalPrint(replacement)} over ${before}`,
      };
    }

    case 'lookback_perturb': {
      const lookbackSlots = slotsA.filter(
        (s) => s.node.kind === 'feat1n' || s.node.kind === 'beta_spread' || s.node.kind === 'lead_ret',
      );
      if (lookbackSlots.length === 0) {
        return null;
      }
      const slot = pickRandom(lookbackSlots, rng);
      const node = slot.node;
      if (node.kind !== 'feat1n' && node.kind !== 'beta_spread' && node.kind !== 'lead_ret') {
        return null;
      }
      const oldN = node.n;
      const factor = 0.65 + rng() * 0.8; // [0.65, 1.45]
      let newN = clamp(Math.round(oldN * factor), DSL_MIN_LOOKBACK, DSL_MAX_LOOKBACK);
      if (newN === oldN) {
        const step = rng() < 0.5 ? -2 : 2;
        newN = clamp(oldN + step, DSL_MIN_LOOKBACK, DSL_MAX_LOOKBACK);
        if (newN === oldN) {
          newN = oldN === DSL_MIN_LOOKBACK ? DSL_MIN_LOOKBACK + 2 : DSL_MAX_LOOKBACK - 2;
        }
      }
      node.n = newN;
      const fnLabel =
        node.kind === 'feat1n'
          ? node.fn
          : `${node.kind}(${node.refAsset})`;
      return {
        ast: getRoot(),
        detail: `perturbed ${fnLabel} lookback ${oldN} -> ${newN}`,
      };
    }

    case 'const_jitter': {
      const numSlots = slotsA.filter((s) => s.node.kind === 'num' || s.node.kind === 'ntz');
      if (numSlots.length === 0) {
        return null;
      }
      const slot = pickRandom(numSlots, rng);
      const node = slot.node;
      if (node.kind === 'ntz') {
        const oldDelta = node.delta;
        const deltaShift = (rng() * 2 - 1) * 0.08;
        let nextDelta = clamp(
          Math.round((oldDelta + deltaShift) * 100) / 100,
          DSL_NTZ_MIN_DELTA,
          DSL_NTZ_MAX_DELTA,
        );
        if (nextDelta === oldDelta) {
          nextDelta = oldDelta >= 0.25 ? Math.max(DSL_NTZ_MIN_DELTA, oldDelta - 0.04) : Math.min(DSL_NTZ_MAX_DELTA, oldDelta + 0.04);
        }
        node.delta = nextDelta;
        return {
          ast: getRoot(),
          detail: `jittered ntz deadband ${oldDelta} -> ${node.delta}`,
        };
      }
      if (node.kind !== 'num') {
        return null;
      }
      const oldVal = node.value;
      const delta = (rng() * 2 - 1) * 0.35; // [-35%, +35%]
      let rawNext =
        Math.abs(oldVal) < 0.05 ? oldVal + (rng() * 2 - 1) * 0.4 : oldVal * (1 + delta);
      rawNext = clamp(Math.round(rawNext * 1e4) / 1e4, CONST_JITTER_MIN, CONST_JITTER_MAX);
      if (!Number.isFinite(rawNext) || rawNext === oldVal) {
        rawNext = clamp(
          Math.round((oldVal + (oldVal >= 0 ? -0.15 : 0.15)) * 1e4) / 1e4,
          CONST_JITTER_MIN,
          CONST_JITTER_MAX,
        );
      }
      node.value = rawNext === 0 ? 0 : rawNext;
      return {
        ast: getRoot(),
        detail: `jittered constant ${oldVal} -> ${node.value}`,
      };
    }

    case 'op_swap': {
      const swappable = slotsA.filter(
        (s) =>
          s.node.kind === 'bin' ||
          s.node.kind === 'fn1' ||
          s.node.kind === 'fn2' ||
          s.node.kind === 'feat1n' ||
          s.node.kind === 'beta_spread' ||
          s.node.kind === 'lead_ret' ||
          s.node.kind === 'funding' ||
          s.node.kind === 'basis',
      );
      if (swappable.length === 0) {
        return null;
      }
      const slot = pickRandom(swappable, rng);
      const node = slot.node;
      if (node.kind === 'funding') {
        slot.replace({ kind: 'basis' });
        return { ast: getRoot(), detail: "swapped feature 'funding' -> 'basis'" };
      }
      if (node.kind === 'basis') {
        slot.replace({ kind: 'funding' });
        return { ast: getRoot(), detail: "swapped feature 'basis' -> 'funding'" };
      }
      if (node.kind === 'bin') {
        const oldOp = node.op;
        const alts = BINARY_OPS.filter((o) => o !== oldOp);
        node.op = pickRandom(alts, rng);
        return { ast: getRoot(), detail: `swapped binary operator '${oldOp}' -> '${node.op}'` };
      }
      if (node.kind === 'fn1') {
        const oldFn = node.fn;
        const alts = UNARY_FNS.filter((f) => f !== oldFn);
        node.fn = pickRandom(alts, rng);
        return { ast: getRoot(), detail: `swapped unary fn '${oldFn}' -> '${node.fn}'` };
      }
      if (node.kind === 'fn2') {
        const oldFn = node.fn;
        const alts = BINARY_FNS.filter((f) => f !== oldFn);
        node.fn = pickRandom(alts, rng);
        return { ast: getRoot(), detail: `swapped binary fn '${oldFn}' -> '${node.fn}'` };
      }
      if (node.kind === 'feat1n') {
        const oldFn = node.fn;
        node.fn = swapFeature1N(oldFn, rng);
        return { ast: getRoot(), detail: `swapped feature '${oldFn}' -> '${node.fn}'` };
      }
      if (node.kind === 'beta_spread' || node.kind === 'lead_ret') {
        const oldRef = node.refAsset;
        const alts = ASSETS.filter((a) => a !== oldRef && a !== asset);
        const pool = alts.length > 0 ? alts : ASSETS.filter((a) => a !== oldRef);
        node.refAsset = pickRandom(pool, rng);
        return {
          ast: getRoot(),
          detail: `swapped ${node.kind} reference ${oldRef} -> ${node.refAsset}`,
        };
      }
      return null;
    }

    case 'regime_gate_wrap': {
      // Wrapper: if_gt(volume_z(24), 0.5, target, 0.35 * target) adds +2 depth & +5..6+subNodes nodes
      // Or if_gt(hl_range(12), 1.4 * hl_range(72), 0.3 * target, target) adds +2 depth & +7+subNodes nodes
      const useVolGate = rng() < 0.5;
      const extraNodes = useVolGate ? 7 : 6;
      const eligible = slotsA.filter(
        (s) =>
          s.depthFromRoot + 2 + s.subtreeDepth <= DSL_MAX_DEPTH &&
          totalNodesA + extraNodes + s.subtreeNodes <= DSL_MAX_NODES,
      );
      if (eligible.length === 0) {
        return null;
      }
      const target = pickRandom(eligible, rng);
      const ntzDelta = target.node.kind === 'ntz' ? target.node.delta : null;
      const inner = cloneAst(target.node.kind === 'ntz' ? target.node.x : target.node);
      const gated: AstNode = useVolGate
        ? {
            kind: 'if_gt',
            a: { kind: 'feat1n', fn: 'hl_range', n: 12 },
            b: {
              kind: 'bin',
              op: '*',
              left: { kind: 'num', value: 1.4 },
              right: { kind: 'feat1n', fn: 'hl_range', n: 72 },
            },
            thenBranch: {
              kind: 'bin',
              op: '*',
              left: { kind: 'num', value: 0.3 },
              right: cloneAst(inner),
            },
            elseBranch: inner,
          }
        : {
            kind: 'if_gt',
            a: { kind: 'feat1n', fn: 'volume_z', n: 24 },
            b: { kind: 'num', value: 0.5 },
            thenBranch: inner,
            elseBranch: {
              kind: 'bin',
              op: '*',
              left: { kind: 'num', value: 0.35 },
              right: cloneAst(inner),
            },
          };
      const wrapped: AstNode =
        ntzDelta !== null ? { kind: 'ntz', x: gated, delta: ntzDelta } : gated;
      target.replace(wrapped);
      return {
        ast: getRoot(),
        detail: useVolGate
          ? 'wrapped signal with Parkinson hl_range volatility-shock throttle'
          : 'wrapped signal with volume_z expansion regime gate',
      };
    }
  }
}

export function mutateSymbolic(
  parents: readonly StrategyGenome[],
  seed: number,
): MutationCandidate {
  const pool = parents.length > 0 ? parents : GENESIS_GENOMES;
  const rng = createMulberry32(seed);

  const parentA = pickRandom(pool, rng);
  const altParents = pool.filter((p) => p.id !== parentA.id);
  const parentB =
    altParents.length > 0
      ? pickRandom(altParents, rng)
      : pickRandom(GENESIS_GENOMES, rng);

  const parsedA = parseRademaDSL(parentA.dsl);
  const canonicalParentA = canonicalPrint(parsedA.ast);
  const parsedB = parseRademaDSL(parentB.dsl);

  const primaryOp = selectWeightedOp(rng);
  const fallbackOps: readonly SymbolicMutationOp[] = [
    primaryOp,
    'lookback_perturb',
    'const_jitter',
    'op_swap',
    'subtree_crossover',
    'regime_gate_wrap',
  ];

  let chosenOp: SymbolicMutationOp = primaryOp;
  let chosenDsl = canonicalParentA;
  let chosenDetail = 'perturbed risk parameters';
  let usedParentIds: string[] = [parentA.id];
  let stopLossBps = parentA.stopLossBps;
  let cooldownBars = parentA.cooldownBars;

  // 25% chance to perturb stop-loss and cooldown risk parameters
  if (rng() < 0.25) {
    const slDelta = Math.round((rng() * 2 - 1) * 150);
    stopLossBps = clamp(
      parentA.stopLossBps + (slDelta === 0 ? 50 : slDelta),
      STOP_LOSS_MIN,
      STOP_LOSS_MAX,
    );
    const cdDelta = Math.round((rng() * 2 - 1) * 3);
    cooldownBars = clamp(parentA.cooldownBars + cdDelta, COOLDOWN_MIN, COOLDOWN_MAX);
  }

  let succeeded = false;
  for (let attempt = 0; attempt < MAX_MUTATION_RETRIES; attempt += 1) {
    const op = attempt < 4 ? primaryOp : fallbackOps[attempt % fallbackOps.length]!;
    const result = applyMutationOp(op, parsedA.ast, parsedB.ast, parentA.asset, rng);
    if (!result) {
      continue;
    }
    try {
      const printed = canonicalPrint(result.ast);
      const revalidated = parseRademaDSL(printed);
      const reCanonical = canonicalPrint(revalidated.ast);
      if (
        revalidated.depth <= DSL_MAX_DEPTH &&
        revalidated.nodes <= DSL_MAX_NODES &&
        reCanonical !== canonicalParentA
      ) {
        chosenOp = op;
        chosenDsl = reCanonical;
        chosenDetail = result.detail;
        usedParentIds =
          op === 'subtree_crossover' && parentB.id !== parentA.id
            ? [parentA.id, parentB.id]
            : [parentA.id];
        succeeded = true;
        break;
      }
    } catch {
      // Retry on constraint violation (depth, nodes, literal magnitude)
    }
  }

  if (!succeeded) {
    // Guaranteed valid minimal change: nudge stopLossBps if DSL remained unchanged
    stopLossBps = clamp(
      parentA.stopLossBps >= 500 ? parentA.stopLossBps - 50 : parentA.stopLossBps + 50,
      STOP_LOSS_MIN,
      STOP_LOSS_MAX,
    );
    chosenOp = 'const_jitter';
    chosenDetail = `adjusted stop-loss threshold ${parentA.stopLossBps} -> ${stopLossBps} bps`;
  }

  const nextGeneration =
    Math.max(
      parentA.generation,
      usedParentIds.length > 1 ? parentB.generation : parentA.generation,
    ) + 1;
  const seedHex = (seed >>> 0).toString(16).padStart(4, '0').slice(-4).toUpperCase();
  const childId = `SYM-G${nextGeneration}-${seedHex}`;

  const diffParts: string[] = [];
  if (chosenDsl !== canonicalParentA) {
    diffParts.push(`DSL: ${canonicalParentA} -> ${chosenDsl}`);
  }
  if (stopLossBps !== parentA.stopLossBps) {
    diffParts.push(`SL: ${parentA.stopLossBps} -> ${stopLossBps}bps`);
  }
  if (cooldownBars !== parentA.cooldownBars) {
    diffParts.push(`CD: ${parentA.cooldownBars} -> ${cooldownBars}`);
  }
  const mutationDiff = diffParts.join(' | ') || `DSL: ${chosenDsl}`;
  const rationale = `Tier-1 symbolic ${chosenOp} on ${parentA.id}: ${chosenDetail}.`;

  const genome: StrategyGenome = {
    id: childId,
    name: `${parentA.asset} ${OP_LABELS[chosenOp]} G${nextGeneration}`,
    description: rationale,
    asset: parentA.asset,
    dsl: chosenDsl,
    stopLossBps,
    cooldownBars,
    origin: 'symbolic',
    generation: nextGeneration,
    parentIds: usedParentIds,
    mutationOp: chosenOp,
    createdAtMs: Date.now(),
  };

  return {
    genome,
    origin: 'symbolic',
    mutationOp: chosenOp,
    parentIds: usedParentIds,
    rationale,
    mutationDiff,
    diffSummary: mutationDiff,
  };
}
