import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReadinessConfig, summarizeReadiness } from './identity-readiness-request.mjs';
const worker = 'matport-gate-identity-20261230-1554';
const probe = 'a'.repeat(32);
const ray = '0123456789abcdef';
test('builds exactly one fixed-host readiness request with credentials on stdin', () => {
  const config = buildReadinessConfig(worker, probe, { client_id: 'a'.repeat(32), client_secret: 'b'.repeat(32) });
  assert.match(config, /https:\/\/matport-gate-identity-20261230-1554\.scheimann\.workers\.dev\/__identity_probe_ready/);
  assert.throws(() => buildReadinessConfig('other.example', probe, { client_id: 'a'.repeat(32), client_secret: 'b'.repeat(32) }));
  assert.throws(() => buildReadinessConfig(worker, probe, { client_id: 'a'.repeat(32), client_secret: 'bad\nheader' }));
});
test('reports only bounded status, Ray, stage and verification', () => {
  const raw = `HTTP/2 200\r\ncontent-type: application/json\r\ncf-ray: ${ray}-MAD\r\nx-matport-probe-stage: tail-ready\r\nx-matport-probe-id: ${probe}\r\nset-cookie: private\r\n\r\n{"ready":true,"probe":"${probe}"}`;
  assert.deepEqual(summarizeReadiness(raw, probe), { status: 200, ray, stage: 'tail-ready', verified: true });
  assert.equal(summarizeReadiness(raw, 'b'.repeat(32)).verified, false);
  assert.deepEqual(summarizeReadiness('HTTP/2 500\r\ncf-ray: '+ray+'\r\n\r\nprivate stack', probe),
    { status: 500, ray, stage: null, verified: false });
});
