import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emitRateLimitSql } from '../../bin/emit-rate-limit-sql.mjs';

const SQL = new URL('../../sql/0001_rate_limit_counter.sql', import.meta.url);

describe('reference SQL', () => {
  let container: StartedPostgreSqlContainer;
  let pool: Pool;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:17').start();
    pool = new Pool({ connectionString: container.getConnectionUri() });
    await pool.query(await readFile(SQL, 'utf8'));
  }, 240_000);

  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  });

  it('applies cleanly to postgres:17 with the reference columns', async () => {
    const { rows: tables } = await pool.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public' order by table_name",
    );
    expect(tables.map((row) => row.table_name)).toEqual(['rate_limit_counter']);
    const { rows: columns } = await pool.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_name = 'rate_limit_counter' order by column_name",
    );
    expect(columns.map((column) => column.column_name)).toEqual(['count', 'key', 'window_start']);
  });

  it('concurrent increments in one window return each count once', async () => {
    const windowStart = new Date('2026-01-01T00:00:00.000Z');
    const results = await Promise.all(
      Array.from({ length: 25 }, () =>
        pool.query<{ count: number }>('select consume_rate_limit_counter($1, $2) as count', ['digest-1', windowStart]),
      ),
    );
    expect(results.map((result) => result.rows[0].count).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 25 }, (_, index) => index + 1),
    );
    const other = await pool.query<{ count: number }>('select consume_rate_limit_counter($1, $2) as count', [
      'digest-1',
      new Date('2026-01-01T00:01:00.000Z'),
    ]);
    expect(other.rows[0].count).toBe(1);
  });

  it('emitted up, verify and down round-trip in a consumer schema', async () => {
    const destDir = await mkdtemp(join(tmpdir(), 'rate-limit-sql-'));
    const client = await pool.connect();
    try {
      const written = await emitRateLimitSql({
        destDir,
        utc14: '20260101000000',
        direction: 'both',
        verify: true,
        tables: { rateLimitCounter: 'throttle_counter', consumeFunction: 'consume_throttle' },
      });
      expect(written.map((path) => path.split('/').pop())).toEqual([
        '20260101000000_rate_limit_counter.sql',
        '20260101000000_verify.sql',
        '20260101000000_rate_limit_counter.down.sql',
      ]);
      const [up, verify, down] = await Promise.all(
        [
          '20260101000000_rate_limit_counter.sql',
          '20260101000000_verify.sql',
          '20260101000000_rate_limit_counter.down.sql',
        ].map((name) => readFile(join(destDir, name), 'utf8')),
      );
      await client.query('create schema emitted');
      await client.query('set search_path to emitted');
      await client.query(up);
      await client.query(verify);
      await client.query(down);
      const { rows } = await client.query<{ value: string | null }>("select to_regclass('throttle_counter') as value");
      expect(rows[0].value).toBeNull();
      await client.query(up);
      await client.query(verify);
    } finally {
      client.release();
      await rm(destDir, { recursive: true, force: true });
    }
  });

  it('re-applying emits no destructive statement', async () => {
    expect(await readFile(SQL, 'utf8')).not.toMatch(/\b(drop|truncate|delete\s+from)\b/i);
  });
});
