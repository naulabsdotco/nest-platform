export interface RateLimitSqlShape {
  tables?: { rateLimitCounter?: string; consumeFunction?: string };
}

export interface RateLimitSqlCheck {
  readonly path: string;
  readonly status: 'missing' | 'differs' | 'in-sync';
}

export interface EmitRateLimitSqlOptions extends RateLimitSqlShape {
  destDir: string;
  utc14: string;
  direction?: 'up' | 'down' | 'both';
  verify?: boolean;
  mode?: 'write';
}

export function emitRateLimitSql(opts: EmitRateLimitSqlOptions): Promise<readonly string[]>;
export function emitRateLimitSql(
  opts: Omit<EmitRateLimitSqlOptions, 'mode'> & { mode: 'check' },
): Promise<readonly RateLimitSqlCheck[]>;
