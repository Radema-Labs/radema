export const DSL_MAX_BYTES = 1024;
export const DSL_MAX_DEPTH = 8;
export const DSL_MAX_NODES = 64;
export const DSL_MIN_LOOKBACK = 2;
export const DSL_MAX_LOOKBACK = 288;
export const DSL_MAX_LITERAL = 1e6;
export const DSL_NTZ_MIN_DELTA = 0.01;
export const DSL_NTZ_MAX_DELTA = 0.5;

export class DslParseError extends Error {
  readonly pos?: number;

  constructor(message: string, pos?: number) {
    super(message);
    this.name = 'DslParseError';
    this.pos = pos;
  }
}
