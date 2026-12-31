import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildIngressConfig, summarizeIngress } from './identity-ingress-request.mjs';
const worker = 'matport-gate-identity-20261230-2350';
const probe = 'a'.repeat(32);
const ray = '0123456789abcdef';
test('allows one exact host and keeps credentials on stdin', () => {
  const anon = buildIngressConfig(worker, probe);
  assert.match(anon, /\/__identity_probe_ready\?probe=/);
  assert.doesNotMatch(anon, /Client-Secret/);
  const auth = buildIngressConfig(worker, probe, { client_id: 'a'.repeat(32), client_secret: 'b'.repeat(32) });
  assert.match(auth, /CF-Access-Client-Secret/);
  assert.throws(() => buildIngressConfig('other.example', probe));
  assert.throws(() => buildIngressConfig(worker, probe, { client_id: 'a'.repeat(32), client_secret: 'private\nheader' }));
});
test('preserves bounded status and Ray on failures without body, cookies or locations', () => {
  const raw = 'HTTP/2 403\r\ncf-ray: ' + ray + '-LHR\r\nset-cookie: private\r\nlocation: https://private.example\r\n\r\nprivate error';
  assert.deepEqual(summarizeIngress(raw, probe), { status: 403, ray, stage: null, outcome: 'unmarked_denial' });
  assert.doesNotMatch(JSON.stringify(summarizeIngress(raw, probe)), /private/);
});
test('requires matching marker and JSON for success, and records marked failures', () => {
  const raw = (status, stage, body, id = probe) => 'HTTP/2 ' + status + '\r\ncf-ray: ' + ray +
    '\r\nx-matport-probe-stage: ' + stage + '\r\nx-matport-probe-id: ' + id +
    '\r\ncontent-type: application/json\r\n\r\n' + body;
  const good = JSON.stringify({ ready: true, probe });
  assert.equal(summarizeIngress(raw(200, 'tail-ready', good), probe).outcome, 'ready');
  assert.equal(summarizeIngress(raw(200, 'tail-ready', good, 'b'.repeat(32)), probe).outcome, 'unexpected_response');
  assert.equal(summarizeIngress(raw(403, 'access-unverified', ''), probe).outcome, 'access_unverified');
  assert.equal(summarizeIngress(raw(500, 'diagnostic-failed', 'private'), probe).outcome, 'diagnostic_failed');
});

test('direct CLI invocation rejects invalid arguments without sending a request', () => {
  const script = fileURLToPath(new URL('./identity-ingress-request.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, 'invalid-worker', '--anonymous'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^Ingress diagnostic failed safely\.\n$/);
});
