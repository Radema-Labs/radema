import {
  ASSETS,
  FEATURE_1N_NAMES,
  type AssetSymbol,
  type AstNode,
  type BinaryFn,
  type BinaryOp,
  type Feature1N,
  type UnaryFn,
} from '../types.js';
import {
  DSL_MAX_BYTES,
  DSL_MAX_DEPTH,
  DSL_MAX_LITERAL,
  DSL_MAX_LOOKBACK,
  DSL_MAX_NODES,
  DSL_MIN_LOOKBACK,
  DSL_NTZ_MAX_DELTA,
  DSL_NTZ_MIN_DELTA,
  DslParseError,
} from './limits.js';
import { canonicalPrint } from './printer.js';

export {
  DSL_MAX_BYTES,
  DSL_MAX_DEPTH,
  DSL_MAX_LITERAL,
  DSL_MAX_LOOKBACK,
  DSL_MAX_NODES,
  DSL_MIN_LOOKBACK,
  DSL_NTZ_MAX_DELTA,
  DSL_NTZ_MIN_DELTA,
  DslParseError,
};

const MAX_PARSER_RECURSION = 64;
const TEXT_ENCODER = new TextEncoder();

const ASSET_SET: ReadonlySet<string> = new Set(ASSETS);
const FEATURE_1N_SET: ReadonlySet<string> = new Set(FEATURE_1N_NAMES);
const UNARY_FN_SET: ReadonlySet<string> = new Set<UnaryFn>(['tanh', 'abs', 'sign']);
const BINARY_FN_SET: ReadonlySet<string> = new Set<BinaryFn>(['min', 'max']);

export interface ParseResult {
  ast: AstNode;
  nodes: number;
  depth: number;
}

type Token =
  | { kind: 'number'; raw: string; value: number; isIntegerLiteral: boolean; pos: number }
  | { kind: 'ident'; raw: string; pos: number }
  | { kind: 'plus' | 'minus' | 'star' | 'slash' | 'lparen' | 'rparen' | 'comma' | 'eof'; pos: number };

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57; // '0'..'9'
}

function isIdentStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || // 'A'..'Z'
    (code >= 97 && code <= 122) || // 'a'..'z'
    code === 95 // '_'
  );
}

function isIdentPart(code: number): boolean {
  return isIdentStart(code) || isDigit(code);
}

function isWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function isAssetSymbol(value: string): value is AssetSymbol {
  return ASSET_SET.has(value);
}

function isFeature1N(value: string): value is Feature1N {
  return FEATURE_1N_SET.has(value);
}

function isUnaryFn(value: string): value is UnaryFn {
  return UNARY_FN_SET.has(value);
}

function isBinaryFn(value: string): value is BinaryFn {
  return BINARY_FN_SET.has(value);
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const len = source.length;
  let i = 0;

  while (i < len) {
    const code = source.charCodeAt(i);
    if (isWhitespace(code)) {
      i += 1;
      continue;
    }

    if (code === 43) {
      tokens.push({ kind: 'plus', pos: i });
      i += 1;
      continue;
    }
    if (code === 45) {
      tokens.push({ kind: 'minus', pos: i });
      i += 1;
      continue;
    }
    if (code === 42) {
      tokens.push({ kind: 'star', pos: i });
      i += 1;
      continue;
    }
    if (code === 47) {
      tokens.push({ kind: 'slash', pos: i });
      i += 1;
      continue;
    }
    if (code === 40) {
      tokens.push({ kind: 'lparen', pos: i });
      i += 1;
      continue;
    }
    if (code === 41) {
      tokens.push({ kind: 'rparen', pos: i });
      i += 1;
      continue;
    }
    if (code === 44) {
      tokens.push({ kind: 'comma', pos: i });
      i += 1;
      continue;
    }

    if (isDigit(code)) {
      const start = i;
      while (i < len && isDigit(source.charCodeAt(i))) {
        i += 1;
      }

      let hasDot = false;
      if (i < len && source.charCodeAt(i) === 46) {
        hasDot = true;
        i += 1;
        const fracStart = i;
        while (i < len && isDigit(source.charCodeAt(i))) {
          i += 1;
        }
        if (i === fracStart) {
          throw new DslParseError(`Malformed number literal at position ${start}`, start);
        }
      }

      let hasExp = false;
      if (i < len && (source.charCodeAt(i) === 101 || source.charCodeAt(i) === 69)) {
        hasExp = true;
        i += 1;
        if (i < len && (source.charCodeAt(i) === 43 || source.charCodeAt(i) === 45)) {
          i += 1;
        }
        const expStart = i;
        while (i < len && isDigit(source.charCodeAt(i))) {
          i += 1;
        }
        if (i === expStart) {
          throw new DslParseError(`Malformed exponent in number literal at position ${start}`, start);
        }
      }

      if (i < len && (source.charCodeAt(i) === 46 || isIdentStart(source.charCodeAt(i)))) {
        throw new DslParseError(`Invalid trailing token in number literal at position ${i}`, i);
      }

      const raw = source.slice(start, i);
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || Math.abs(parsed) > DSL_MAX_LITERAL) {
        throw new DslParseError(
          `Numeric literal '${raw}' exceeds allowed magnitude (${DSL_MAX_LITERAL})`,
          start,
        );
      }
      const rounded = Math.round(parsed * 1e6) / 1e6;
      const value = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
      tokens.push({
        kind: 'number',
        raw,
        value,
        isIntegerLiteral: !hasDot && !hasExp,
        pos: start,
      });
      continue;
    }

    if (isIdentStart(code)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(source.charCodeAt(i))) {
        i += 1;
      }
      tokens.push({ kind: 'ident', raw: source.slice(start, i), pos: start });
      continue;
    }

    throw new DslParseError(`Unexpected character '${source[i]}' at position ${i}`, i);
  }

  tokens.push({ kind: 'eof', pos: len });
  return tokens;
}

