import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { configureLegacyRateLimits, verifyLegacyRateLimits } from './legacy-worker-rate-limits.mjs';

const run = '20261231-1615';
const ids = { signIn: '871526312', registration: '871526313' };
const config = () => ({
  name: `matport-gate-legacy-${run}`,
  main: 'shared-app-worker.mjs',
  workers_dev: true, preview_urls: false,
  vars: {
    ENVIRONMENT: 'pilot', VERCEL_ENV: 'preview', MATPORT_REHEARSAL_RUN_ID: run,
    MATPORT_REHEARSAL_WORKERS_SUBDOMAIN: 'scheimann',
    MATPORT_REHEARSAL_EXPIRES_AT: '2026-12-31T16:45:00Z',
    MATMETRICS_AUTH_PUBLIC_URL: `https://matport-gate-legacy-${run}.scheimann.workers.dev`,
    MATMETRICS_AUTH_FRONTEND_ORIGIN: `https://matport-gate-${run}-abc123-cyanautomations-projects.vercel.app`,
    MATMETRICS_AUTH_RP_ID: `matport-gate-${run}-abc123-cyanautomations-projects.vercel.app`,
    MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME: `matport-gate-${run}`,
    MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG: 'cyanautomations-projects',
    MATMETRICS_EMAIL_PASSWORD_SIGNUP_ENABLED: 'true', MATMETRICS_AUTH_SIGNIN_ENABLED: 'true',
    MATMETRICS_REHEARSAL_FAKE_EMAILS: 'true', MATPORT_ONE_ACCOUNT_GATE_MODE: 'pilot',
  },
  d1_databases: [{ binding: 'DB', database_name: `matport-gate-app-db-${run}`,
    database_id: '11111111-1111-4111-8111-111111111111' }],
});
const expected = [
  { name: 'AUTH_SIGNIN_LIMITER', namespace_id: ids.signIn, simple: { limit: 30, period: 60 } },
  { name: 'AUTH_REGISTRATION_LIMITER', namespace_id: ids.registration, simple: { limit: 10, period: 60 } },
];

test('adds both legacy bindings to an isolated configuration without changing its input', () => {
  const base = config();
  const result = configureLegacyRateLimits(base, ids);
  assert.deepEqual(result.ratelimits, expected);
  assert.equal(base.ratelimits, undefined);
  assert.deepEqual(configureLegacyRateLimits(result, ids), result);
});

test('rejects unsafe scope, shared or invalid namespaces, and conflicting bindings', () => {
  for (const change of [
    { name: 'matmetrics-auth' },
    { vars: { ...config().vars, ENVIRONMENT: 'production' } },
    { vars: { ...config().vars, VERCEL_ENV: 'production' } },
    { vars: { ...config().vars, MATMETRICS_AUTH_PUBLIC_URL: 'https://matmetrics-teal.vercel.app' } },
    { vars: { ...config().vars, MATMETRICS_AUTH_FRONTEND_ORIGIN: 'https://matmetrics-teal.vercel.app' } },
    { routes: ['production.example/*'] },
    { vars: { ...config().vars, MATMETRICS_REHEARSAL_FAKE_EMAILS: 'false' } },
    { vars: { ...config().vars, BETTER_AUTH_SECRET: 'synthetic' } },
    { vars: { ...config().vars, MATPORT_REHEARSAL_EXPIRES_AT: '2027-01-01T16:45:00Z' } },
    { d1_databases: [{ ...config().d1_databases[0], database_name: 'matmetrics-data' }] },
    { ratelimits: [{ ...expected[0], namespace_id: '123' }, expected[1]] },
  ]) assert.throws(() => configureLegacyRateLimits({ ...config(), ...change }, ids));
  for (const signIn of ['', '0', '-1', '1.5', 'abc', ids.registration]) {
    assert.throws(() => configureLegacyRateLimits(config(), { ...ids, signIn }));
  }
});

test('requires matching rate limit types, namespaces and limits in Worker settings', () => {
  const generated = configureLegacyRateLimits(config(), ids);
  const bindings = expected.map(binding => ({ type: 'ratelimit', ...binding }));
  assert.equal(verifyLegacyRateLimits(generated, { bindings }), true);
  for (const invalid of [[], bindings.slice(0, 1), [bindings[0], bindings[0]],
    [bindings[0], { ...bindings[1], type: 'plain_text' }],
    [bindings[0], { ...bindings[1], namespace_id: ids.signIn }],
    [bindings[0], { ...bindings[1], simple: { limit: 100, period: 60 } }]]) {
    assert.throws(() => verifyLegacyRateLimits(generated, { bindings: invalid }));
  }
  assert.throws(() => verifyLegacyRateLimits(config(), { bindings }));
});

test('CLI writes a private new configuration and verifies settings without printing values', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'matport-legacy-limits-'));
  const cli = fileURLToPath(new URL('./legacy-worker-rate-limits.mjs', import.meta.url));
  const execute = promisify(execFile);
  try {
    const input = path.join(dir, 'input.json');
    const output = path.join(dir, 'output.json');
    const settings = path.join(dir, 'settings.json');
    await writeFile(input, JSON.stringify(config()));
    const result = await execute(process.execPath, [cli, 'configure', input, output, ids.signIn, ids.registration]);
    assert.equal((await stat(output)).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')).ratelimits, expected);
    assert.doesNotMatch(result.stdout + result.stderr, /871526312|871526313/);
    await assert.rejects(execute(process.execPath, [cli, 'configure', input, output, ids.signIn, ids.registration]));
    await writeFile(settings, JSON.stringify({ bindings: expected.map(binding => ({ type: 'ratelimit', ...binding })) }));
    await execute(process.execPath, [cli, 'verify', output, settings]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
