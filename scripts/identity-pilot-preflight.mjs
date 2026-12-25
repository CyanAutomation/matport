import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const COUNT_FIELDS = [
  'subject_mapping_count',
  'canonical_app_mapping_count',
  'exact_mapping_count',
  'canonical_app_user_count',
];

function quoteSql(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

export function buildMappingPreflightQuery(canonicalId) {
  assert.equal(typeof canonicalId, 'string');
  assert.ok(canonicalId.length > 0 && canonicalId.length <= 512);
  assert.doesNotMatch(canonicalId, /[\u0000-\u001f\u007f]/);
  const id = quoteSql(canonicalId);
  return `SELECT
  (SELECT COUNT(*) FROM auth_identities WHERE provider='better-auth' AND provider_subject=${id}) AS subject_mapping_count,
  (SELECT COUNT(*) FROM auth_identities WHERE provider='better-auth' AND app_user_id=${id}) AS canonical_app_mapping_count,
  (SELECT COUNT(*) FROM auth_identities WHERE provider='better-auth' AND provider_subject=${id} AND app_user_id=${id}) AS exact_mapping_count,
  (SELECT COUNT(*) FROM app_users WHERE id=${id}) AS canonical_app_user_count;`;
}

export function evaluateMappingPreflight(rows) {
  if (!Array.isArray(rows) || rows.length !== 1) return { ready: false };
  const counts = Object.fromEntries(COUNT_FIELDS.map((field) => [field, rows[0]?.[field]]));
  if (Object.values(counts).some((value) => typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) {
    return { ready: false };
  }
  return {
    ready: COUNT_FIELDS.every((field) => counts[field] === 1),
    counts,
  };
}

function parseArguments(args) {
  const options = { mode: null, database: null, cwd: process.cwd(), config: null, persistTo: null, wrangler: null };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--local' || arg === '--remote') {
      if (options.mode) throw new Error('Choose exactly one of --local or --remote.');
      options.mode = arg.slice(2);
    } else if (['--database', '--config', '--persist-to', '--wrangler', '--cwd'].includes(arg)) {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}.`);
      index += 1;
      const key = {
        '--database': 'database', '--config': 'config', '--persist-to': 'persistTo',
        '--wrangler': 'wrangler', '--cwd': 'cwd',
      }[arg];
      options[key] = value;
    } else {
      throw new Error('Unexpected preflight argument.');
    }
  }
  if (!options.mode || !options.database || !/^[A-Za-z0-9._-]{1,128}$/.test(options.database)) {
    throw new Error('A mode and a valid D1 database name are required.');
  }
  if (options.mode === 'local' && (!options.config || !options.persistTo)) {
    throw new Error('Local preflight requires --config and --persist-to.');
  }
  options.cwd = path.resolve(options.cwd);
  options.config = path.resolve(options.cwd, options.config || 'wrangler.jsonc');
  options.wrangler = path.resolve(options.cwd, options.wrangler || 'node_modules/.bin/wrangler');
  if (options.persistTo) options.persistTo = path.resolve(options.cwd, options.persistTo);
  return options;
}

function parseWranglerRows(stdout) {
  let payload;
  try {
    payload = JSON.parse(stdout.trim());
  } catch (error) {
    throw new Error('The read-only D1 query returned invalid JSON.', { cause: error });
  }
  const batches = Array.isArray(payload) ? payload : payload.results;
  assert.ok(Array.isArray(batches), 'Wrangler result must contain query batches');
  return batches.flatMap((batch) => Array.isArray(batch.results) ? batch.results : []);
}

export async function runMappingPreflight({ canonicalId, mode, database, cwd, config, persistTo, wrangler }) {
  const query = buildMappingPreflightQuery(canonicalId);
  assert.match(query, /^SELECT\b/i);
  assert.equal((query.match(/;/g) || []).length, 1, 'Preflight must issue exactly one statement');
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'matport-pilot-preflight-'));
  const queryPath = path.join(tempRoot, 'mapping-preflight.sql');
  try {
    await writeFile(queryPath, query, { mode: 0o600 });
    const args = ['d1', 'execute', database, mode === 'local' ? '--local' : '--remote', '--config', config];
    if (mode === 'local') args.push('--persist-to', persistTo);
    // Remote --file uses D1's import API and returns import metadata instead
    // of SELECT rows. Query mode returns the counts without importing a file.
    if (mode === 'remote') args.push('--command', query, '--json');
    else args.push('--file', queryPath, '--json');
    const result = spawnSync(wrangler, args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
      timeout: 60_000,
    });
    if (result.error || result.status !== 0) throw new Error('The read-only D1 query did not complete.');
    return evaluateMappingPreflight(parseWranglerRows(result.stdout));
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const canonicalId = process.env.MATPORT_PILOT_CANONICAL_ID;
  if (!canonicalId) throw new Error('MATPORT_PILOT_CANONICAL_ID is required.');
  const result = await runMappingPreflight({ ...options, canonicalId });
  if (result.ready) {
    process.stdout.write('READY: exactly one canonical MatMetrics app-user mapping is present. No writes made.\n');
    return;
  }
  process.stderr.write('BLOCKED: mapping is missing or conflicting. No writes made.\n');
  process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(() => {
    process.stderr.write('BLOCKED: mapping preflight could not complete. No writes made.\n');
    process.exitCode = 2;
  });
}