function measureAst(node: AstNode): { nodes: number; depth: number } {
  switch (node.kind) {
    case 'num':
    case 'funding':
    case 'basis':
    case 'feat1n':
    case 'beta_spread':
    case 'lead_ret':
      return { nodes: 1, depth: 1 };
    case 'ntz': {
      const child = measureAst(node.x);
      return { nodes: 1 + child.nodes, depth: 1 + child.depth };
    }
    case 'neg':
    case 'fn1': {
      const child = measureAst(node.arg);
      return { nodes: 1 + child.nodes, depth: 1 + child.depth };
    }
    case 'bin': {
      const left = measureAst(node.left);
      const right = measureAst(node.right);
      return {
        nodes: 1 + left.nodes + right.nodes,
        depth: 1 + Math.max(left.depth, right.depth),
      };
    }
    case 'fn2': {
      const a = measureAst(node.a);
      const b = measureAst(node.b);
      return {
        nodes: 1 + a.nodes + b.nodes,
        depth: 1 + Math.max(a.depth, b.depth),
      };
    }
    case 'clip': {
      const x = measureAst(node.x);
      const lo = measureAst(node.lo);
      const hi = measureAst(node.hi);
      return {
        nodes: 1 + x.nodes + lo.nodes + hi.nodes,
        depth: 1 + Math.max(x.depth, lo.depth, hi.depth),
      };
    }
    case 'if_gt': {
      const a = measureAst(node.a);
      const b = measureAst(node.b);
      const thenBranch = measureAst(node.thenBranch);
      const elseBranch = measureAst(node.elseBranch);
      return {
        nodes: 1 + a.nodes + b.nodes + thenBranch.nodes + elseBranch.nodes,
        depth: 1 + Math.max(a.depth, b.depth, thenBranch.depth, elseBranch.depth),
      };
    }
  }
}

