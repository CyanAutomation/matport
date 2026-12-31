import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeTailLine } from './identity-diagnostic-tail.mjs';
const worker = 'matport-gate-identity-20261230-1540';
const probe = 'a'.repeat(32);
test('reports a bounded invocation exception without the URL or query secrets', () => {
  const line = `GET https://${worker}.scheimann.workers.dev/__identity_probe_ready?probe=${probe} - Exception Thrown @ 12:00`;
  assert.deepEqual(summarizeTailLine(line, worker), { event: 'invocation_outcome', probe, outcome: 'exception' });
  assert.equal(summarizeTailLine(line.replace('scheimann', 'other'), worker), null);
  assert.equal(summarizeTailLine(line.replace(`probe=${probe}`, `probe=${probe}&secret=private`), worker), null);
});
test('accepts only validated structured events and strips all extra fields', () => {
  const line = '  (log) ' + JSON.stringify({ event: 'identity_probe_exception', probe, ray: '0123456789abcdef', stage: 'ready', kind: 'type_error', message: 'private' });
  assert.deepEqual(summarizeTailLine(line, worker), { event: 'identity_probe_exception', probe, ray: '0123456789abcdef', stage: 'ready', kind: 'type_error' });
  assert.equal(summarizeTailLine('TypeError: private token', worker), null);
  assert.equal(summarizeTailLine(line.replace('type_error', 'private'), worker), null);
});
test('recognizes connection state without exposing arbitrary output', () => {
  assert.deepEqual(summarizeTailLine(`Connected to ${worker}, waiting for logs...`, worker), { event: 'tail_connected' });
  assert.deepEqual(summarizeTailLine(`Reconnected to ${worker}.`, worker), { event: 'tail_reconnected' });
  assert.equal(summarizeTailLine('secret stack line', worker), null);
});
test('captures fixed ingress reasons and drops arbitrary error text', () => {
  const base = { event: 'identity_ingress_result', probe, ray: '0123456789abcdef',
    stage: 'ready', status: 403, reason: 'missing_context', message: 'private' };
  const line = '  (log) ' + JSON.stringify(base);
  assert.deepEqual(summarizeTailLine(line, worker), {
    event: base.event, probe, ray: base.ray, stage: 'ready', status: 403, reason: 'missing_context',
  });
  assert.equal(summarizeTailLine('  (log) ' + JSON.stringify({ ...base, reason: 'private' }), worker), null);
});
