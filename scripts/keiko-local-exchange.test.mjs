import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { hashPassword } from 'better-auth/crypto';

const matportRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const matmetricsRoot = path.resolve(process.env.MATMETRICS_CHECKOUT || '');
const matmetricsAuthRoot = path.join(matmetricsRoot, 'workers/matmetrics-auth');
const keikoRoot = path.resolve(process.env.KEIKO_DOJO_LOCAL_ROOT || '');
const canonicalUserId = 'synthetic-keiko-exchange-user';
const email = 'keiko-rehearsal@example.test';
const password = 'disposable-local-matport-password-123';
const node24Bin = process.env.NODE24_BIN?.trim() || '';
const node26Bin = process.env.NODE26_BIN?.trim() || '';

function assertNodeBin(binDir, variableName, expectedMajor) {
  assert.ok(
    binDir,
    `Set ${variableName} to the bin directory containing Node ${expectedMajor}.`,
  );
  const executable = path.join(binDir, process.platform === 'win32' ? 'node.exe' : 'node');
  const result = spawnSync(executable, ['--version'], { encoding: 'utf8' });
  assert.equal(
    result.status,
    0,
    `${variableName} must point to a bin directory containing Node ${expectedMajor}.`,
  );
  assert.match(
    result.stdout.trim(),
    new RegExp(`^v${expectedMajor}\\.`),
    `${variableName} must point to Node ${expectedMajor}.`,
  );
}

async function getAvailablePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const { port } = address;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function localWranglerEnv(tempRoot, nodeBin) {
  return {
    HOME: tempRoot,
    PATH: nodeBin + path.delimiter + (process.env.PATH || ''),
    TMPDIR: tempRoot,
    WRANGLER_LOG_PATH: path.join(tempRoot, 'wrangler.log'),
    WRANGLER_SEND_METRICS: 'false',
  };
}

function runWrangler(binary, args, cwd, env, label, redactions = []) {
  const result = spawnSync(binary, args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || result.status !== 0) {
    let detail = [result.stderr, result.stdout]
      .filter(Boolean)
      .join('\n')
      .replace(/\u001b\[[0-9;]*m/g, '');
    for (const value of redactions) {
      if (value) detail = detail.replaceAll(value, '[redacted]');
    }
    detail = detail.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT redacted]');
    throw new Error(label + ' failed.' + (detail ? '\n' + detail.slice(-2_000) : ''));
  }
}

function startWorker(binary, args, cwd, env, redactions = []) {
  const child = spawn(binary, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.output = '';
  const collect = (chunk) => { child.output = (child.output + chunk.toString()).slice(-8_000); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  child.redactions = redactions;
  child.once('error', () => {});
  return child;
}

function safeWorkerDiagnostics(child) {
  let detail = child.output || '';
  for (const value of child.redactions || []) {
    if (value) detail = detail.replaceAll(value, '[redacted]');
  }
  return detail
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT redacted]')
    .split('\n').slice(-20).join('\n').trim();
}

async function waitForHealth(child, url) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      const detail = safeWorkerDiagnostics(child);
      throw new Error('A local Worker stopped before becoming ready.' + (detail ? '\n' + detail : ''));
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch {
      // The Wrangler process is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('A local Worker did not become ready within 30 seconds.');
}

async function stopWorker(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 3_000)),
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

async function assertNoServiceToken(response, issuedTokens) {
  const body = await response.clone().text();
  const headers = Array.from(response.headers.entries())
    .map(([name, value]) => name + ': ' + value)
    .join('\n');
  for (const token of issuedTokens) {
    assert.equal(body.includes(token), false, 'the Keiko JWT must not reach the browser response body');
    assert.equal(headers.includes(token), false, 'the Keiko JWT must not reach the browser response headers');
  }
  return body;
}

