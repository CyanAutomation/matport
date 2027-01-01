import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyIsolatedWorkerBindings } from './isolated-worker-bindings.mjs';

const run = '20270101-1200';
const databases = {
  identity: '11111111-1111-4111-8111-111111111111',
  app: '22222222-2222-4222-8222-222222222222',
  keiko: '33333333-3333-4333-8333-333333333333',
};
const namespaces = { signIn: '101', registration: '102', sessionRead: '103', sessionWrite: '104', backupWrite: '105' };
const secretNames = {
  identity: ['BETTER_AUTH_SECRET', 'PILOT_INBOX_TOKEN', 'AUTH_PILOT_CANONICAL_ID'],
  legacy: ['BETTER_AUTH_SECRET', 'RESEND_API_KEY', 'MATPORT_GATE_CANONICAL_ID'],
  data: ['MATMETRICS_INTERNAL_API_SECRET', 'MATMETRICS_BACKGROUND_EXECUTOR_SECRET'],
  keiko: ['AUTH_PILOT_CANONICAL_ID', 'MATPORT_REHEARSAL_ACCESS_CLIENT_ID', 'MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET'],
};
function fixture() {
  const workers = Object.fromEntries(Object.entries(secretNames).map(([role, secrets]) => [role, {
    name: `matport-gate-${role}-${run}`,
    bindings: [
      { name: 'DB', type: 'd1', database_id: databases[role === 'legacy' || role === 'data' ? 'app' : role] },
      ...secrets.map(name => ({ name, type: 'secret_text' })),
    ],
  }]));
  const limit = (name, namespace_id, limit) => ({ name, type: 'ratelimit', namespace_id, simple: { limit, period: 60 } });
  workers.legacy.bindings.push(limit('AUTH_SIGNIN_LIMITER', '101', 30), limit('AUTH_REGISTRATION_LIMITER', '102', 10));
  workers.keiko.bindings.push(limit('SESSION_READ_LIMITER', '103', 300),
    limit('SESSION_WRITE_LIMITER', '104', 120), limit('BACKUP_WRITE_LIMITER', '105', 10));
  return { run, databases: { ...databases }, namespaces: { ...namespaces }, workers };
}

test('verifies the four isolated Worker binding contracts without secret values', () => {
  assert.equal(verifyIsolatedWorkerBindings(fixture()), true);
});

test('rejects missing, duplicate, mistyped and cross-bound resources', () => {
  for (const mutate of [
    x => { x.databases.keiko = x.databases.app; },
    x => { x.namespaces.backupWrite = x.namespaces.signIn; },
    x => { x.workers.identity.bindings[0].database_id = x.databases.app; },
    x => { x.workers.legacy.bindings = x.workers.legacy.bindings.filter(b => b.name !== 'AUTH_SIGNIN_LIMITER'); },
    x => { x.workers.legacy.bindings.push(x.workers.legacy.bindings.at(-1)); },
    x => { x.workers.keiko.bindings.find(b => b.name === 'SESSION_READ_LIMITER').simple.limit = 301; },
    x => { x.workers.keiko.bindings = x.workers.keiko.bindings.filter(b => b.name !== 'BACKUP_WRITE_LIMITER'); },
    x => { x.workers.data.bindings.find(b => b.name === 'MATMETRICS_INTERNAL_API_SECRET').type = 'plain_text'; },
    x => { x.workers.legacy.name = 'matmetrics-auth'; },
    x => { x.workers.data.bindings.push({ name: 'OTHER', type: 'd1', database_id: x.databases.identity }); },
  ]) {
    const input = fixture(); mutate(input);
    assert.throws(() => verifyIsolatedWorkerBindings(input), /invalid_isolated_bindings/);
  }
});
