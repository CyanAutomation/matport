import test from 'node:test';
import assert from 'node:assert/strict';
import ingressWorker, { createIngressOnlyWorker } from '../rehearsal/identity-ingress-only.mjs';

const host = 'matport-gate-identity-20261230-2350.scheimann.workers.dev';
const probe = 'a'.repeat(32);
const ray = '0123456789abcdef';
const now = Date.parse('2026-12-30T23:55:00Z');
const env = { ENVIRONMENT: 'pilot', IDENTITY_PROBE_ONLY: 'true', PROBE_HOST: host,
  PROBE_EXPIRES_AT: '2026-12-31T00:15:00Z', ACCESS_AUD: 'b'.repeat(64) };
function request({ hostname = host, path = '/__identity_probe_ready?probe=' + probe, assertion = true } = {}) {
  return new Request('https://' + hostname + path, { headers: {
    'cf-ray': ray + '-LHR', ...(assertion ? { 'cf-access-jwt-assertion': 'private-jwt' } : {}),
  } });
}
function setup() {
  const logs = [];
  return { logs, worker: createIngressOnlyWorker({ now: () => now, log: x => logs.push(x) }) };
}
test('accepts only an exact protected synthetic request and emits safe correlated evidence', async () => {
  assert.equal(typeof ingressWorker.fetch, 'function');
  const { worker, logs } = setup();
  const response = await worker.fetch(request(), env, { access: { aud: env.ACCESS_AUD } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ready: true, probe });
  assert.equal(response.headers.get('x-matport-probe-stage'), 'tail-ready');
  assert.equal(logs.length, 2);
  assert.equal(logs[1].reason, 'verified');
  assert.equal(logs[1].ray, ray);
  assert.doesNotMatch(JSON.stringify(logs), /private-jwt/);
});
test('reports fixed reasons for missing context, wrong audience and missing assertion', async () => {
  for (const [assertion, context, reason] of [
    [true, {}, 'missing_context'],
    [true, { access: { aud: 'private-other-audience' } }, 'audience_mismatch'],
    [false, { access: { aud: env.ACCESS_AUD } }, 'missing_assertion'],
  ]) {
    const { worker, logs } = setup();
    const response = await worker.fetch(request({ assertion }), env, context);
    assert.equal(response.status, 403);
    assert.equal(logs.at(-1).reason, reason);
    assert.doesNotMatch(JSON.stringify(logs), /private/);
  }
});
test('fails closed on other hosts, routes, bindings, environments and expiry', async () => {
  for (const [req, config] of [
    [request({ hostname: 'other.example' }), env],
    [request({ path: '/healthz?probe=' + probe }), env],
    [request({ path: '/__identity_probe_ready?probe=' + probe + '&extra=private' }), env],
    [request(), { ...env, DB: {} }],
    [request(), { ...env, ENVIRONMENT: 'production' }],
    [request(), { ...env, PROBE_EXPIRES_AT: '2026-12-30T23:54:00Z' }],
    [request(), { ...env, PROBE_EXPIRES_AT: '2026-12-31T01:00:00Z' }],
  ]) {
    const { worker, logs } = setup();
    assert.equal((await worker.fetch(req, config, { access: { aud: env.ACCESS_AUD } })).status, 404);
    assert.deepEqual(logs, []);
  }
});
test('captures thrown errors as fixed categories without messages or stacks', async () => {
  const logs = [];
  const worker = createIngressOnlyWorker({ now: () => now, log: x => logs.push(x),
    respond: () => { throw new TypeError('private-secret'); } });
  const response = await worker.fetch(request(), env, { access: { aud: env.ACCESS_AUD } });
  assert.equal(response.status, 500);
  assert.equal(response.headers.get('x-matport-probe-stage'), 'diagnostic-failed');
  assert.equal(logs.at(-1).reason, 'type_error');
  assert.doesNotMatch(JSON.stringify(logs) + await response.text(), /private-secret|stack/);
});