test('a fresh MatPort session reaches local Keiko only through the server-side exchange', async () => {
  assert.ok(process.env.MATMETRICS_CHECKOUT && process.env.KEIKO_DOJO_LOCAL_ROOT, 'Set MATMETRICS_CHECKOUT and KEIKO_DOJO_LOCAL_ROOT to local checkouts.');
  assertNodeBin(node24Bin, 'NODE24_BIN', 24);
  assertNodeBin(node26Bin, 'NODE26_BIN', 26);
  const keikoPackage = JSON.parse(await (await import('node:fs/promises')).readFile(path.join(keikoRoot, 'package.json'), 'utf8'));
  assert.equal(keikoPackage.name, 'keiko-dojo');
  await Promise.all([
    access(path.join(matmetricsRoot, 'src/lib/keiko-session-gateway.server.ts')),
    access(path.join(keikoRoot, 'src/index.ts')),
    access(path.join(keikoRoot, 'migrations')),
  ]);

  const matmetricsRequire = createRequire(path.join(matmetricsRoot, 'package.json'));
  const { NextRequest } = matmetricsRequire('next/server');
  const { forwardSessionRequestToKeiko } = await import(
    pathToFileURL(path.join(matmetricsRoot, 'src/lib/keiko-session-gateway.server.ts')).href
  );
  const { createRemoteJWKSet, jwtVerify } = await import(
    pathToFileURL(matmetricsRequire.resolve('jose')).href
  );

  const tempRoot = await mkdtemp(path.join(tmpdir(), 'matport-keiko-local-'));
  const matportConfigRoot = path.join(tempRoot, 'matport');
  const matmetricsConfigRoot = path.join(tempRoot, 'matmetrics');
  const keikoConfigRoot = path.join(tempRoot, 'keiko');
  const matportState = path.join(tempRoot, 'matport-d1');
  const matmetricsState = path.join(tempRoot, 'matmetrics-d1');
  const keikoState = path.join(tempRoot, 'keiko-d1');
  await Promise.all([mkdir(matportConfigRoot), mkdir(matmetricsConfigRoot), mkdir(keikoConfigRoot)]);

  const frontendPort = await getAvailablePort();
  const matportPort = await getAvailablePort();
  let matmetricsPort = await getAvailablePort();
  while ([frontendPort, matportPort].includes(matmetricsPort)) matmetricsPort = await getAvailablePort();
  let keikoPort = await getAvailablePort();
  while ([frontendPort, matportPort, matmetricsPort].includes(keikoPort)) keikoPort = await getAvailablePort();
  const frontendOrigin = 'http://localhost:' + frontendPort;
  const matportOrigin = 'http://localhost:' + matportPort;
  const matmetricsOrigin = 'http://localhost:' + matmetricsPort;
  const keikoOrigin = 'http://127.0.0.1:' + keikoPort;
  const matportDatabase = 'matport-keiko-local';
  const matmetricsDatabase = 'matmetrics-keiko-old-issuer-local';
  const keikoDatabase = 'keiko-dojo-matport-local';
  const matportSecret = randomBytes(32).toString('hex');
  const matmetricsSecret = randomBytes(32).toString('hex');
  const matportConfigPath = path.join(matportConfigRoot, 'wrangler.jsonc');
  const matmetricsConfigPath = path.join(matmetricsConfigRoot, 'wrangler.jsonc');
  const keikoConfigPath = path.join(keikoConfigRoot, 'wrangler.jsonc');
  const matportWrangler = path.join(matportRoot, 'node_modules/.bin/wrangler');
  const matmetricsWrangler = path.join(matmetricsAuthRoot, 'node_modules/.bin/wrangler');
  const keikoWrangler = path.join(keikoRoot, 'node_modules/.bin/wrangler');
  const matportConfig = {
    name: 'matport-local-keiko-exchange-test',
    main: path.join(matportRoot, 'src/index.ts'),
    compatibility_date: '2026-12-05',
    compatibility_flags: ['nodejs_compat'],
    vars: {
      ENVIRONMENT: 'development',
      AUTH_EMAIL_MODE: 'local-fake',
      AUTH_PUBLIC_URL: matportOrigin,
      AUTH_FRONTEND_ORIGIN: frontendOrigin,
      AUTH_RP_ID: 'localhost',
      AUTH_ISSUER: matportOrigin,
      AUTH_AUDIENCE: 'matmetrics-api',
      AUTH_SIGNUP_ENABLED: 'false',
      AUTH_PASSKEY_ENROLMENT_ENABLED: 'false',
      AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED: 'true',
    },
    d1_databases: [{
      binding: 'DB',
      database_name: matportDatabase,
      database_id: '00000000-0000-0000-0000-000000000093',
      migrations_dir: path.relative(matportConfigRoot, path.join(matportRoot, 'migrations')),
    }],
    secrets: { required: ['BETTER_AUTH_SECRET'] },
  };
  const keikoConfig = {
    name: 'keiko-dojo-local-matport-exchange-test',
    main: path.join(keikoRoot, 'src/index.ts'),
    compatibility_date: '2026-10-17',
    compatibility_flags: ['nodejs_compat'],
    vars: {
      ENVIRONMENT: 'local',
      AUTH_JWKS_URL: matportOrigin + '/api/auth/jwks',
      AUTH_ISSUER: matportOrigin,
      AUTH_AUDIENCE: 'keiko-dojo-api',
      GITHUB_APP_ID: 'test-only',
      GITHUB_APP_INSTALL_URL: 'https://github.com/apps/test-only/installations/new',
      MATMETRICS_FRONTEND_URL: frontendOrigin,
    },
    d1_databases: [{
      binding: 'DB',
      database_name: keikoDatabase,
      database_id: '00000000-0000-0000-0000-000000000094',
      migrations_dir: path.relative(keikoConfigRoot, path.join(keikoRoot, 'migrations')),
    }],
  };
  const matmetricsConfig = {
    name: 'matmetrics-local-old-issuer-test',
    main: path.join(matmetricsAuthRoot, 'src/index.ts'),
    compatibility_date: '2026-09-15',
    compatibility_flags: ['nodejs_compat'],
    vars: {
      ENVIRONMENT: 'development',
      MATMETRICS_AUTH_PUBLIC_URL: matmetricsOrigin,
      MATMETRICS_AUTH_FRONTEND_ORIGIN: matmetricsOrigin,
      MATMETRICS_AUTH_RP_ID: 'localhost',
      MATMETRICS_AUTH_ISSUER: matmetricsOrigin,
      MATMETRICS_AUTH_AUDIENCE: 'matmetrics-api',
      MATMETRICS_AUTH_EMAIL_FROM: 'MatMetrics <no-reply@example.test>',
      MATMETRICS_EMAIL_PASSWORD_SIGNUP_ENABLED: 'false',
      MATMETRICS_AUTH_SIGNIN_ENABLED: 'true',
      MATMETRICS_PASSKEY_ENROLMENT_ENABLED: 'false',
    },
    secrets: { required: ['BETTER_AUTH_SECRET', 'RESEND_API_KEY'] },
    ratelimits: [
      { name: 'AUTH_SIGNIN_LIMITER', namespace_id: '990091', simple: { limit: 30, period: 60 } },
      { name: 'AUTH_REGISTRATION_LIMITER', namespace_id: '990092', simple: { limit: 10, period: 60 } },
    ],
    d1_databases: [{
      binding: 'DB',
      database_name: matmetricsDatabase,
      database_id: '00000000-0000-0000-0000-000000000095',
      migrations_dir: path.relative(matmetricsConfigRoot, path.join(matmetricsRoot, 'workers/matmetrics-data/migrations')),
    }],
  };
  await writeFile(matportConfigPath, JSON.stringify(matportConfig, null, 2) + '\n');
  await writeFile(path.join(matportConfigRoot, '.env'), 'BETTER_AUTH_SECRET="' + matportSecret + '"\n', { mode: 0o600 });
  await writeFile(matmetricsConfigPath, JSON.stringify(matmetricsConfig, null, 2) + '\n');
  await writeFile(
    path.join(matmetricsConfigRoot, '.env'),
    'BETTER_AUTH_SECRET="' + matmetricsSecret + '"\nRESEND_API_KEY="re_test_local_only_no_mail"\n',
    { mode: 0o600 },
  );
  await writeFile(keikoConfigPath, JSON.stringify(keikoConfig, null, 2) + '\n');

  const matportEnv = localWranglerEnv(path.join(tempRoot, 'matport-home'), node24Bin);
  const matmetricsEnv = localWranglerEnv(path.join(tempRoot, 'matmetrics-home'), node26Bin);
  const keikoEnv = localWranglerEnv(path.join(tempRoot, 'keiko-home'), node26Bin);
  await Promise.all([
    mkdir(matportEnv.HOME, { recursive: true }),
    mkdir(matmetricsEnv.HOME, { recursive: true }),
    mkdir(keikoEnv.HOME, { recursive: true }),
  ]);
  const portRoot = path.resolve(matportRoot);
  let matportWorker;
  let matmetricsWorker;
  let keikoWorker;
  const envOverrides = {
    CLOUDFLARE_AUTH_WORKER_URL: matportOrigin,
    KEIKO_API_BASE_URL: keikoOrigin,
    MATMETRICS_AUTH_FRONTEND_ORIGIN: frontendOrigin,
    MATMETRICS_AUTH_ISSUER: matportOrigin,
    MATMETRICS_AUTH_JWKS_URL: matportOrigin + '/api/auth/jwks',
    NODE_ENV: 'test',
  };
  const savedEnv = Object.fromEntries(Object.keys(envOverrides).map((key) => [key, process.env[key]]));
  try {
    runWrangler(matportWrangler, [
      'd1', 'migrations', 'apply', matportDatabase, '--config', matportConfigPath,
      '--local', '--persist-to', matportState,
    ], portRoot, matportEnv, 'MatPort disposable D1 migrations', [matportSecret, tempRoot]);
    runWrangler(matmetricsWrangler, [
      'd1', 'migrations', 'apply', matmetricsDatabase, '--config', matmetricsConfigPath,
      '--local', '--persist-to', matmetricsState,
    ], matmetricsAuthRoot, matmetricsEnv, 'MatMetrics disposable D1 migrations', [matmetricsSecret, tempRoot]);
    runWrangler(keikoWrangler, [
      'd1', 'migrations', 'apply', keikoDatabase, '--config', keikoConfigPath,
      '--local', '--persist-to', keikoState,
    ], keikoRoot, keikoEnv, 'Keiko disposable D1 migrations', [matportSecret, tempRoot]);

    const now = Date.now();
    const passwordHash = await hashPassword(password);
    const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
    const seedPath = path.join(matportConfigRoot, 'synthetic-seed.sql');
    const seedSql =
      'INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt) VALUES (' +
      quote(canonicalUserId) + ", 'Synthetic Keiko exchange user', " + quote(email) + ', 1, NULL, ' + now + ', ' + now + ');' +
      'INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (' +
      quote('account-' + canonicalUserId) + ', ' + quote(canonicalUserId) + ", 'credential', " + quote(canonicalUserId) + ', ' + quote(passwordHash) + ', ' + now + ', ' + now + ');';
    await writeFile(seedPath, seedSql + '\n', { mode: 0o600 });
    runWrangler(matportWrangler, [
      'd1', 'execute', matportDatabase, '--config', matportConfigPath,
      '--local', '--persist-to', matportState, '--file', seedPath,
    ], portRoot, matportEnv, 'MatPort synthetic account seed', [matportSecret, password, tempRoot]);

    const oldIssuerSessionToken = 'synthetic-old-issuer-session-' + randomUUID();
    const oldIssuerSessionId = 'synthetic-old-issuer-row-' + randomUUID();
    const oldIssuerNow = Date.now();
    const oldIssuerSessionExpiry = oldIssuerNow + 10 * 60 * 1000;
    const oldIssuerSeedPath = path.join(matmetricsConfigRoot, 'synthetic-seed.sql');
    const oldIssuerSeedSql =
      'INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt) VALUES (' +
      quote(canonicalUserId) + ", 'Synthetic Keiko exchange user', " + quote(email) + ', 1, NULL, ' + oldIssuerNow + ', ' + oldIssuerNow + ');' +
      'INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, ipAddress, userAgent, userId) VALUES (' +
      quote(oldIssuerSessionId) + ', ' + oldIssuerSessionExpiry + ', ' + quote(oldIssuerSessionToken) + ', ' + oldIssuerNow + ', ' + oldIssuerNow + ', NULL, NULL, ' +
      quote(canonicalUserId) + ');';
    await writeFile(oldIssuerSeedPath, oldIssuerSeedSql + '\n', { mode: 0o600 });
    runWrangler(matmetricsWrangler, [
      'd1', 'execute', matmetricsDatabase, '--config', matmetricsConfigPath,
      '--local', '--persist-to', matmetricsState, '--file', oldIssuerSeedPath,
    ], matmetricsAuthRoot, matmetricsEnv, 'MatMetrics old-issuer synthetic account seed', [matmetricsSecret, oldIssuerSessionToken, tempRoot]);

    const startMatPort = async () => {
      matportWorker = startWorker(matportWrangler, [
        'dev', '--config', matportConfigPath, '--local', '--persist-to', matportState,
        '--ip', '127.0.0.1', '--port', String(matportPort), '--log-level', 'error',
        '--show-interactive-dev-session=false',
      ], portRoot, matportEnv, [matportSecret, password, tempRoot]);
      await waitForHealth(matportWorker, matportOrigin + '/healthz');
    };
    matmetricsWorker = startWorker(matmetricsWrangler, [
      'dev', '--config', matmetricsConfigPath, '--local', '--persist-to', matmetricsState,
      '--ip', '127.0.0.1', '--port', String(matmetricsPort), '--log-level', 'error',
      '--show-interactive-dev-session=false',
    ], matmetricsAuthRoot, matmetricsEnv, [matmetricsSecret, tempRoot]);
    await waitForHealth(matmetricsWorker, matmetricsOrigin + '/healthz');
    await startMatPort();
    keikoWorker = startWorker(keikoWrangler, [
      'dev', '--config', keikoConfigPath, '--local', '--persist-to', keikoState,
      '--ip', '127.0.0.1', '--port', String(keikoPort), '--log-level', 'error',
      '--show-interactive-dev-session=false',
    ], keikoRoot, keikoEnv, [matportSecret, tempRoot]);
    await waitForHealth(keikoWorker, keikoOrigin + '/healthz');

    const login = await fetch(matportOrigin + '/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: frontendOrigin, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(login.status, 200, 'the fresh synthetic login must use the actual local MatPort Worker');
    const cookie = login.headers.getSetCookie()
      .map((value) => value.split(';', 1)[0])
      .find((value) => value.startsWith('better-auth.session_token='));
    assert.ok(cookie, 'the MatPort login creates a host-only session cookie');
    const appTokenResponse = await fetch(matportOrigin + '/api/auth/token', {
      headers: { cookie, origin: frontendOrigin, 'sec-fetch-site': 'same-origin' },
    });
    assert.equal(appTokenResponse.status, 200);
    const { token: appToken } = await appTokenResponse.json();
    const appClaims = JSON.parse(Buffer.from(appToken.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(appClaims.sub, canonicalUserId);
    assert.equal(appClaims.appUserId, canonicalUserId);
    assert.equal(appClaims.aud, 'matmetrics-api');

    const oldIssuerCookieSignature = createHmac('sha256', matmetricsSecret)
      .update(oldIssuerSessionToken)
      .digest('base64');
    const oldIssuerCookie = 'better-auth.session_token=' +
      encodeURIComponent(oldIssuerSessionToken + '.' + oldIssuerCookieSignature);
    const oldIssuerAppTokenResponse = await fetch(matmetricsOrigin + '/api/auth/token', {
      headers: {
        cookie: oldIssuerCookie,
        origin: matmetricsOrigin,
        'sec-fetch-site': 'same-origin',
      },
    });
    assert.equal(oldIssuerAppTokenResponse.status, 200, 'the old MatMetrics issuer token comes from its actual local Worker');
    const { token: oldIssuerAppToken } = await oldIssuerAppTokenResponse.json();
    const oldIssuerClaims = JSON.parse(Buffer.from(oldIssuerAppToken.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(oldIssuerClaims.iss, matmetricsOrigin);
    assert.equal(oldIssuerClaims.aud, 'matmetrics-api');
    assert.equal(oldIssuerClaims.sub, canonicalUserId);
    assert.equal(oldIssuerClaims.appUserId, canonicalUserId);
    const oldIssuerKeikoTokenResponse = await fetch(matmetricsOrigin + '/__internal/keiko-token', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + oldIssuerAppToken,
        cookie: oldIssuerCookie,
        origin: matmetricsOrigin,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ expectedUserId: canonicalUserId, scopes: ['sessions:read'] }),
    });
    assert.equal(oldIssuerKeikoTokenResponse.status, 200, 'the prior issuer produces its own valid scoped Keiko token');
    const { token: oldIssuerKeikoToken } = await oldIssuerKeikoTokenResponse.json();
    const oldIssuerKeikoClaims = JSON.parse(Buffer.from(oldIssuerKeikoToken.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(oldIssuerKeikoClaims.iss, matmetricsOrigin);
    assert.equal(oldIssuerKeikoClaims.aud, 'keiko-dojo-api');
    assert.equal(oldIssuerKeikoClaims.sub, canonicalUserId);
    assert.equal(oldIssuerKeikoClaims.appUserId, canonicalUserId);
    assert.equal(oldIssuerKeikoClaims.scope, 'sessions:read');
    assert.equal(oldIssuerKeikoClaims.exp - oldIssuerKeikoClaims.iat, 300);

    const originalFetch = globalThis.fetch;
    const issuedTokens = [];
    const exchangeStatuses = [];
    const keikoRequests = [];
    let exchangeCookie = null;
    try {
      Object.assign(process.env, envOverrides);
      globalThis.fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        const headers = input instanceof Request ? input.headers : new Headers(init?.headers);
        const response = await originalFetch(input, init);
        if (url === matportOrigin + '/__internal/keiko-token') {
          exchangeCookie = headers.get('cookie');
          exchangeStatuses.push(response.status);
          const body = await response.clone().json().catch(() => null);
          if (typeof body?.token === 'string') issuedTokens.push(body.token);
        }
        if (url.startsWith(keikoOrigin + '/')) {
          keikoRequests.push({
            url,
            authorization: headers.get('authorization'),
            cookie: headers.get('cookie'),
          });
        }
        return response;
      };

      const request = new NextRequest(frontendOrigin + '/api/sessions/list', {
        method: 'GET',
        headers: {
          authorization: 'Bearer ' + appToken,
          cookie,
          origin: frontendOrigin,
          'sec-fetch-site': 'same-origin',
        },
      });
      const principal = {
        userId: canonicalUserId,
        appUserId: canonicalUserId,
        provider: 'better-auth',
        email,
        displayName: 'Synthetic Keiko exchange user',
        emailVerified: true,
      };
      const accepted = await forwardSessionRequestToKeiko(request, principal, {
        path: '/v1/sessions', method: 'GET', scope: 'sessions:read',
      });
      assert.equal(accepted.status, 200, 'actual local Keiko accepts the MatPort-issued session exchange');
      const responseBody = await assertNoServiceToken(accepted, issuedTokens);
      assert.match(responseBody, /"data":\s*\[\]/);
      assert.equal(exchangeCookie, cookie, 'the session cookie reaches only MatPort exchange validation');
      assert.equal(keikoRequests.length, 1);
      assert.equal(keikoRequests[0].cookie, null, 'the MatPort session cookie never reaches Keiko');
      assert.equal(keikoRequests[0].authorization, 'Bearer ' + issuedTokens[0]);
      const downstream = await jwtVerify(
        issuedTokens[0],
        createRemoteJWKSet(new URL(matportOrigin + '/api/auth/jwks')),
        { algorithms: ['EdDSA'], issuer: matportOrigin, audience: 'keiko-dojo-api', maxTokenAge: '5m' },
      );
      assert.equal(downstream.payload.sub, canonicalUserId);
      assert.equal(downstream.payload.appUserId, canonicalUserId);
      assert.equal(downstream.payload.scope, 'sessions:read');
      assert.equal(downstream.payload.exp - downstream.payload.iat, 300);

      const oldIssuerRejected = await originalFetch(keikoOrigin + '/v1/sessions', {
        headers: { authorization: 'Bearer ' + oldIssuerKeikoToken },
      });
      assert.equal(oldIssuerRejected.status, 401, 'Keiko rejects a real token from the previous MatMetrics issuer after the switch');

      const beforeMismatch = keikoRequests.length;
      const wrongIdentity = await forwardSessionRequestToKeiko(
        request,
        { ...principal, userId: 'different-synthetic-user', appUserId: 'different-synthetic-user' },
        { path: '/v1/sessions', method: 'GET', scope: 'sessions:read' },
      );
      assert.equal(wrongIdentity.status, 403);
      await assertNoServiceToken(wrongIdentity, issuedTokens);
      assert.equal(keikoRequests.length, beforeMismatch, 'a mismatched identity is rejected before Keiko forwarding');

      const beforeScope = keikoRequests.length;
      const widerScope = await forwardSessionRequestToKeiko(request, principal, {
        path: '/v1/sessions', method: 'GET', scope: ['sessions:read', 'sessions:write'],
      });
      assert.equal(widerScope.status, 503, 'the gateway fails closed when MatPort rejects a broader scope');
      assert.equal(exchangeStatuses.at(-1), 400, 'MatPort rejects scopes broader than sessions:read');
      assert.equal(keikoRequests.length, beforeScope);

      await stopWorker(matportWorker);
      matportConfig.vars.AUTH_ISSUER = frontendOrigin;
      matportConfig.vars.AUTH_AUDIENCE = 'keiko-dojo-api';
      await writeFile(matportConfigPath, JSON.stringify(matportConfig, null, 2) + '\n');
      await startMatPort();
      const wrongIssuerAppTokenResponse = await fetch(matportOrigin + '/api/auth/token', {
        headers: { cookie, origin: frontendOrigin, 'sec-fetch-site': 'same-origin' },
      });
      assert.equal(wrongIssuerAppTokenResponse.status, 200);
      const { token: wrongIssuerAppToken } = await wrongIssuerAppTokenResponse.json();
      const wrongIssuerRequest = new NextRequest(frontendOrigin + '/api/sessions/list', {
        method: 'GET',
        headers: {
          authorization: 'Bearer ' + wrongIssuerAppToken,
          cookie,
          origin: frontendOrigin,
          'sec-fetch-site': 'same-origin',
        },
      });
      const beforeWrongIssuer = keikoRequests.length;
      const gatewayWrongIssuer = await forwardSessionRequestToKeiko(wrongIssuerRequest, principal, {
        path: '/v1/sessions', method: 'GET', scope: 'sessions:read',
      });
      assert.equal(gatewayWrongIssuer.status, 502, 'the gateway rejects a downstream token with the old issuer');
      await assertNoServiceToken(gatewayWrongIssuer, issuedTokens);
      assert.equal(keikoRequests.length, beforeWrongIssuer, 'wrong-issuer tokens stop before gateway forwarding');
      const wrongIssuerDownstream = issuedTokens.at(-1);
      const wrongIssuerClaims = JSON.parse(Buffer.from(wrongIssuerDownstream.split('.')[1], 'base64url').toString('utf8'));
      assert.equal(wrongIssuerClaims.iss, frontendOrigin);
      assert.equal(wrongIssuerClaims.aud, 'keiko-dojo-api');
      assert.equal(wrongIssuerClaims.sub, canonicalUserId);
      assert.equal(wrongIssuerClaims.appUserId, canonicalUserId);
      assert.equal(wrongIssuerClaims.scope, 'sessions:read');
      assert.equal(wrongIssuerClaims.exp - wrongIssuerClaims.iat, 300);
      const keikoWrongIssuer = await originalFetch(keikoOrigin + '/v1/sessions', {
        headers: { authorization: 'Bearer ' + wrongIssuerDownstream },
      });
      assert.equal(keikoWrongIssuer.status, 401, 'actual Keiko rejects a wrong issuer with otherwise valid scoped claims');
      const keikoWrongAudience = await originalFetch(keikoOrigin + '/v1/sessions', {
        headers: { authorization: 'Bearer ' + appToken },
      });
      assert.equal(keikoWrongAudience.status, 401, 'actual Keiko rejects the MatPort application audience');
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    await Promise.all([stopWorker(matportWorker), stopWorker(matmetricsWorker), stopWorker(keikoWorker)]);
    await rm(tempRoot, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
