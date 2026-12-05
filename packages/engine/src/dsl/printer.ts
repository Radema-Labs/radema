import { encodePacked, keccak256 } from 'viem';
import { ASSETS, type AssetSymbol, type AstNode, type BinaryOp } from '../types.js';
import { DSL_MAX_LITERAL, DslParseError } from './limits.js';

const ASSET_SET: ReadonlySet<string> = new Set(ASSETS);

function precedence(op: BinaryOp): number {
  return op === '*' || op === '/' ? 2 : 1;
}

function formatNumber(raw: number): string {
  if (!Number.isFinite(raw)) {
    throw new DslParseError('Cannot print non-finite numeric literal');
  }
  if (Math.abs(raw) > DSL_MAX_LITERAL) {
    throw new DslParseError(
      `Cannot print numeric literal exceeding allowed magnitude (${DSL_MAX_LITERAL})`,
    );
  }
  const rounded = Math.round(raw * 1e6) / 1e6;
  const normalized = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
  const fixed = normalized.toFixed(6);

  if (!fixed.includes('.')) {
    return fixed === '-0' ? '0' : fixed;
  }

  let end = fixed.length;
  while (end > 0 && fixed.charCodeAt(end - 1) === 48) {
    end -= 1;
  }
  if (end > 0 && fixed.charCodeAt(end - 1) === 46) {
    end -= 1;
  }
  const result = fixed.slice(0, end);
  return result === '-0' ? '0' : result;
}

export function canonicalPrint(ast: AstNode): string {
  switch (ast.kind) {
    case 'num':
      return formatNumber(ast.value);
    case 'neg': {
      if (ast.arg.kind === 'num') {
        const formatted = formatNumber(ast.arg.value);
        if (formatted === '0') {
          return '0';
        }
        if (ast.arg.value > 0) {
          return formatNumber(-ast.arg.value);
        }
        return `-(${formatted})`;
      }
      if (ast.arg.kind === 'bin' || ast.arg.kind === 'neg') {
        return `-(${canonicalPrint(ast.arg)})`;
      }
      return `-${canonicalPrint(ast.arg)}`;
    }
    case 'bin': {
      const opPrec = precedence(ast.op);
      const leftText = canonicalPrint(ast.left);
      const rightText = canonicalPrint(ast.right);
      const leftNeedsParens = ast.left.kind === 'bin' && precedence(ast.left.op) < opPrec;
      // Parenthesize right child on equal precedence as well so explicit right-associative trees round-trip identically.
      const rightNeedsParens = ast.right.kind === 'bin' && precedence(ast.right.op) <= opPrec;
      const lhs = leftNeedsParens ? `(${leftText})` : leftText;
      const rhs = rightNeedsParens ? `(${rightText})` : rightText;
      return `${lhs} ${ast.op} ${rhs}`;
    }
    case 'fn1':
      return `${ast.fn}(${canonicalPrint(ast.arg)})`;
    case 'fn2':
      return `${ast.fn}(${canonicalPrint(ast.a)}, ${canonicalPrint(ast.b)})`;
    case 'clip':
      return `clip(${canonicalPrint(ast.x)}, ${canonicalPrint(ast.lo)}, ${canonicalPrint(ast.hi)})`;
    case 'if_gt':
      return `if_gt(${canonicalPrint(ast.a)}, ${canonicalPrint(ast.b)}, ${canonicalPrint(ast.thenBranch)}, ${canonicalPrint(ast.elseBranch)})`;
    case 'funding':
      return 'funding()';
    case 'basis':
      return 'basis()';
    case 'feat1n':
      return `${ast.fn}(${ast.n})`;
    case 'beta_spread':
      return `beta_spread(${ast.refAsset}, ${ast.n})`;
    case 'lead_ret':
      return `lead_ret(${ast.refAsset}, ${ast.n})`;
    case 'ntz':
      return `ntz(${canonicalPrint(ast.x)}, ${formatNumber(ast.delta)})`;
  }
}

function isBytes32Hex(value: string): value is `0x${string}` {
  if (value.length !== 66 || !value.startsWith('0x')) {
    return false;
  }
  for (let i = 2; i < 66; i += 1) {
    const code = value.charCodeAt(i);
    const isHex =
      (code >= 48 && code <= 57) || // '0'..'9'
      (code >= 65 && code <= 70) || // 'A'..'F'
      (code >= 97 && code <= 102); // 'a'..'f'
    if (!isHex) {
      return false;
    }
  }
  return true;
}

export interface CommitmentHashParams {
  canonicalDSL: string;
  asset: AssetSymbol;
  stopLossBps: number;
  cooldownBars: number;
  salt: `0x${string}`;
}

export function computeCommitmentHash(params: CommitmentHashParams): `0x${string}` {
  const { canonicalDSL, asset, stopLossBps, cooldownBars, salt } = params;

  if (typeof canonicalDSL !== 'string' || canonicalDSL.length === 0) {
    throw new Error('canonicalDSL must be a non-empty string');
  }
  if (!ASSET_SET.has(asset)) {
    throw new Error(`Invalid asset '${asset}'; expected one of ${ASSETS.join(', ')}`);
  }
  if (!Number.isInteger(stopLossBps) || stopLossBps < 0 || stopLossBps > 10000) {
    throw new Error(`stopLossBps must be an integer in 0..10000 (got ${stopLossBps})`);
  }
  if (!Number.isInteger(cooldownBars) || cooldownBars < 0 || cooldownBars > 1000) {
    throw new Error(`cooldownBars must be an integer in 0..1000 (got ${cooldownBars})`);
  }
  if (typeof salt !== 'string' || !isBytes32Hex(salt)) {
    throw new Error('salt must be a 32-byte 0x-prefixed hex string');
  }

  return keccak256(
    encodePacked(
      ['string', 'string', 'uint16', 'uint16', 'bytes32'],
      [canonicalDSL, asset, stopLossBps, cooldownBars, salt],
    ),
  );
}
