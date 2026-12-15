import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REHEARSAL_EMAIL, transferSyntheticPasskeyRecord } from './transfer-passkey-rehearsal.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const accountId = 'synthetic-rehearsal-account';

async function database(sqlFiles) {
  const db = new DatabaseSync(':memory:');
  for (const file of sqlFiles) db.exec(await readFile(path.join(root, file), 'utf8'));
  return db;
}

function sourceDatabase() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE user (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, emailVerified INTEGER NOT NULL, image TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
    CREATE TABLE account (id TEXT PRIMARY KEY, userId TEXT NOT NULL, password TEXT);
    CREATE TABLE session (id TEXT PRIMARY KEY, userId TEXT NOT NULL, token TEXT);
    CREATE TABLE passkey (id TEXT PRIMARY KEY, name TEXT, publicKey TEXT NOT NULL, userId TEXT NOT NULL, credentialID TEXT NOT NULL, counter INTEGER NOT NULL, deviceType TEXT NOT NULL, backedUp INTEGER NOT NULL, transports TEXT, createdAt INTEGER, aaguid TEXT);
    CREATE TABLE auth_identities (app_user_id TEXT NOT NULL, provider TEXT NOT NULL, provider_subject TEXT NOT NULL);
  `);
  db.prepare('INSERT INTO user VALUES (?, ?, ?, 1, NULL, 100, 100)').run(accountId, 'Synthetic rehearsal', REHEARSAL_EMAIL);
  db.prepare('INSERT INTO account VALUES (?, ?, ?)').run('password-row', accountId, 'TEST_ONLY_PASSWORD_HASH');
  db.prepare('INSERT INTO session VALUES (?, ?, ?)').run('session-row', accountId, 'TEST_ONLY_SESSION_TOKEN');
  db.prepare('INSERT INTO passkey VALUES (?, ?, ?, ?, ?, 0, ?, 1, ?, 100, NULL)')
    .run('public-record', 'iPhone passkey', 'AQID', accountId, 'credential-public-id', 'multiDevice', 'internal,hybrid');
  db.prepare('INSERT INTO auth_identities VALUES (?, ?, ?)').run(accountId, 'better-auth', accountId);
  return db;
}

function databaseApi(db) {
  return {
    query(sql) { return db.prepare(sql).all(); },
    execute(sql) { db.exec(sql); },
  };
}

test('transfers only the verified synthetic identity and its single public passkey record', async () => {
  const sourceDb = sourceDatabase();
  const targetDb = await database(['migrations/0001_better_auth.sql', 'migrations/0002_passkey.sql']);
  try {
    const result = await transferSyntheticPasskeyRecord({
      source: databaseApi(sourceDb),
      target: databaseApi(targetDb),
      accountId,
    });
    assert.deepEqual(result, { identities: 1, passkeyRecords: 1 });
    assert.deepEqual({ ...targetDb.prepare('SELECT id,name,email,emailVerified,image,createdAt,updatedAt FROM user').get() }, {
      id: accountId, name: 'Synthetic rehearsal', email: REHEARSAL_EMAIL,
      emailVerified: 1, image: null, createdAt: 100, updatedAt: 100,
    });
    assert.deepEqual({ ...targetDb.prepare('SELECT id,name,publicKey,userId,credentialID,counter,deviceType,backedUp,transports,createdAt,aaguid FROM passkey').get() }, {
      id: 'public-record', name: 'iPhone passkey', publicKey: 'AQID', userId: accountId,
      credentialID: 'credential-public-id', counter: 0, deviceType: 'multiDevice',
      backedUp: 1, transports: 'internal,hybrid', createdAt: 100, aaguid: null,
    });
    assert.equal(targetDb.prepare('SELECT count(*) AS count FROM account').get().count, 0);
    assert.equal(targetDb.prepare('SELECT count(*) AS count FROM session').get().count, 0);
    assert.equal(targetDb.prepare('SELECT count(*) AS count FROM passkey WHERE userId <> ?').get(accountId).count, 0);
  } finally {
    sourceDb.close();
    targetDb.close();
  }
});

test('rejects wrong-account, unverified, split identity and multiple-key sources before writing', async () => {
  const cases = [
    (db) => db.prepare('UPDATE user SET email = ?').run('someone-else@example.test'),
    (db) => db.prepare('UPDATE user SET emailVerified = 0').run(),
    (db) => db.prepare('UPDATE auth_identities SET provider_subject = ?').run('different-canonical-id'),
    (db) => db.prepare('INSERT INTO passkey SELECT ?,name,publicKey,userId,?,counter,deviceType,backedUp,transports,createdAt,aaguid FROM passkey LIMIT 1').run('second-public-record', 'second-credential'),
  ];
  for (const [index, mutate] of cases.entries()) {
    const sourceDb = sourceDatabase();
    const targetDb = await database(['migrations/0001_better_auth.sql', 'migrations/0002_passkey.sql']);
    try {
      mutate(sourceDb);
      await assert.rejects(() => transferSyntheticPasskeyRecord({
        source: databaseApi(sourceDb), target: databaseApi(targetDb), accountId,
      }), undefined, `mutation ${index} should be rejected`);
      assert.equal(targetDb.prepare('SELECT count(*) AS count FROM user').get().count, 0);
      assert.equal(targetDb.prepare('SELECT count(*) AS count FROM passkey').get().count, 0);
    } finally {
      sourceDb.close();
      targetDb.close();
    }
  }
});

test('refuses a non-empty MatPort target', async () => {
  const sourceDb = sourceDatabase();
  const targetDb = await database(['migrations/0001_better_auth.sql', 'migrations/0002_passkey.sql']);
  targetDb.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?, ?, ?, 1, 1, 1)')
    .run('unexpected-user', 'Unexpected', 'unexpected@example.test');
  try {
    await assert.rejects(() => transferSyntheticPasskeyRecord({
      source: databaseApi(sourceDb), target: databaseApi(targetDb), accountId,
    }), /not empty/);
    assert.equal(targetDb.prepare('SELECT count(*) AS count FROM user').get().count, 1);
  } finally {
    sourceDb.close();
    targetDb.close();
  }
});

test('uses the isolated MatPort Worker, disposable D1 and pinned origin/RP without enrolment', async () => {
  const config = JSON.parse(await readFile(path.join(root, 'wrangler.rehearsal.jsonc'), 'utf8'));
  assert.equal(config.name, 'matport-auth-rehearsal');
  assert.equal(config.workers_dev, true);
  assert.equal(config.preview_urls, false);
  assert.equal(config.routes, undefined);
  assert.deepEqual(config.d1_databases, [{
    binding: 'DB',
    database_name: 'matport-auth-rehearsal',
    database_id: '00000000-0000-0000-0000-000000000102',
    migrations_dir: 'migrations',
  }]);
  assert.deepEqual(config.vars, {
    ENVIRONMENT: 'production',
    AUTH_PUBLIC_URL: 'https://matmetrics-teal.vercel.app',
    AUTH_FRONTEND_ORIGIN: 'https://matmetrics-teal.vercel.app',
    AUTH_RP_ID: 'matmetrics-teal.vercel.app',
    AUTH_ISSUER: 'https://matport-auth-rehearsal.invalid',
    AUTH_AUDIENCE: 'matport-passkey-rehearsal',
    AUTH_SIGNUP_ENABLED: 'false',
    AUTH_PASSKEY_ENROLMENT_ENABLED: 'false',
  });
});
