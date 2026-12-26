import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from 'better-auth/crypto';
import test from 'node:test';
import { buildHostedRehearsalSeed } from './hosted-rehearsal-seed.mjs';
import { runMappingPreflight } from './identity-pilot-preflight.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const metrics = path.resolve(process.env.MATMETRICS_CHECKOUT ?? path.join(root, '..', 'matmetrics-current'));
const keiko = path.resolve(process.env.KEIKO_DOJO_LOCAL_ROOT ?? path.join(root, '..', 'keiko-current'));
const wrangler = path.join(root, 'node_modules/wrangler/bin/wrangler.js');

test('the hosted seed and replay preserve the exact mapping on three disposable D1s', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'matport-hosted-seed-test-'));
  const persist = path.join(temp, 'state');
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true',
    WRANGLER_LOG_PATH: path.join(temp, 'wrangler.log') };
  const configs = {};
  function run(args) {
    const result = spawnSync(process.execPath, [wrangler, ...args], {
      cwd: root, env, encoding: 'utf8', timeout: 90_000, maxBuffer: 4 * 1024 * 1024,
    });
    assert.equal(result.status, 0, 'Disposable Wrangler command failed');
    return result.stdout;
  }
  function localArgs(name) {
    return ['--local', '--config', configs[name], '--persist-to', persist];
  }
  try {
    const dirs = {
      identity: path.join(root, 'migrations'),
      app: path.join(metrics, 'workers/matmetrics-data/migrations'),
      keiko: path.join(keiko, 'migrations'),
    };
    for (const [name, migrations] of Object.entries(dirs)) {
      configs[name] = path.join(temp, name + '.json');
      await writeFile(configs[name], JSON.stringify({
        name: 'matport-seed-test-' + name, compatibility_date: '2026-12-05',
        d1_databases: [{ binding: 'DB', database_name: 'matport-seed-test-' + name,
          database_id: '00000000-0000-0000-0000-00000000000' + ({ identity: 1, app: 2, keiko: 3 })[name],
          migrations_dir: migrations }],
      }));
      run(['d1', 'migrations', 'apply', 'matport-seed-test-' + name, ...localArgs(name)]);
    }
    for (const [name, file] of [
      ['identity', path.join(root, 'rehearsal/migrations/0001_pilot_mailbox.sql')],
      ['app', path.join(metrics, 'workers/matmetrics-auth/rehearsal/shared-migrations/0007_rehearsal_protected_identity.sql')],
    ]) run(['d1', 'execute', 'matport-seed-test-' + name, ...localArgs(name), '--file', file]);

    const canonicalId = randomUUID();
    const [pilotPasswordHash, canaryPasswordHash] = await Promise.all(
      [1, 2].map(() => hashPassword(randomBytes(32).toString('base64url'))));
    const seed = buildHostedRehearsalSeed({ canonicalId, pilotPasswordHash, canaryPasswordHash, now: Date.now() });
    for (const [name, sql] of Object.entries(seed)) {
      const file = path.join(temp, name + '.sql');
      await writeFile(file, sql, { mode: 0o600 });
      for (let replay = 0; replay < 2; replay++) {
        run(['d1', 'execute', 'matport-seed-test-' + name, ...localArgs(name), '--file', file]);
      }
    }
    const preflight = await runMappingPreflight({ canonicalId, mode: 'local',
      database: 'matport-seed-test-app', cwd: root, config: configs.app, persistTo: persist,
      wrangler: path.join(root, 'node_modules/.bin/wrangler') });
    assert.equal(preflight.ready, true);
    assert.deepEqual(Object.values(preflight.counts), [1, 1, 1, 1]);
    const canary = await runMappingPreflight({ canonicalId: 'synthetic-isolation-canary', mode: 'local',
      database: 'matport-seed-test-app', cwd: root, config: configs.app, persistTo: persist,
      wrangler: path.join(root, 'node_modules/.bin/wrangler') });
    assert.equal(canary.ready, true);
    assert.deepEqual(Object.values(canary.counts), [1, 1, 1, 1]);
    const preferenceRows = JSON.parse(run(['d1', 'execute', 'matport-seed-test-app', ...localArgs('app'),
      '--command', 'SELECT user_id, preferences_json FROM user_preferences ORDER BY user_id', '--json']));
    const preferences = new Map(preferenceRows[0].results.map((row) => [row.user_id, JSON.parse(row.preferences_json)]));
    assert.deepEqual(preferences.get('synthetic-isolation-canary').gitHub.config, {
      owner: 'synthetic-rehearsal', repo: 'legacy-history-fixture', branch: 'main',
    });
    assert.equal(preferences.get(canonicalId).gitHub, undefined, 'the pilot must not use legacy fixture storage');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
