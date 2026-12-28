import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { evaluatePreviewCredentials } from './preview-credential-preflight.mjs';

const valid = () => ({
  MATPORT_REHEARSAL_ACCESS_CLIENT_ID: 'synthetic-client.access',
  MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET: 'synthetic-access-secret',
  MATMETRICS_INTERNAL_API_SECRET: 'synthetic-data-secret',
  MATMETRICS_AUTH_HANDOFF_SECRET: 'h'.repeat(32),
  MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN: 'o'.repeat(43),
});

test('accepts a complete synthetic preview credential set', () => {
  assert.deepEqual(evaluatePreviewCredentials(valid()), { ready: true, missing: [], invalid: [] });
});

test('requires each preview credential, including the history readiness token', () => {
  for (const key of Object.keys(valid())) {
    const env = valid();
    delete env[key];
    assert.deepEqual(evaluatePreviewCredentials(env), { ready: false, missing: [key], invalid: [] });
    env[key] = '  ';
    assert.deepEqual(evaluatePreviewCredentials(env), { ready: false, missing: [key], invalid: [] });
  }
});

test('rejects malformed readiness and short handoff credentials without returning values', () => {
  const env = { ...valid(), MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN: 'bad token',
    MATMETRICS_AUTH_HANDOFF_SECRET: 'short' };
  assert.deepEqual(evaluatePreviewCredentials(env), { ready: false, missing: [],
    invalid: ['MATMETRICS_AUTH_HANDOFF_SECRET', 'MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN'] });
  for (const length of [42, 129]) {
    assert.equal(evaluatePreviewCredentials({ ...valid(),
      MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN: 'x'.repeat(length) }).ready, false);
  }
});

test('CLI reports only fixed variable names and status', () => {
  const env = { ...valid(), MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET: 'DO-NOT-PRINT-THIS\nVALUE' };
  delete env.MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN;
  const result = spawnSync(process.execPath, [new URL('./preview-credential-preflight.mjs', import.meta.url).pathname],
    { env, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /DO-NOT-PRINT|synthetic-|h{32}|o{43}/);
  assert.match(result.stdout + result.stderr, /MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN/);
  assert.match(result.stdout + result.stderr, /MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET/);
});
