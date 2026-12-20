import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { evaluateMappingPreflight } from './identity-pilot-preflight.mjs';

const matportRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const matmetricsRoot = path.resolve(process.env.MATMETRICS_CHECKOUT || path.join(matportRoot, '..', 'matmetrics'));
const metricsMigrations = path.join(matmetricsRoot, 'workers/matmetrics-data/migrations');
const now = 1_800_000_000_000;
const syntheticUsers = [
  { id: 'synthetic-split-user-a', name: 'Synthetic Account A', email: 'split-a@example.test' },
  { id: 'synthetic-split-user-b', name: 'Synthetic Account B', email: 'split-b@example.test' },
  { id: 'synthetic-split-user-c', name: 'Synthetic Account C', email: 'split-c@example.test' },
];

test('mapping preflight rejects malformed count values', () => {
  const validCounts = {
    subject_mapping_count: 1,
    canonical_app_mapping_count: 1,
    exact_mapping_count: 1,
    canonical_app_user_count: 1,
  };
  assert.equal(evaluateMappingPreflight([validCounts]).ready, true);

  for (const malformed of [true, '1', [1], null, Number.NaN, Number.POSITIVE_INFINITY, 1.5, -1]) {
    assert.equal(
      evaluateMappingPreflight([{ ...validCounts, exact_mapping_count: malformed }]).ready,
      false,
      `malformed count ${String(malformed)} must not produce READY`,
    );
  }
});