export function parseRademaDSL(source: string): ParseResult {
  if (typeof source !== 'string') {
    throw new DslParseError('DSL source must be a string');
  }

  if (source.length > DSL_MAX_BYTES) {
    throw new DslParseError(
      `DSL source exceeds maximum size of ${DSL_MAX_BYTES} bytes (got length ${source.length})`,
    );
  }
  const byteLength = TEXT_ENCODER.encode(source).byteLength;
  if (byteLength > DSL_MAX_BYTES) {
    throw new DslParseError(
      `DSL source exceeds maximum size of ${DSL_MAX_BYTES} bytes (got ${byteLength})`,
    );
  }

  const tokens = tokenize(source);
  let cursor = 0;
  let allocatedNodes = 0;
  let recursionDepth = 0;

  function peek(): Token {
    return tokens[cursor] ?? { kind: 'eof', pos: source.length };
  }

  function advance(): Token {
    const tok = peek();
    if (cursor < tokens.length - 1) {
      cursor += 1;
    }
    return tok;
  }

  function expect(kind: Token['kind'], label: string): Token {
    const tok = peek();
    if (tok.kind !== kind) {
      throw new DslParseError(`Expected ${label} at position ${tok.pos}`, tok.pos);
    }
    return advance();
  }

  function allocateNode<T extends AstNode>(node: T): T {
    allocatedNodes += 1;
    if (allocatedNodes > DSL_MAX_NODES) {
      throw new DslParseError(`DSL AST exceeds maximum node count of ${DSL_MAX_NODES}`);
    }
    return node;
  }

  function enterRecursion(pos: number): void {
    recursionDepth += 1;
    if (recursionDepth > MAX_PARSER_RECURSION) {
      throw new DslParseError(
        `DSL expression exceeds maximum nesting depth of ${DSL_MAX_DEPTH}`,
        pos,
      );
    }
  }

  function exitRecursion(): void {
    recursionDepth -= 1;
  }

  function parseLookback(fnName: string): number {
    const tok = peek();
    if (tok.kind !== 'number' || !tok.isIntegerLiteral || !Number.isSafeInteger(tok.value)) {
      throw new DslParseError(
        `Lookback for '${fnName}' must be an integer between ${DSL_MIN_LOOKBACK} and ${DSL_MAX_LOOKBACK}`,
        tok.pos,
      );
    }
    advance();
    if (tok.value < DSL_MIN_LOOKBACK || tok.value > DSL_MAX_LOOKBACK) {
      throw new DslParseError(
        `Lookback for '${fnName}' out of range: got ${tok.value}, expected ${DSL_MIN_LOOKBACK}..${DSL_MAX_LOOKBACK}`,
        tok.pos,
      );
    }
    return tok.value;
  }

  function parseAssetIdent(fnName: string): AssetSymbol {
    const tok = peek();
    if (tok.kind !== 'ident' || !isAssetSymbol(tok.raw)) {
      const got = tok.kind === 'ident' ? `'${tok.raw}'` : tok.kind;
      throw new DslParseError(
        `Invalid asset identifier ${got} for '${fnName}'; expected one of ${ASSETS.join(', ')}`,
        tok.pos,
      );
    }
    advance();
    return tok.raw;
  }

  function parseNtzDelta(): number {
    const tok = peek();
    if (tok.kind !== 'number') {
      throw new DslParseError(
        `Delta for 'ntz' must be a numeric literal between ${DSL_NTZ_MIN_DELTA} and ${DSL_NTZ_MAX_DELTA}`,
        tok.pos,
      );
    }
    advance();
    if (
      !Number.isFinite(tok.value) ||
      tok.value < DSL_NTZ_MIN_DELTA ||
      tok.value > DSL_NTZ_MAX_DELTA
    ) {
      throw new DslParseError(
        `Delta for 'ntz' out of range: got ${tok.value}, expected ${DSL_NTZ_MIN_DELTA}..${DSL_NTZ_MAX_DELTA}`,
        tok.pos,
      );
    }
    return tok.value;
  }

  function parseAddExpr(): AstNode {
    enterRecursion(peek().pos);
    try {
      let left = parseMulExpr();
      while (peek().kind === 'plus' || peek().kind === 'minus') {
        const opTok = advance();
        const op: BinaryOp = opTok.kind === 'plus' ? '+' : '-';
        const right = parseMulExpr();
        left = allocateNode({ kind: 'bin', op, left, right });
      }
      return left;
    } finally {
      exitRecursion();
    }
  }

  function parseMulExpr(): AstNode {
    enterRecursion(peek().pos);
    try {
      let left = parseUnaryExpr(0);
      while (peek().kind === 'star' || peek().kind === 'slash') {
        const opTok = advance();
        const op: BinaryOp = opTok.kind === 'star' ? '*' : '/';
        const right = parseUnaryExpr(0);
        left = allocateNode({ kind: 'bin', op, left, right });
      }
      return left;
    } finally {
      exitRecursion();
    }
  }

  function parseUnaryExpr(unaryChain: number): AstNode {
    const tok = peek();
    if (tok.kind === 'plus') {
      if (unaryChain + 1 > DSL_MAX_DEPTH) {
        throw new DslParseError(
          `DSL expression exceeds maximum depth of ${DSL_MAX_DEPTH}`,
          tok.pos,
        );
      }
      advance();
      return parseUnaryExpr(unaryChain + 1);
    }
    if (tok.kind === 'minus') {
      if (unaryChain + 1 > DSL_MAX_DEPTH) {
        throw new DslParseError(
          `DSL expression exceeds maximum depth of ${DSL_MAX_DEPTH}`,
          tok.pos,
        );
      }
      advance();
      const arg = parseUnaryExpr(unaryChain + 1);
      // Fold unary minus onto non-negative numeric literals so -0.85 and -0 round-trip cleanly.
      if (arg.kind === 'num' && arg.value >= 0) {
        return { kind: 'num', value: arg.value === 0 ? 0 : -arg.value };
      }
      return allocateNode({ kind: 'neg', arg });
    }
    return parsePrimary();
  }

  function parseCallExpr(nameTok: Extract<Token, { kind: 'ident' }>): AstNode {
    const name = nameTok.raw;
    if (peek().kind !== 'lparen') {
      throw new DslParseError(
        `Unexpected identifier '${name}' at position ${nameTok.pos}`,
        nameTok.pos,
      );
    }
    advance(); // consume '('

    if (name === 'funding') {
      expect('rparen', "')' after funding(");
      return allocateNode({ kind: 'funding' });
    }

    if (name === 'basis') {
      expect('rparen', "')' after basis(");
      return allocateNode({ kind: 'basis' });
    }

    if (isFeature1N(name)) {
      const n = parseLookback(name);
      expect('rparen', `')' after ${name}(lookback)`);
      return allocateNode({ kind: 'feat1n', fn: name, n });
    }

    if (name === 'beta_spread') {
      const refAsset = parseAssetIdent('beta_spread');
      expect('comma', "',' after beta_spread asset");
      const n = parseLookback('beta_spread');
      expect('rparen', "')' after beta_spread(asset, lookback)");
      return allocateNode({ kind: 'beta_spread', refAsset, n });
    }

    if (name === 'lead_ret') {
      const refAsset = parseAssetIdent('lead_ret');
      expect('comma', "',' after lead_ret asset");
      const n = parseLookback('lead_ret');
      expect('rparen', "')' after lead_ret(asset, lookback)");
      return allocateNode({ kind: 'lead_ret', refAsset, n });
    }

    if (name === 'ntz') {
      const x = parseAddExpr();
      expect('comma', "',' after first argument of ntz");
      const delta = parseNtzDelta();
      expect('rparen', "')' after ntz(expr, delta)");
      return allocateNode({ kind: 'ntz', x, delta });
    }

    if (isUnaryFn(name)) {
      const arg = parseAddExpr();
      expect('rparen', `')' after ${name}(arg)`);
      return allocateNode({ kind: 'fn1', fn: name, arg });
    }

    if (isBinaryFn(name)) {
      const a = parseAddExpr();
      expect('comma', `',' in ${name}(a, b)`);
      const b = parseAddExpr();
      expect('rparen', `')' after ${name}(a, b)`);
      return allocateNode({ kind: 'fn2', fn: name, a, b });
    }

    if (name === 'clip') {
      const x = parseAddExpr();
      expect('comma', "',' after first argument of clip");
      const lo = parseAddExpr();
      expect('comma', "',' after second argument of clip");
      const hi = parseAddExpr();
      expect('rparen', "')' after clip(x, lo, hi)");
      return allocateNode({ kind: 'clip', x, lo, hi });
    }

    if (name === 'if_gt') {
      const a = parseAddExpr();
      expect('comma', "',' after first argument of if_gt");
      const b = parseAddExpr();
      expect('comma', "',' after second argument of if_gt");
      const thenBranch = parseAddExpr();
      expect('comma', "',' after third argument of if_gt");
      const elseBranch = parseAddExpr();
      expect('rparen', "')' after if_gt(a, b, then, else)");
      return allocateNode({ kind: 'if_gt', a, b, thenBranch, elseBranch });
    }

    throw new DslParseError(`Unknown function '${name}' at position ${nameTok.pos}`, nameTok.pos);
  }

  function parsePrimary(): AstNode {
    const tok = peek();
    if (tok.kind === 'number') {
      advance();
      return allocateNode({ kind: 'num', value: tok.value });
    }
    if (tok.kind === 'lparen') {
      advance();
      const expr = parseAddExpr();
      expect('rparen', "')'");
      return expr;
    }
    if (tok.kind === 'ident') {
      advance();
      return parseCallExpr(tok);
    }
    throw new DslParseError(`Unexpected token '${tok.kind}' at position ${tok.pos}`, tok.pos);
  }

  if (peek().kind === 'eof') {
    throw new DslParseError('DSL expression cannot be empty', 0);
  }

  const ast = parseAddExpr();
  const trailing = peek();
  if (trailing.kind !== 'eof') {
    throw new DslParseError(
      `Unexpected trailing token '${trailing.kind}' at position ${trailing.pos}`,
      trailing.pos,
    );
  }

  const { nodes, depth } = measureAst(ast);
  if (nodes > DSL_MAX_NODES) {
    throw new DslParseError(`DSL AST exceeds maximum node count of ${DSL_MAX_NODES} (got ${nodes})`);
  }
  if (depth > DSL_MAX_DEPTH) {
    throw new DslParseError(`DSL AST exceeds maximum depth of ${DSL_MAX_DEPTH} (got ${depth})`);
  }

  const canonical = canonicalPrint(ast);
  const canonicalByteLength = TEXT_ENCODER.encode(canonical).byteLength;
  if (canonicalByteLength > DSL_MAX_BYTES) {
    throw new DslParseError(
      `Canonical DSL exceeds maximum size of ${DSL_MAX_BYTES} bytes (got ${canonicalByteLength})`,
    );
  }

  return { ast, nodes, depth };
}
