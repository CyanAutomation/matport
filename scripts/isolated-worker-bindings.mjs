// Verify a locally supplied, metadata-only readback. Never print binding values.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const secrets = {
  identity: ['BETTER_AUTH_SECRET', 'PILOT_INBOX_TOKEN', 'AUTH_PILOT_CANONICAL_ID'],
  legacy: ['BETTER_AUTH_SECRET', 'RESEND_API_KEY', 'MATPORT_GATE_CANONICAL_ID'],
  data: ['MATMETRICS_INTERNAL_API_SECRET', 'MATMETRICS_BACKGROUND_EXECUTOR_SECRET'],
  keiko: ['AUTH_PILOT_CANONICAL_ID', 'MATPORT_REHEARSAL_ACCESS_CLIENT_ID', 'MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET'],
};
const databaseRole = { identity: 'identity', legacy: 'app', data: 'app', keiko: 'keiko' };
const limits = {
  legacy: [['AUTH_SIGNIN_LIMITER', 'signIn', 30], ['AUTH_REGISTRATION_LIMITER', 'registration', 10]],
  keiko: [['SESSION_READ_LIMITER', 'sessionRead', 300], ['SESSION_WRITE_LIMITER', 'sessionWrite', 120],
    ['BACKUP_WRITE_LIMITER', 'backupWrite', 10]],
};
const check = (...conditions) => {
  if (!conditions.every(Boolean)) throw new Error('invalid_isolated_bindings');
};
const uuid = value => typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const namespace = value => typeof value === 'string' && /^[1-9]\d*$/.test(value) &&
  Number.isSafeInteger(Number(value));

function verifyDatabase(role, bindings, databases) {
  const db = bindings.filter(b => b.type === 'd1');
  check(db.length === 1);
  check(db[0].name === 'DB', db[0].database_id === databases[databaseRole[role]]);
}

function verifySecrets(role, bindings) {
  const actual = bindings.filter(b => b.type === 'secret_text');
  check(actual.length === secrets[role].length,
    secrets[role].every(name => actual.some(b => b.name === name)));
}

function matchesLimit(bindings, namespaces, [name, key, limit]) {
  const binding = bindings.find(b => b.name === name);
  return Boolean(binding && binding.namespace_id === namespaces[key] &&
    isDeepStrictEqual(binding.simple, { limit, period: 60 }));
}

function verifyLimits(role, bindings, namespaces) {
  const expected = limits[role] ?? [];
  const actual = bindings.filter(b => b.type === 'ratelimit');
  check(actual.length === expected.length, expected.every(limit => matchesLimit(actual, namespaces, limit)));
}

function verifyWorker(role, worker, run, databases, namespaces) {
  check(worker?.name === `matport-gate-${role}-${run}`, Array.isArray(worker?.bindings));
  const bindings = worker.bindings;
  check(bindings.every(b => b && typeof b.name === 'string' && typeof b.type === 'string'));
  check(new Set(bindings.map(b => b.name)).size === bindings.length);
  verifyDatabase(role, bindings, databases);
  verifySecrets(role, bindings);
  verifyLimits(role, bindings, namespaces);
}

export function verifyIsolatedWorkerBindings(input) {
  const { run, databases, namespaces, workers } = input ?? {};
  check(typeof run === 'string', /^\d{8}-\d{4}$/.test(run ?? ''), databases, namespaces, workers);
  const dbIds = ['identity', 'app', 'keiko'].map(key => databases[key]);
  const nsIds = ['signIn', 'registration', 'sessionRead', 'sessionWrite', 'backupWrite'].map(key => namespaces[key]);
  check(dbIds.every(uuid), nsIds.every(namespace));
  check(new Set(dbIds.map(id => id.toLowerCase())).size === 3, new Set(nsIds).size === 5);
  for (const role of Object.keys(secrets)) verifyWorker(role, workers[role], run, databases, namespaces);
  return true;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    check(process.argv.length === 3);
    verifyIsolatedWorkerBindings(JSON.parse(await readFile(process.argv[2], 'utf8')));
    console.log('Isolated Worker bindings verified.');
  } catch {
    console.error('Isolated Worker bindings rejected.');
    process.exitCode = 1;
  }
}