function sql(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function resultBatches(stdout) {
  let payload;
  try {
    payload = JSON.parse(stdout.trim());
  } catch (error) {
    throw new Error('Wrangler did not return JSON for a local D1 query.', { cause: error });
  }
  const batches = Array.isArray(payload) ? payload : payload.results;
  assert.ok(Array.isArray(batches), 'Wrangler D1 JSON response must contain result batches');
  return batches.map((batch) => Array.isArray(batch.results) ? batch.results : []);
}

function parseJsonArrays(resultRows, keys) {
  assert.equal(resultRows.length, 1, 'Snapshot query should return one row');
  return Object.fromEntries(keys.map((key) => [key, JSON.parse(resultRows[0][key] || '[]')]));
}

test('splits canonical identities from MatMetrics app mappings and reconciles rollback safely', async (t) => {
  const wrangler = path.join(matportRoot, 'node_modules/.bin/wrangler');
  const matmetricsSchema = path.join(metricsMigrations, '0003_better_auth_identity.sql');
  const matmetricsTrigger = path.join(metricsMigrations, '0005_better_auth_identity_trigger.sql');
  const matmetricsAppData = path.join(metricsMigrations, '0001_initial.sql');
  const matportSchema = [
    path.join(matportRoot, 'migrations/0001_better_auth.sql'),
    path.join(matportRoot, 'migrations/0002_passkey.sql'),
  ];
  const matmetricsAppFixture = path.join(matportRoot, 'test/fixtures/identity-split/matmetrics-app.sql');
  for (const source of [matmetricsSchema, matmetricsTrigger, matmetricsAppData, ...matportSchema, matmetricsAppFixture, wrangler]) {
    await assert.doesNotReject(() => readFile(source), `Missing local rehearsal input: ${source}`);
  }

  const tempRoot = await mkdtemp(path.join(tmpdir(), 'matport-identity-split-'));
  const configPath = path.join(tempRoot, 'wrangler.jsonc');
  const statePath = path.join(tempRoot, 'd1-state');
  const runId = randomUUID().replaceAll('-', '').slice(0, 12);
  const databases = {
    legacy: `matmetrics-legacy-${runId}`,
    identity: `matport-identity-${runId}`,
    app: `matmetrics-app-${runId}`,
  };
  const config = {
    name: 'matport-identity-split-local-rehearsal',
    main: path.join(matportRoot, 'rehearsal/worker.ts'),
    compatibility_date: '2026-12-05',
    d1_databases: [
      { binding: 'LEGACY', database_name: databases.legacy, database_id: randomUUID() },
      { binding: 'MATPORT_IDENTITY', database_name: databases.identity, database_id: randomUUID() },
      { binding: 'MATMETRICS_APP', database_name: databases.app, database_id: randomUUID() },
    ],
  };
  await writeFile(configPath, JSON.stringify(config, null, 2));

  const execute = async (database, statement, { expectFailure = false } = {}) => {
    const sqlPath = path.join(tempRoot, `query-${randomUUID()}.sql`);
    await writeFile(sqlPath, statement);
    const result = spawnSync(wrangler, [
      'd1', 'execute', database, '--local', '--config', configPath,
      '--persist-to', statePath, '--file', sqlPath, '--json',
    ], {
      cwd: matportRoot,
      env: {
        ...process.env,
        XDG_CONFIG_HOME: path.join(tempRoot, 'xdg-config'),
        WRANGLER_LOG_PATH: path.join(tempRoot, 'wrangler.log'),
        WRANGLER_SEND_METRICS: 'false',
      },
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await rm(sqlPath, { force: true });
    if (result.error || result.status !== 0) {
      const detail = [result.stderr, result.stdout]
        .filter(Boolean)
        .join('\n')
        .replace(/\u001b\[[0-9;]*m/g, '')
        .trim();
      if (expectFailure) return detail;
      throw new Error(`Local D1 command failed for ${database}.${detail ? `\n${detail.slice(-2_000)}` : ''}`);
    }
    if (expectFailure) assert.fail('Expected local D1 command to reject a conflicting or frozen write.');
    return resultBatches(result.stdout);
  };
  const query = async (database, statement) => (await execute(database, statement))[0] || [];
  const pilotPreflight = (canonicalId) => {
    const result = spawnSync(process.execPath, [
      path.join(matportRoot, 'scripts/identity-pilot-preflight.mjs'),
      '--local', '--database', databases.app,
      '--config', configPath,
      '--persist-to', statePath,
      '--wrangler', wrangler,
    ], {
      cwd: matportRoot,
      env: {
        ...process.env,
        MATPORT_PILOT_CANONICAL_ID: canonicalId,
        WRANGLER_SEND_METRICS: 'false',
      },
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    });
    return { ready: result.status === 0, exitCode: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
  };
  const readSnapshot = async (database, tables) => {
    const fields = tables.map(({ name, from, select }) => `COALESCE((SELECT json_group_array(json_object(${select})) FROM ${from || name}), '[]') AS ${name}`).join(',\n');
    const snapshot = parseJsonArrays(await query(database, `SELECT ${fields};`), tables.map(({ name }) => name));
    for (const values of Object.values(snapshot)) {
      values.sort((a, b) => String(a.id ?? a.app_user_id ?? a.user_id).localeCompare(String(b.id ?? b.app_user_id ?? b.user_id)));
    }
    return snapshot;
  };
  const userFields = "'id',id,'name',name,'email',email,'emailVerified',emailVerified,'image',image,'createdAt',createdAt,'updatedAt',updatedAt";
  const mappingFields = "'id',id,'app_user_id',app_user_id,'provider',provider,'provider_subject',provider_subject,'created_at',created_at";
  const appUserFields = "'id',id,'created_at',created_at,'updated_at',updated_at";
  const preferenceFields = "'user_id',user_id,'preferences_json',preferences_json,'revision',revision,'updated_at',updated_at";
  const overrideFields = "'user_id',user_id,'plugin_id',plugin_id,'enabled',enabled,'updated_at',updated_at";
  try {
    const [legacyInitial, legacyIdentity, legacyTrigger, matportUser, matportPasskey, appFixture] = await Promise.all([
      readFile(matmetricsAppData, 'utf8'),
      readFile(matmetricsSchema, 'utf8'),
      readFile(matmetricsTrigger, 'utf8'),
      readFile(matportSchema[0], 'utf8'),
      readFile(matportSchema[1], 'utf8'),
      readFile(matmetricsAppFixture, 'utf8'),
    ]);
    const seedSql = syntheticUsers.map((user, index) => [
      `INSERT INTO user(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES (${sql(user.id)},${sql(user.name)},${sql(user.email)},1,NULL,${now + index},${now + index});`,
      `INSERT INTO user_preferences(user_id,preferences_json,revision,updated_at) VALUES (${sql(user.id)},${sql(JSON.stringify({ theme: index === 1 ? 'dark' : 'light', source: 'synthetic' }))},${index + 1},${now + index});`,
      `INSERT INTO plugin_enabled_overrides(user_id,plugin_id,enabled,updated_at) VALUES (${sql(user.id)},'rehearsal-plugin',${index === 1 ? 1 : 0},${now + index});`,
    ].join('\n')).join('\n');

    // Build the old MatMetrics shape from its real migrations, including the
    // trigger that atomically made the old user and mapping rows.
    await execute(databases.legacy, `${legacyInitial}\n${legacyIdentity}\n${legacyTrigger}\n${seedSql}`);
    // MatPort uses its actual Better Auth D1 schema. The third D1 contains only
    // MatMetrics-owned mappings and app data after the split.
    await execute(databases.identity, `${matportUser}\n${matportPasskey}`);
    await execute(databases.app, appFixture);

    const legacy = await readSnapshot(databases.legacy, [
      { name: 'users', from: 'user', select: userFields },
      { name: 'mappings', from: 'auth_identities', select: mappingFields },
      { name: 'app_users', select: appUserFields },
      { name: 'preferences', from: 'user_preferences', select: preferenceFields },
      { name: 'overrides', from: 'plugin_enabled_overrides', select: overrideFields },
    ]);
    assert.equal(legacy.users.length, syntheticUsers.length);
    assert.equal(legacy.mappings.length, syntheticUsers.length, 'the real MatMetrics trigger should create one mapping per synthetic identity');
    for (const user of legacy.users) {
      assert.equal(legacy.mappings.filter((mapping) => mapping.app_user_id === user.id && mapping.provider_subject === user.id).length, 1);
    }

    const profileBackfill = legacy.users.map((user) =>
      `INSERT INTO user(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES (${sql(user.id)},${sql(user.name)},${sql(user.email)},${user.emailVerified},${user.image === null ? 'NULL' : sql(user.image)},${user.createdAt},${user.updatedAt});`,
    ).join('\n');
    const appDataBackfill = [
      ...legacy.app_users.map((user) => `INSERT INTO app_users(id,created_at,updated_at) VALUES (${sql(user.id)},${user.created_at},${user.updated_at}) ON CONFLICT(id) DO NOTHING;`),
      ...legacy.preferences.map((row) => `INSERT INTO user_preferences(user_id,preferences_json,revision,updated_at) VALUES (${sql(row.user_id)},${sql(row.preferences_json)},${row.revision},${row.updated_at});`),
      ...legacy.overrides.map((row) => `INSERT INTO plugin_enabled_overrides(user_id,plugin_id,enabled,updated_at) VALUES (${sql(row.user_id)},${sql(row.plugin_id)},${row.enabled},${row.updated_at});`),
    ].join('\n');
    await execute(databases.identity, profileBackfill);
    await execute(databases.app, appDataBackfill);

    const target = await readSnapshot(databases.identity, [{ name: 'users', from: 'user', select: userFields }]);
    assert.deepEqual(target.users, legacy.users, 'MatPort backfill must preserve canonical IDs and profile fields');
    const appTables = await query(databases.app, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;");
    assert.equal(appTables.some((table) => table.name === 'user'), false, 'MatMetrics post-split D1 must not own Better Auth user rows');

    const mappingsFromMatPort = legacy.users.map((user) => {
      const source = legacy.mappings.find((mapping) => mapping.app_user_id === user.id);
      assert.ok(source && source.provider_subject === user.id, `MatMetrics source mapping for ${user.id} must be canonical`);
      return source;
    });
    const mappingSql = (mapping) => `INSERT INTO app_users(id,created_at,updated_at) VALUES (${sql(mapping.app_user_id)},${now},${now}) ON CONFLICT(id) DO NOTHING;\nINSERT INTO auth_identities(id,app_user_id,provider,provider_subject,created_at) VALUES (${sql(mapping.id)},${sql(mapping.app_user_id)},'better-auth',${sql(mapping.provider_subject)},${mapping.created_at}) ON CONFLICT(provider,provider_subject) DO NOTHING;`;

    // MatMetrics has its app-user rows and app data, but a process interruption
    // leaves the first mapping absent. Replaying the canonical ID manifest must
    // converge without creating duplicates.
    await execute(databases.app, mappingSql(mappingsFromMatPort[0]));
    await execute(databases.app, mappingsFromMatPort.map(mappingSql).join('\n'));
    await execute(databases.app, mappingsFromMatPort.map(mappingSql).join('\n'));
    const postRetry = await readSnapshot(databases.app, [
      { name: 'app_users', select: appUserFields },
      { name: 'mappings', from: 'auth_identities', select: mappingFields },
      { name: 'preferences', from: 'user_preferences', select: preferenceFields },
      { name: 'overrides', from: 'plugin_enabled_overrides', select: overrideFields },
    ]);
    assert.equal(postRetry.app_users.length, syntheticUsers.length);
    assert.equal(postRetry.mappings.length, syntheticUsers.length, 'retries must leave one app-user mapping per canonical ID');
    assert.deepEqual(postRetry.preferences, legacy.preferences, 'application data must remain attached to the original canonical IDs');
    assert.deepEqual(postRetry.overrides, legacy.overrides);
    for (const mapping of postRetry.mappings) {
      assert.equal(mapping.app_user_id, mapping.provider_subject);
      assert.ok(legacy.users.some((user) => user.id === mapping.app_user_id));
    }

    const preflightBefore = await readSnapshot(databases.app, [
      { name: 'app_users', select: appUserFields },
      { name: 'mappings', from: 'auth_identities', select: mappingFields },
    ]);
    for (const user of syntheticUsers) {
      const result = await pilotPreflight(user.id);
      assert.equal(result.ready, true, 'one exact synthetic canonical mapping passes the pilot gate');
      assert.match(result.output, /READY: exactly one canonical MatMetrics app-user mapping is present/);
      assert.equal(result.output.includes(user.id), false, 'preflight output must not reveal the canonical ID');
    }

    const missingUser = syntheticUsers[1];
    const missingMapping = mappingsFromMatPort.find((mapping) => mapping.provider_subject === missingUser.id);
    await execute(databases.app, `DELETE FROM auth_identities WHERE provider='better-auth' AND provider_subject=${sql(missingUser.id)};`);
    const missingBeforePreflight = await readSnapshot(databases.app, [
      { name: 'app_users', select: appUserFields },
      { name: 'mappings', from: 'auth_identities', select: mappingFields },
    ]);
    const missingPreflight = await pilotPreflight(missingUser.id);
    assert.equal(missingPreflight.ready, false, 'a missing mapping blocks the pilot');
    assert.equal(missingPreflight.exitCode, 1);
    assert.match(missingPreflight.output, /BLOCKED: mapping is missing or conflicting/);
    assert.equal(missingPreflight.output.includes(missingUser.id), false, 'blocked output must not reveal the canonical ID');
    assert.deepEqual(await readSnapshot(databases.app, [
      { name: 'app_users', select: appUserFields },
      { name: 'mappings', from: 'auth_identities', select: mappingFields },
    ]), missingBeforePreflight, 'a blocked preflight does not repair or create mappings');
    await execute(databases.app, mappingSql(missingMapping));

    const conflictUser = syntheticUsers[0];
    const conflictingMapping = mappingsFromMatPort.find((mapping) => mapping.provider_subject === conflictUser.id);
    await execute(databases.app,
      `INSERT INTO app_users(id,created_at,updated_at) VALUES ('synthetic-other-app-user',${now},${now});`,
    );
    const conflict = await execute(databases.app,
      `INSERT INTO auth_identities(id,app_user_id,provider,provider_subject,created_at) VALUES ('synthetic-conflicting-link','synthetic-other-app-user','better-auth',${sql(syntheticUsers[0].id)},${now});`,
      { expectFailure: true },
    );
    assert.match(conflict, /IDENTITY_MAPPING_CONFLICT/, 'conflicting provider links must fail with a clear error');
    await execute(databases.app,
      `UPDATE auth_identities SET app_user_id='synthetic-other-app-user' WHERE provider='better-auth' AND provider_subject=${sql(conflictUser.id)};`,
    );
    const conflictBeforePreflight = await readSnapshot(databases.app, [
      { name: 'app_users', select: appUserFields },
      { name: 'mappings', from: 'auth_identities', select: mappingFields },
    ]);
    const conflictPreflight = await pilotPreflight(conflictUser.id);
    assert.equal(conflictPreflight.ready, false, 'a mapping attached to a different app user blocks the pilot');
    assert.equal(conflictPreflight.exitCode, 1);
    assert.match(conflictPreflight.output, /BLOCKED: mapping is missing or conflicting/);
    assert.equal(conflictPreflight.output.includes(conflictUser.id), false, 'conflict output must not reveal the canonical ID');
    assert.deepEqual(await readSnapshot(databases.app, [
      { name: 'app_users', select: appUserFields },
      { name: 'mappings', from: 'auth_identities', select: mappingFields },
    ]), conflictBeforePreflight, 'a blocked conflict preflight does not change app-user rows');
    await execute(databases.app,
      `UPDATE auth_identities SET app_user_id=${sql(conflictingMapping.app_user_id)} WHERE provider='better-auth' AND provider_subject=${sql(conflictUser.id)};`,
    );
    await execute(databases.app, "DELETE FROM app_users WHERE id='synthetic-other-app-user';");
    assert.deepEqual(await readSnapshot(databases.app, [
      { name: 'app_users', select: appUserFields },
      { name: 'mappings', from: 'auth_identities', select: mappingFields },
    ]), preflightBefore, 'local pilot preflight checks leave valid synthetic mappings unchanged');

    // The sole writer changes the account after the switch. Freeze it before
    // rollback, then replay only canonical mapping IDs into MatMetrics.
    const changedId = syntheticUsers[0].id;
    const changedName = 'Synthetic Account A (updated after switch)';
    const changedEmail = 'split-a-updated@example.test';
    await execute(databases.identity, `UPDATE user SET name=${sql(changedName)},email=${sql(changedEmail)},updatedAt=${now + 50} WHERE id=${sql(changedId)};\nCREATE TRIGGER rehearsal_freeze_identity_updates BEFORE UPDATE ON user BEGIN SELECT RAISE(ABORT,'IDENTITY_WRITES_FROZEN'); END;`);
    const frozenWrite = await execute(databases.identity, `UPDATE user SET name='forbidden-after-freeze' WHERE id=${sql(changedId)};`, { expectFailure: true });
    assert.match(frozenWrite, /IDENTITY_WRITES_FROZEN/, 'rollback must begin after identity writes are frozen');

    await execute(databases.app, mappingsFromMatPort.map(mappingSql).join('\n'));
    await execute(databases.app, mappingsFromMatPort.map(mappingSql).join('\n'));
    const rollbackApp = await readSnapshot(databases.app, [
      { name: 'mappings', from: 'auth_identities', select: mappingFields },
      { name: 'preferences', from: 'user_preferences', select: preferenceFields },
    ]);
    const appMapping = rollbackApp.mappings.find((mapping) => mapping.provider_subject === changedId);
    assert.ok(appMapping);
    const rollbackIdentity = await query(databases.identity,
      `SELECT id,name,email,updatedAt FROM user WHERE id=${sql(appMapping.app_user_id)};`);
    assert.deepEqual(rollbackIdentity, [{ id: changedId, name: changedName, email: changedEmail, updatedAt: now + 50 }], 'rollback must resolve the changed account under its original canonical ID');
    assert.equal(rollbackApp.mappings.length, syntheticUsers.length, 'rollback reconciliation must remain idempotent');
    assert.deepEqual(rollbackApp.preferences, legacy.preferences, 'MatMetrics app data must still point to the same app-user ID');

    // Resume MatPort writes after the route reconciliation; this rollback does
    // not hand identity ownership to MatMetrics.
    await execute(databases.identity, 'DROP TRIGGER rehearsal_freeze_identity_updates;');
    await execute(databases.identity, `UPDATE user SET updatedAt=${now + 51} WHERE id=${sql(changedId)};`);
    const resumedIdentity = await query(databases.identity,
      `SELECT id,name,email,updatedAt FROM user WHERE id=${sql(changedId)};`);
    assert.deepEqual(resumedIdentity, [{ id: changedId, name: changedName, email: changedEmail, updatedAt: now + 51 }], 'MatPort remains the writable identity store after route rollback');

    t.diagnostic(`Passed with ${syntheticUsers.length} synthetic identities across three disposable local D1 databases. MatPort remains the sole identity writer.`);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
