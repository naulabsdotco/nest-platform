import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emitRateLimitSql } from './emit-rate-limit-sql.mjs';

const faults = vi.hoisted(() => ({ failOn: undefined as string | undefined }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    writeFile: async (path: string | URL, data: string, options?: unknown) => {
      if (faults.failOn !== undefined && String(path).includes(faults.failOn)) throw new Error('disk full');
      return (actual.writeFile as unknown as (...args: unknown[]) => Promise<void>)(path, data, options);
    },
  };
});

const UTC14 = '20260101000000';
const run = promisify(execFile);
const created: string[] = [];
const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'rate-limit-emit-'));
  created.push(dir);
  return dir;
};
afterEach(async () => {
  faults.failOn = undefined;
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
const source = (): Promise<string> => readFile(new URL('../sql/0001_rate_limit_counter.sql', import.meta.url), 'utf8');

describe('emitRateLimitSql', () => {
  it('writes the reference SQL without executing it and runs through a symlink', async () => {
    const destDir = await tempDir();
    const linkDir = await tempDir();
    const link = join(linkDir, 'emit-rate-limit-sql');
    await symlink(fileURLToPath(new URL('./emit-rate-limit-sql.mjs', import.meta.url)), link);

    const { stdout } = await run(process.execPath, [link, '--dest', destDir, '--utc14', UTC14]);

    expect(stdout).toContain(`${UTC14}_rate_limit_counter.sql`);
    expect(await readdir(destDir)).toEqual([`${UTC14}_rate_limit_counter.sql`]);
    expect(await readFile(join(destDir, `${UTC14}_rate_limit_counter.sql`), 'utf8')).toBe(await source());
  });

  it('refuses to overwrite and cleans a partial write', async () => {
    const destDir = await tempDir();
    await emitRateLimitSql({ destDir, utc14: UTC14 });
    const target = join(destDir, `${UTC14}_rate_limit_counter.sql`);
    await writeFile(target, '-- kept\n');
    await expect(emitRateLimitSql({ destDir, utc14: UTC14 })).rejects.toThrow(/overwrite/i);
    expect(await readFile(target, 'utf8')).toBe('-- kept\n');

    const clean = await tempDir();
    faults.failOn = '_verify.sql';
    await expect(emitRateLimitSql({ destDir: clean, utc14: UTC14, verify: true })).rejects.toThrow('disk full');
    expect(await readdir(clean)).toEqual([]);
  });

  it('emits up, verify and down in apply order with renamed identifiers', async () => {
    const destDir = await tempDir();
    const written = await emitRateLimitSql({
      destDir,
      utc14: UTC14,
      direction: 'both',
      verify: true,
      tables: { rateLimitCounter: 'throttle_counter', consumeFunction: 'consume_throttle' },
    });
    expect(written.map((path) => basename(path))).toEqual([
      `${UTC14}_rate_limit_counter.sql`,
      `${UTC14}_verify.sql`,
      `${UTC14}_rate_limit_counter.down.sql`,
    ]);
    const sql = await readFile(join(destDir, `${UTC14}_rate_limit_counter.sql`), 'utf8');
    expect(sql).toContain('create table throttle_counter');
    expect(sql).toContain('throttle_counter_count_positive');
    expect(sql).toContain('consume_throttle');
    expect(sql).not.toContain('rate_limit_counter');
    const down = await readFile(join(destDir, `${UTC14}_rate_limit_counter.down.sql`), 'utf8');
    expect(down).toContain('DROP FUNCTION IF EXISTS consume_throttle(text, timestamptz);');
    expect(down).toContain('DROP TABLE IF EXISTS throttle_counter;');
  });

  it('check mode reports missing, differs and in-sync without writing', async () => {
    const destDir = await tempDir();
    expect((await emitRateLimitSql({ destDir, utc14: UTC14, mode: 'check' }))[0].status).toBe('missing');
    await emitRateLimitSql({ destDir, utc14: UTC14 });
    expect((await emitRateLimitSql({ destDir, utc14: UTC14, mode: 'check' }))[0].status).toBe('in-sync');
    await writeFile(join(destDir, `${UTC14}_rate_limit_counter.sql`), '-- changed\n');
    expect((await emitRateLimitSql({ destDir, utc14: UTC14, mode: 'check' }))[0].status).toBe('differs');
  });

  it('rejects invalid options', async () => {
    const destDir = await tempDir();
    await expect(emitRateLimitSql({ destDir, utc14: 'bad' })).rejects.toThrow(/utc14/);
    await expect(emitRateLimitSql({ destDir, utc14: UTC14, direction: 'down', verify: true })).rejects.toThrow(/verify/);
    await expect(emitRateLimitSql({ destDir, utc14: UTC14, tables: { rateLimitCounter: 'Bad-Name' } })).rejects.toThrow(/identifier/);
    await expect(
      emitRateLimitSql({ destDir, utc14: UTC14, tables: { consumeFunction: 'same', rateLimitCounter: 'same' } }),
    ).rejects.toThrow(/differ/);
  });
});
