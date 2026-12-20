import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';

const root = path.resolve(import.meta.dirname, '../..');
async function run(command, args, env = process.env) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: 'ignore',
      env,
    });
    child.once('error', () => reject(new Error('Could not start local candidate setup')));
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('Local candidate setup failed')));
  });
}
async function port() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate a local candidate port'));
        return;
      }
      server.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}
async function sqliteFiles(dir) {
  const result = [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(error => {
    if (error?.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...await sqliteFiles(file));
    else if (entry.name.endsWith('.sqlite')) result.push(file);
  }
  return result;
}

export async function startCandidate(fixture, { enableKeikoExchange = false } = {}) {
  const dir = path.join(fixture.tempDir, 'matport');
  await import('node:fs/promises').then(fs => fs.mkdir(dir));
  const bundle = path.join(dir, 'worker.mjs');
  const config = path.join(dir, 'wrangler.json');
  const state = path.join(dir, 'state');
  const name = 'matport-handoff-fixture';
  const localUrl = `http://127.0.0.1:${await port()}`;
  const seedToken = randomBytes(32).toString('base64url');
  const localEnv = {
    ...process.env,
    HOME: dir,
    XDG_CONFIG_HOME: path.join(dir, 'xdg-config'),
    WRANGLER_LOG_PATH: path.join(dir, 'wrangler.log'),
    WRANGLER_SEND_METRICS: 'false',
  };
  const wrangler = path.join(root, 'node_modules/.bin/wrangler');
  await run(path.join(root, 'node_modules/.bin/esbuild'), [
    path.join(root, 'e2e/candidate-worker.ts'), '--bundle', '--platform=browser', '--format=esm',
    '--target=es2022', '--conditions=workerd,worker,browser', '--external:cloudflare:workers', '--external:node:*', `--outfile=${bundle}`,
  ]);
  await writeFile(config, JSON.stringify({
    name, main: bundle, compatibility_date: '2026-12-05', compatibility_flags: ['nodejs_compat'],
    vars: { ENVIRONMENT: 'development', AUTH_EMAIL_MODE: 'local-fake',
      AUTH_PUBLIC_URL: enableKeikoExchange ? localUrl : fixture.appOrigin,
      AUTH_FRONTEND_ORIGIN: fixture.appOrigin, AUTH_RP_ID: fixture.rpId,
      AUTH_ISSUER: enableKeikoExchange ? localUrl : fixture.appOrigin,
      AUTH_AUDIENCE: 'matmetrics-api', AUTH_SIGNUP_ENABLED: 'false', TEST_INBOX_URL: fixture.inboxUrl,
      AUTH_PASSKEY_ENROLMENT_ENABLED: 'true',
      AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED: enableKeikoExchange ? 'true' : 'false',
      TEST_SEED_TOKEN: seedToken },
    d1_databases: [{ binding: 'DB', database_name: name, database_id: '00000000-0000-0000-0000-000000000002', migrations_dir: path.join(root, 'migrations') }],
  }));
  await writeFile(path.join(dir, '.dev.vars'), `BETTER_AUTH_SECRET=${randomBytes(32).toString('base64url')}\n`, { mode: 0o600 });
  const args = ['--config', config, '--persist-to', state];
  await run(wrangler, ['d1', 'migrations', 'apply', name, '--local', ...args], localEnv);
  const child = spawn(wrangler, ['dev', '--local', '--ip', '127.0.0.1', '--port', new URL(localUrl).port, ...args], {
    cwd: dir, stdio: 'ignore', env: localEnv,
  });
  let exited = false;
  child.once('exit', () => { exited = true; });
  try {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (exited) throw new Error('Local MatPort stopped before readiness');
      try { if ((await fetch(`${localUrl}/healthz`)).ok) break; } catch {}
      await delay(200);
    }
    if (Date.now() >= deadline) throw new Error('Local MatPort did not become ready');
  } catch (error) {
    if (!exited) child.kill('SIGKILL');
    throw error;
  }
  return {
    localUrl,
    async seed(email, accountId) {
      const files = await sqliteFiles(fixture.stateDir);
      let found;
      for (const file of files) {
        const db = new DatabaseSync(file, { readOnly: true });
        try {
          const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='passkey'").get();
          if (table) {
            const user = db.prepare('SELECT id,name,email,emailVerified,image,createdAt,updatedAt FROM user WHERE email = ?').get(email);
            const passkeys = db.prepare('SELECT id,name,publicKey,userId,credentialID,counter,deviceType,backedUp,transports,createdAt,aaguid FROM passkey WHERE userId = ?').all(accountId);
            const identity = db.prepare("SELECT app_user_id, provider_subject FROM auth_identities WHERE provider = 'better-auth' AND provider_subject = ?").get(accountId);
            if (user) found = { user, passkeys, identity };
          }
        } finally { db.close(); }
      }
      assert.ok(found && found.user.id === accountId && found.user.emailVerified === 1);
      assert.ok(found.identity?.app_user_id === accountId && found.identity.provider_subject === accountId, 'MatMetrics canonical identity matches the auth user');
      assert.equal(found.passkeys.length, 1, 'only the synthetic public passkey record is handed off');
      const seedUrl = `${localUrl}/__test/seed`;
      const payload = JSON.stringify({ user: found.user, passkey: found.passkeys[0] });
      const unauthenticated = await fetch(seedUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload });
      assert.equal(unauthenticated.status, 401, 'candidate seed endpoint rejects requests without its secret');
      const invalidToken = await fetch(seedUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer invalid' }, body: payload });
      assert.equal(invalidToken.status, 401, 'candidate seed endpoint rejects an invalid secret');
      const response = await fetch(seedUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${seedToken}` }, body: payload });
      assert.equal(response.status, 204, 'candidate seeded with the same synthetic identity and public credential');
    },
    async stop() {
      if (!exited) { child.kill('SIGTERM'); await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(5_000)]); }
      if (!exited) child.kill('SIGKILL');
    },
  };
}
