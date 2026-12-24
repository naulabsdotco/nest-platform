#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { access, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = typeof __filename === 'string' ? __filename : fileURLToPath(import.meta.url);
const SQL_DIR = join(dirname(createRequire(here).resolve('@naulabsco/rate-limit/package.json')), 'sql');
const UTC14 = /^\d{14}$/;
const ORDINAL = /^\d{4}_/;
const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
const MAX_IDENTIFIER = 63;

const DEFAULT_TABLE = 'rate_limit_counter';
const DEFAULT_FUNCTION = 'consume_rate_limit_counter';

const exists = (path) => access(path).then(() => true, () => false);

const identifier = (value, option) => {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) {
    throw new Error(`${option} must be a lowercase SQL identifier, got ${JSON.stringify(value)}`);
  }
  return value;
};

const namesOf = (shape) => {
  const rawTable = shape?.tables?.rateLimitCounter;
  const rawFn = shape?.tables?.consumeFunction;
  const table = rawTable === undefined ? DEFAULT_TABLE : identifier(rawTable, 'tables.rateLimitCounter');
  const fn = rawFn === undefined ? DEFAULT_FUNCTION : identifier(rawFn, 'tables.consumeFunction');
  if (table === fn) throw new Error('tables.rateLimitCounter and tables.consumeFunction must differ');
  if (table.length > MAX_IDENTIFIER || fn.length > MAX_IDENTIFIER) throw new Error(`renamed identifier exceeds ${MAX_IDENTIFIER} bytes`);
  return { table, fn };
};

const transform = (sql, names) => {
  if (names.table === DEFAULT_TABLE && names.fn === DEFAULT_FUNCTION) return sql;
  // Function first with a sentinel, so a custom table name cannot be matched inside the function token.
  return sql
    .replaceAll(DEFAULT_FUNCTION, '__RATE_LIMIT_FUNCTION__')
    .replaceAll(DEFAULT_TABLE, names.table)
    .replaceAll('__RATE_LIMIT_FUNCTION__', names.fn);
};

const verifySql = ({ table, fn }) => `DO $$
BEGIN
  IF to_regclass(quote_ident(current_schema()) || '.${table}') IS NULL THEN
    RAISE EXCEPTION 'verify: table ${table} is missing';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = '${table}'
        AND column_name IN ('key', 'window_start', 'count')) <> 3 THEN
    RAISE EXCEPTION 'verify: ${table} columns are missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = current_schema() AND p.proname = '${fn}'
  ) THEN
    RAISE EXCEPTION 'verify: function ${fn} is missing';
  END IF;
END
$$;
`;

const plan = async ({ destDir, utc14, direction = 'up', verify = false, ...shape }) => {
  if (!UTC14.test(utc14)) throw new Error(`utc14 must be 14 digits, got ${JSON.stringify(utc14)}`);
  if (!['up', 'down', 'both'].includes(direction)) throw new Error(`direction must be "up", "down" or "both", got ${JSON.stringify(direction)}`);
  if (verify && direction === 'down') throw new Error('verify requires direction "up" or "both"');

  const names = namesOf(shape);
  const files = (await readdir(SQL_DIR)).filter((name) => name.endsWith('.sql')).sort();
  if (files.length !== 1) throw new Error(`expected one reference SQL file, found ${files.length}`);
  const source = await readFile(join(SQL_DIR, files[0]), 'utf8');
  const up = transform(source, names);
  const name = files[0].replace(ORDINAL, '');
  const downName = `${name.replace(/\.sql$/, '')}.down.sql`;

  const out = [];
  if (direction !== 'down') out.push({ name, contents: up });
  if (verify) out.push({ name: 'verify.sql', contents: verifySql(names) });
  if (direction !== 'up') {
    out.push({ name: downName, contents: `DROP FUNCTION IF EXISTS ${names.fn}(text, timestamptz);\nDROP TABLE IF EXISTS ${names.table};\n` });
  }
  return out.map(({ name: fileName, contents }) => ({
    target: join(destDir, `${utc14}_${fileName}`),
    contents,
  }));
};

export async function emitRateLimitSql(opts) {
  const planned = await plan(opts);

  if (opts.mode === 'check') {
    return Promise.all(
      planned.map(async ({ target, contents }) => ({
        path: target,
        status: !(await exists(target)) ? 'missing' : (await readFile(target, 'utf8')) === contents ? 'in-sync' : 'differs',
      })),
    );
  }
  if (opts.mode !== undefined && opts.mode !== 'write') {
    throw new Error(`mode must be "write" or "check", got ${JSON.stringify(opts.mode)}`);
  }

  for (const { target } of planned) {
    if (await exists(target)) throw new Error(`refusing to overwrite ${target}`);
  }

  await mkdir(opts.destDir, { recursive: true });
  const written = [];
  try {
    for (const { target, contents } of planned) {
      await writeFile(target, contents, { flag: 'wx' });
      written.push(target);
    }
  } catch (error) {
    await Promise.all(written.map((path) => rm(path, { force: true })));
    throw error;
  }
  return planned.map(({ target }) => target);
}

async function run() {
  const args = process.argv.slice(2);
  const valueOf = (flag) => {
    const index = args.indexOf(flag);
    return index === -1 ? undefined : args[index + 1];
  };
  const destDir = valueOf('--dest');
  const utc14 = valueOf('--utc14');
  const configPath = valueOf('--config');

  if (destDir === undefined || utc14 === undefined) {
    console.error('usage: emit-rate-limit-sql --dest <dir> --utc14 <14-digit utc timestamp> [--config <json>] [--check] [--direction up|down|both] [--verify]');
    process.exitCode = 2;
    return;
  }
  const config = configPath === undefined ? {} : JSON.parse(await readFile(configPath, 'utf8'));
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new Error('--config must contain a JSON object');
  }

  const mode = args.includes('--check') ? 'check' : (config.mode ?? 'write');
  const direction = valueOf('--direction') ?? config.direction;
  const verify = args.includes('--verify') ? true : (config.verify ?? false);
  if (verify !== true && verify !== false) throw new Error('verify must be a boolean');

  const emission = await emitRateLimitSql({ ...config, destDir, utc14, mode, direction, verify });
  if (mode === 'check') {
    for (const { path, status } of emission) console.log(`${status} ${path}`);
    if (emission.some(({ status }) => status !== 'in-sync')) process.exitCode = 1;
    return;
  }
  for (const written of emission) console.log(written);
}

const isMain = () => {
  const invoked = process.argv[1];
  if (invoked === undefined) return false;
  try {
    return realpathSync(invoked) === realpathSync(here);
  } catch {
    return false;
  }
};

if (isMain()) {
  run().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
