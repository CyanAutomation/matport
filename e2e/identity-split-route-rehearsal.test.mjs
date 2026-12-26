import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import net from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import test from 'node:test';
import { buildMappingPreflightQuery, evaluateMappingPreflight } from '../scripts/identity-pilot-preflight.mjs';
import { startCandidate } from './support/candidate.mjs';
import { createBrowserRouteLifecycle } from './support/browser-route-lifecycle.mjs';
import {
  APP_ORIGIN,
  RP_ID,
  startAuthPasskeyFixture,
  syntheticEmail,
  syntheticPassword,
} from './auth-passkey-fixture.mjs';

const matportRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const matmetricsRoot = path.resolve(process.env.MATMETRICS_CHECKOUT ?? path.join(matportRoot, '..', 'matmetrics'));
const keikoRoot = path.resolve(process.env.KEIKO_DOJO_LOCAL_ROOT ?? path.join(matportRoot, '..', 'keiko-dojo'));
const MATPORT_REVISION = process.env.MATPORT_REHEARSAL_REVISION;
const MATPORT_BRANCH = process.env.MATPORT_REHEARSAL_BRANCH;
const MATMETRICS_REVISION = 'cb357f8de5d2460ebcf0bba8f9cfe146ef475b5a';
const KEIKO_REVISION = '1be8c9528ed48769765886f292d4f473191c1636';
const APP_FIXTURE = path.join(matportRoot, 'test/fixtures/identity-split/matmetrics-app.sql');

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function getPort() {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      const address = listener.address();
      if (!address || typeof address === 'string') {
        listener.close();
        reject(new Error('Could not allocate a local Worker port'));
        return;
      }
      listener.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

function localEnv(tempRoot) {
  return {
    ...process.env,
    HOME: tempRoot,
    TMPDIR: tempRoot,
    XDG_CONFIG_HOME: path.join(tempRoot, 'xdg-config'),
    WRANGLER_LOG_PATH: path.join(tempRoot, 'wrangler.log'),
    WRANGLER_SEND_METRICS: 'false',
  };
}

function runWrangler(binary, args, cwd, env, label, expectFailure = false) {
  const result = spawnSync(binary, args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || result.status !== 0) {
    const detail = [result.stderr, result.stdout].filter(Boolean).join('\n')
      .replace(/\u001b\[[0-9;]*m/g, '').trim();
    if (expectFailure) return detail;
    throw new Error(`${label} failed${detail ? `: ${detail.slice(-2_000)}` : ''}`);
  }
  if (expectFailure) assert.fail(`${label} was expected to fail`);
  return result.stdout;
}

function startWorker(binary, args, cwd, env, label) {
  const child = spawn(binary, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let exited = false;
  let exitCode = null;
  let output = '';
  const collect = (chunk) => { output = (output + chunk.toString()).slice(-8_000); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  child.once('exit', (code) => { exited = true; exitCode = code; });
  child.once('error', () => { exited = true; exitCode = -1; });
  return {
    label,
    child,
    exited: () => exited,
    exitCode: () => exitCode,
    diagnostics: () => output
      .replace(/\u001b\[[0-9;]*m/g, '')
      .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT redacted]')
      .split(/\r?\n/).slice(-8).join(' ').trim(),
    async stop() {
      if (exited) return;
      child.kill('SIGTERM');
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        delay(5_000),
      ]);
      if (!exited) child.kill('SIGKILL');
    },
  };
}

async function waitFor(label, check, processes, timeout = 90_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const stopped = processes.find((process) => process.exited());
    if (stopped) {
      const diagnostics = stopped.diagnostics();
      throw new Error(`${stopped.label} stopped before ${label} became ready${diagnostics ? `: ${diagnostics}` : ''}`);
    }
    try {
      if (await check()) return;
    } catch {
      // Continue while the local Worker is starting.
    }
    await delay(200);
  }
  throw new Error(`${label} did not become ready`);
}

async function startLocalDataWorker(tempRoot, databaseName, persistPath, secret) {
  const port = await getPort();
  const configPath = path.join(tempRoot, 'matmetrics-data.wrangler.jsonc');
  const config = {
    name: 'matmetrics-data-identity-split-local',
    main: path.join(matmetricsRoot, 'workers/matmetrics-data/src/index.ts'),
    compatibility_date: '2026-09-15',
    vars: { MATMETRICS_INTERNAL_API_SECRET: secret },
    d1_databases: [{
      binding: 'DB', database_name: databaseName, database_id: '00000000-0000-0000-0000-000000000003',
    }],
  };
  await writeFile(configPath, JSON.stringify(config, null, 2));
  const localUrl = `http://127.0.0.1:${port}`;
  const wrangler = path.join(matmetricsRoot, 'workers/matmetrics-auth/node_modules/.bin/wrangler');
  const process = startWorker(wrangler, [
    'dev', '--config', configPath, '--local', '--persist-to', persistPath,
    '--ip', '127.0.0.1', '--port', String(port), '--log-level', 'error',
    '--show-interactive-dev-session=false',
  ], tempRoot, localEnv(tempRoot), 'MatMetrics Data Worker');
  await waitFor('MatMetrics Data Worker', async () => (await fetch(`${localUrl}/v1/preferences`)).status === 401, [process]);
  return { localUrl, process, wrangler, configPath, databaseId: '00000000-0000-0000-0000-000000000003' };
}

async function startLocalKeiko(tempRoot, databaseName, persistPath, legacyAuthUrl, pilotAuthUrl, canonicalId) {
  const port = await getPort();
  const configPath = path.join(tempRoot, 'keiko.wrangler.jsonc');
  const config = {
    name: 'keiko-identity-split-local',
    main: path.join(keikoRoot, 'src/index.ts'),
    compatibility_date: '2026-10-17',
    compatibility_flags: ['nodejs_compat'],
    vars: {
      ENVIRONMENT: 'local',
      AUTH_JWKS_URL: `${legacyAuthUrl}/api/auth/jwks`,
      AUTH_ISSUER: legacyAuthUrl,
      AUTH_AUDIENCE: 'keiko-dojo-api',
      AUTH_PILOT_ISSUER: pilotAuthUrl,
      AUTH_PILOT_JWKS_URL: `${pilotAuthUrl}/api/auth/jwks`,
      AUTH_PILOT_CANONICAL_ID: canonicalId,
      GITHUB_APP_ID: 'test-only',
      GITHUB_APP_INSTALL_URL: 'https://github.com/apps/test-only/installations/new',
      MATMETRICS_FRONTEND_URL: APP_ORIGIN,
    },
    d1_databases: [{
      binding: 'DB', database_name: databaseName, database_id: '00000000-0000-0000-0000-000000000004',
      migrations_dir: path.join(keikoRoot, 'migrations'),
    }],
  };
  await writeFile(configPath, JSON.stringify(config, null, 2));
  const localUrl = `http://127.0.0.1:${port}`;
  const wrangler = path.join(keikoRoot, 'node_modules/.bin/wrangler');
  const env = localEnv(tempRoot);
  runWrangler(wrangler, [
    'd1', 'migrations', 'apply', databaseName, '--config', configPath,
    '--local', '--persist-to', persistPath,
  ], keikoRoot, env, 'Keiko disposable D1 migrations');
  const process = startWorker(wrangler, [
    'dev', '--config', configPath, '--local', '--persist-to', persistPath,
    '--ip', '127.0.0.1', '--port', String(port), '--log-level', 'error',
    '--show-interactive-dev-session=false',
  ], keikoRoot, env, 'Keiko Worker');
  await waitFor('Keiko Worker', async () => (await fetch(`${localUrl}/healthz`)).ok, [process]);
  return { localUrl, process, wrangler, configPath, databaseId: '00000000-0000-0000-0000-000000000004' };
}

async function runD1(wrangler, root, configPath, persistPath, database, tempRoot, sql, label, expectFailure = false) {
  const sqlPath = path.join(tempRoot, `${randomUUID()}.sql`);
  await writeFile(sqlPath, sql, { mode: 0o600 });
  try {
    return runWrangler(wrangler, [
      'd1', 'execute', database, '--config', configPath, '--local',
      '--persist-to', persistPath, '--file', sqlPath,
    ], root, localEnv(tempRoot), label, expectFailure);
  } finally {
    await rm(sqlPath, { force: true });
  }
}

function quoteSql(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function createNextRequest(metricsRoot, url, { method = 'GET', headers = {}, body } = {}) {
  const requireFromMetrics = createRequire(path.join(metricsRoot, 'package.json'));
  const { NextRequest } = requireFromMetrics('next/server');
  return new NextRequest(url, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  });
}

async function readSession(page, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const session = await page.evaluate(async () => {
      const response = await fetch('/api/auth/get-session', { cache: 'no-store' }).catch(() => null);
      if (!response?.ok) return null;
      return response.json().catch(() => null);
    });
    if (session?.user?.id && session?.session?.id) return session;
    await delay(150);
  }
  throw new Error('MatPort did not return the expected browser session');
}

async function addVirtualPasskey(browser, fixture, candidate) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const localProxyFailures = [];
  const authStatuses = [];
  const clientErrors = [];
  const routeLifecycle = createBrowserRouteLifecycle(context, localProxyFailures);
  const page = await context.newPage();
  page.on('pageerror', error => clientErrors.push(error.name));
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const registrationRpIds = [];
  const handleRoute = async (route) => {
    const requestUrl = new URL(route.request().url());
    if (requestUrl.origin !== APP_ORIGIN) {
      await route.abort('blockedbyclient');
      return;
    }
    const headers = await route.request().allHeaders();
    if (
      route.request().method() === 'POST' &&
      requestUrl.pathname.startsWith('/api/auth/') &&
      !headers['sec-fetch-site'] &&
      headers.origin === APP_ORIGIN &&
      new URL(route.request().frame().url()).origin === APP_ORIGIN
    ) {
      // Chromium adds Fetch Metadata after Playwright's interception point.
      // Reconstruct it only when both the request and its initiating frame are
      // the exact fixture origin; the Worker still verifies the header.
      headers['sec-fetch-site'] = 'same-origin';
    }
    const response = await route.fetch({
      url: `${fixture.frontendUrl}${requestUrl.pathname}${requestUrl.search}`,
      maxRedirects: 0,
      timeout: 10_000,
      headers: { ...headers, 'accept-encoding': 'identity' },
    });
    if (requestUrl.pathname.startsWith('/api/auth/')) {
      let code = '';
      if (response.status() >= 400) {
        const body = await response.json().catch(() => ({}));
        if (typeof body.code === 'string' && /^[A-Z_]+$/.test(body.code)) code = ` ${body.code}`;
      }
      authStatuses.push(`${route.request().method()} ${requestUrl.pathname} ${response.status()}${code}`);
    }
    if (requestUrl.pathname === '/api/auth/passkey/generate-register-options' && response.ok()) {
      const body = await response.json().catch(() => null);
      const rpId = body?.rp?.id ?? body?.options?.rp?.id ?? body?.publicKey?.rp?.id;
      if (typeof rpId === 'string') registrationRpIds.push(rpId);
    }
    const location = response.headers()['location'];
    if (location && response.status() >= 300 && response.status() < 400 && route.request().resourceType() === 'document') {
      const targetUrl = new URL(location, requestUrl);
      if (targetUrl.origin !== APP_ORIGIN) {
        await route.abort('blockedbyclient');
        return;
      }
      const responseHeaders = response.headers();
      delete responseHeaders.location;
      delete responseHeaders['content-length'];
      delete responseHeaders['content-encoding'];
      delete responseHeaders['transfer-encoding'];
      responseHeaders['content-type'] = 'text/html; charset=utf-8';
      const redirectTarget = `${targetUrl.pathname}${targetUrl.search}${targetUrl.hash}`;
      await route.fulfill({
        response,
        status: 200,
        headers: responseHeaders,
        body: `<!doctype html><meta http-equiv="refresh" content="0;url=${redirectTarget.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">`,
      });
      return;
    }
    await route.fulfill({ response });
  };
  await context.route('**/*', (route) => routeLifecycle.handle(route, handleRoute));

  try {
    await page.goto(APP_ORIGIN, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(700);
    await page.getByRole('button', { name: 'Open account menu' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Open account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign In', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    const email = syntheticEmail();
    const password = syntheticPassword();
    await page.getByLabel('Display name').fill('Synthetic Split Account');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    const verificationLink = await fixture.inbox.waitForLink(email, 'verification', 0);
    await page.goto(verificationLink, { waitUntil: 'commit' }).catch(() => {
      throw new Error('Could not open the local synthetic verification link');
    });
    await page.goto(APP_ORIGIN, { waitUntil: 'domcontentloaded' }).catch(() => {
      throw new Error('Could not return to the local MatMetrics app after verification');
    });
    await page.getByRole('button', { name: 'Open account menu' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Open account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign In', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'visible' });
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const legacySession = await readSession(page);
    const canonicalId = legacySession.user.id;
    await page.getByRole('button', { name: 'Open account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign-in methods' }).click();
    const methods = page.getByRole('dialog', { name: 'Sign-in methods' });
    await methods.getByLabel('Name for the new passkey').fill('Synthetic split passkey');
    await methods.getByRole('button', { name: 'Add', exact: true }).click();
    await methods.getByText('Synthetic split passkey', { exact: true }).waitFor({ state: 'visible' });
    assert.ok(registrationRpIds.length > 0 && registrationRpIds.every((id) => id === RP_ID));

    await candidate.seed(email, canonicalId);
    await fixture.restartFrontend({
      MATMETRICS_E2E_ALLOWED_HTTP_ORIGIN: `${fixture.authWorkerUrl},${candidate.localUrl}`,
      MATMETRICS_AUTH_ISSUER: APP_ORIGIN,
      MATMETRICS_AUTH_JWKS_URL: `${fixture.authWorkerUrl}/api/auth/jwks`,
      MATMETRICS_AUTH_AUDIENCE: 'matmetrics-api',
      MATMETRICS_AUTH_FRONTEND_ORIGIN: APP_ORIGIN,
      MATMETRICS_AUTH_HANDOFF_SECRET: randomBytes(32).toString('hex'),
      MATPORT_ONE_ACCOUNT_GATE_MODE: 'pilot',
      MATPORT_GATE_LEGACY_ISSUER: APP_ORIGIN,
      MATPORT_GATE_ISSUER: candidate.localUrl,
      MATPORT_GATE_CANONICAL_ID: canonicalId,
      MATPORT_GATE_SIGNIN_IDENTIFIER: email,
      MATPORT_AUTH_JWKS_URL: `${candidate.localUrl}/api/auth/jwks`,
      MATPORT_AUTH_WORKER_URL: candidate.localUrl,
    });
    await context.clearCookies();
    await page.goto(APP_ORIGIN, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.evaluate(async () => {
      const response = await fetch('/api/auth/get-session');
      const body = await response.json();
      return body?.user?.id ?? null;
    }), null);
    await page.getByRole('button', { name: 'Open account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign In', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'visible' });
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Use a passkey', exact: true }).click();
    const matportSession = await readSession(page).catch(() => null);
    if (!matportSession?.user?.id) {
      const alerts = await page.getByRole('alert').allInnerTexts().catch(() => []);
      const cookieNames = (await context.cookies(APP_ORIGIN)).map(cookie => cookie.name);
      throw new Error(`MatPort session missing after passkey sign-in (auth=${authStatuses.join(';') || 'none'}, alerts=${alerts.join(';') || 'none'}, cookies=${cookieNames.join(',') || 'none'}, proxy=${localProxyFailures.join(';') || 'none'}, client-errors=${clientErrors.join(',') || 'none'})`);
    }
    assert.equal(matportSession.user.id, canonicalId, 'the same virtual credential signs into the backfilled MatPort identity');
    const cookie = (await context.cookies(APP_ORIGIN)).find((item) => item.name.endsWith('matport.session_token'));
    assert.ok(cookie, 'MatPort issued its distinct browser session cookie');
    const tokenResponse = await page.evaluate(async () => {
      const response = await fetch('/api/auth/token', { cache: 'no-store' });
      return { status: response.status, body: await response.json() };
    });
    assert.equal(tokenResponse.status, 200, 'MatPort issued the normal MatMetrics API bearer token');
    assert.equal(typeof tokenResponse.body.token, 'string');
    return {
      page,
      context,
      close: async () => {
        await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId }).catch(() => {});
        await routeLifecycle.close();
        await context.close();
        assert.deepEqual(localProxyFailures, []);
      },
      email,
      password,
      canonicalId,
      cookie: `${cookie.name}=${cookie.value}`,
      apiToken: tokenResponse.body.token,
      credentialWasVirtual: true,
    };
  } catch (error) {
    await routeLifecycle.close().catch(() => {});
    await context.close().catch(() => {});
    throw error;
  }
}

test('rehearses recovery, MatPort identity backfill, MatMetrics routes, Keiko gateway, and route-only rollback locally', { timeout: 600_000 }, async (t) => {
  assert.ok(MATPORT_REVISION, 'MATPORT_REHEARSAL_REVISION is required; set it to the exact local MatPort commit');
  assert.ok(MATPORT_BRANCH, 'MATPORT_REHEARSAL_BRANCH is required; set it to the local MatPort branch name');
  assert.equal(Number(process.versions.node.split('.')[0]), 26, 'MatMetrics and Keiko pins require Node 26');
  assert.equal(git(matportRoot, ['rev-parse', 'HEAD']), MATPORT_REVISION, 'MatPort HEAD must match the pinned revision for this rehearsal');
  assert.equal(git(matportRoot, ['branch', '--show-current']) || 'detached', MATPORT_BRANCH);
  assert.equal(git(matmetricsRoot, ['rev-parse', 'HEAD']), MATMETRICS_REVISION);
  assert.equal(git(matmetricsRoot, ['status', '--porcelain', '--untracked-files=normal']), '', 'MatMetrics pin must be clean');
  assert.equal(git(keikoRoot, ['rev-parse', 'HEAD']), KEIKO_REVISION);
  assert.equal(git(keikoRoot, ['status', '--porcelain', '--untracked-files=normal']), '', 'Keiko pin must be clean');
  const keikoPackage = JSON.parse(await readFile(path.join(keikoRoot, 'package.json'), 'utf8'));
  assert.equal(keikoPackage.name, 'keiko-dojo');

  const tempRoot = await mkdtemp(path.join(tmpdir(), 'identity-split-route-e2e-'));
  let fixture;
  let browser;
  let candidate;
  const workers = [];
  let account;
  let dataWorker;
  let keikoWorker;
  let routeDispatcher;
  let mappingGateCount = 0;
  const issuedKeikoTokens = [];
  const keikoRequestAuth = [];
  const matportTokenExchanges = [];
  const routeResponseSnapshots = [];
  const originalFetch = globalThis.fetch;
  const previousEnv = {};
  try {
    fixture = await startAuthPasskeyFixture();
    const browserExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium';
    let executablePath;
    await access(browserExecutable).then(() => { executablePath = browserExecutable; }).catch(() => {});
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking', '--disable-component-update'],
    });
    candidate = await startCandidate(fixture, { enableKeikoExchange: true });
    const gitPinDiagnostic = `MatPort=${MATPORT_REVISION} MatMetrics=${MATMETRICS_REVISION} Keiko=${KEIKO_REVISION}`;
    t.diagnostic(`Pinned revisions: ${gitPinDiagnostic}`);
    const dbIds = {
      app: `metrics-app-${randomUUID()}`,
      appId: '00000000-0000-0000-0000-000000000003',
      keiko: `keiko-sessions-${randomUUID()}`,
      keikoId: '00000000-0000-0000-0000-000000000004',
    };
    const dataPersist = path.join(tempRoot, 'matmetrics-data-state');
    const keikoPersist = path.join(tempRoot, 'keiko-state');
    const dataSecret = randomBytes(32).toString('hex');
    const dataTemp = path.join(tempRoot, 'data');
    const keikoTemp = path.join(tempRoot, 'keiko');
    const { mkdir } = await import('node:fs/promises');
    await Promise.all([mkdir(dataTemp), mkdir(keikoTemp)]);

    const virtualSession = await addVirtualPasskey(browser, fixture, candidate);
    account = virtualSession;
    const { DatabaseSync } = await import('node:sqlite');
    const sourceIdentityFile = await findLocalDatabaseFile(fixture.stateDir, {
      table: 'user', column: 'id', value: account.canonicalId,
    });
    const targetIdentityFile = await findLocalDatabaseFile(path.join(fixture.tempDir, 'matport/state'), {
      table: 'user', column: 'id', value: account.canonicalId,
    });
    const sourceIdentityDb = new DatabaseSync(sourceIdentityFile, { readOnly: true });
    const targetIdentityDb = new DatabaseSync(targetIdentityFile, { readOnly: true });
    try {
      const profileColumns = 'id,name,email,emailVerified,image,createdAt,updatedAt';
      const sourceProfile = sourceIdentityDb.prepare(`SELECT ${profileColumns} FROM user WHERE id=?`).get(account.canonicalId);
      const targetProfile = targetIdentityDb.prepare(`SELECT ${profileColumns} FROM user WHERE id=?`).get(account.canonicalId);
      assert.deepEqual(targetProfile, sourceProfile, 'MatPort backfill preserves the complete canonical profile row');
      assert.equal(targetIdentityDb.prepare('SELECT count(*) AS count FROM passkey WHERE userId=?').get(account.canonicalId).count, 1,
        'only the synthetic public passkey row was backfilled');
    } finally {
      sourceIdentityDb.close();
      targetIdentityDb.close();
    }
    // Start a disposable MatMetrics Data Worker against the third split D1.
    dataWorker = await startLocalDataWorker(dataTemp, dbIds.app, dataPersist, dataSecret);
    workers.push(dataWorker.process);
    await runD1(dataWorker.wrangler, matmetricsRoot, dataWorker.configPath, dataPersist, dbIds.app, tempRoot,
      await readFile(APP_FIXTURE, 'utf8'), 'MatMetrics post-split app schema');

    const canonicalId = account.canonicalId;
    const otherId = 'synthetic-isolation-canary';
    const now = 1_800_000_000_000;
    const appSeed = [
      `INSERT INTO app_users(id,created_at,updated_at) VALUES (${quoteSql(canonicalId)},${now},${now});`,
      `INSERT INTO app_users(id,created_at,updated_at) VALUES (${quoteSql(otherId)},${now},${now});`,
      `INSERT INTO user_preferences(user_id,preferences_json,revision,updated_at) VALUES (${quoteSql(canonicalId)},${quoteSql(JSON.stringify({ theme: 'light', rehearsalLabel: 'account-a-original' }))},1,${now});`,
      `INSERT INTO user_preferences(user_id,preferences_json,revision,updated_at) VALUES (${quoteSql(otherId)},${quoteSql(JSON.stringify({ theme: 'dark', privateCanary: 'account-b-secret' }))},4,${now});`,
      `INSERT INTO plugin_enabled_overrides(user_id,plugin_id,enabled,updated_at) VALUES (${quoteSql(canonicalId)},'synthetic-plugin',1,${now});`,
    ].join('\n');
    await runD1(dataWorker.wrangler, matmetricsRoot, dataWorker.configPath, dataPersist, dbIds.app, tempRoot, appSeed, 'Seed synthetic MatMetrics app data');
    const mappingId = `better-auth:${canonicalId}`;
    const backfill = `INSERT INTO auth_identities(id,app_user_id,provider,provider_subject,created_at) VALUES (${quoteSql(mappingId)},${quoteSql(canonicalId)},'better-auth',${quoteSql(canonicalId)},${now}) ON CONFLICT(provider,provider_subject) DO NOTHING;`;
    await runD1(dataWorker.wrangler, matmetricsRoot, dataWorker.configPath, dataPersist, dbIds.app, tempRoot, backfill, 'Backfill canonical MatMetrics app mapping');
    await runD1(dataWorker.wrangler, matmetricsRoot, dataWorker.configPath, dataPersist, dbIds.app, tempRoot, backfill, 'Retry canonical MatMetrics app mapping');
    await runD1(dataWorker.wrangler, matmetricsRoot, dataWorker.configPath, dataPersist, dbIds.app, tempRoot, backfill, 'Replay canonical MatMetrics app mapping');

    keikoWorker = await startLocalKeiko(
      keikoTemp, dbIds.keiko, keikoPersist,
      fixture.authWorkerUrl, candidate.localUrl, account.canonicalId,
    );
    workers.push(keikoWorker.process);
    const sessionId = 'synthetic-keiko-session-existing';
    const sessionDate = '2025-11-30';
    const sessionPayload = {
      id: sessionId, date: sessionDate, category: 'Technical', effort: 3,
      techniques: ['O-soto-gari'], description: 'Synthetic existing Keiko session',
    };
    const keikoSeed = `INSERT INTO sessions(user_id,id,session_date,category,effort,payload,revision,created_at,updated_at) VALUES (${quoteSql(canonicalId)},${quoteSql(sessionId)},${quoteSql(sessionDate)},'Technical',3,${quoteSql(JSON.stringify(sessionPayload))},2,${quoteSql('2025-11-30T12:00:00.000Z')},${quoteSql('2025-11-30T12:00:00.000Z')});`;
    await runD1(keikoWorker.wrangler, keikoRoot, keikoWorker.configPath, keikoPersist, dbIds.keiko, tempRoot, keikoSeed, 'Seed existing synthetic Keiko session');

    const resetInboxStart = fixture.inbox.messages.length;
    const existingSession = await readSession(account.page);
    assert.equal(existingSession.user.id, canonicalId);
    const resetRequest = await account.page.evaluate(async (email) => {
      const response = await fetch('/api/auth/request-password-reset', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, redirectTo: `${window.location.origin}/reset-password` }),
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    }, account.email);
    assert.equal(resetRequest.status, 200, 'MatPort accepted the synthetic account recovery request');
    const resetLink = await fixture.inbox.waitForLink(account.email, 'password-reset', resetInboxStart);
    const resetMessages = fixture.inbox.messages.slice(resetInboxStart)
      .filter((message) => message.to === account.email && /set or reset your .*password/i.test(message.subject));
    assert.equal(resetMessages.length, 1, 'the test-only inbox received one recovery link for the synthetic account');
    const resetLinkUrl = new URL(resetLink);
    assert.equal(resetLinkUrl.origin, APP_ORIGIN, 'the test-only recovery inbox received a same-origin link');
    await account.page.goto(resetLink, { waitUntil: 'commit' });
    await account.page.getByLabel('New password').waitFor({ state: 'visible' });
    const recoveredPassword = syntheticPassword();
    await account.page.getByLabel('New password').fill(recoveredPassword);
    await account.page.getByLabel('Confirm password').fill(recoveredPassword);
    await account.page.getByRole('button', { name: 'Update password', exact: true }).click();
    await account.page.getByText('Password updated', { exact: true }).waitFor({ state: 'visible' });
    const resetToken = new URL(account.page.url()).searchParams.get('token');
    assert.ok(resetToken, 'the recovery link carried the reset token to the same-origin reset screen');

    const sessionAfterReset = await account.page.evaluate(async () => {
      const response = await fetch('/api/auth/get-session', { cache: 'no-store' });
      const body = await response.json().catch(() => null);
      return body?.session?.id ?? null;
    });
    assert.equal(sessionAfterReset, null, 'password recovery revoked the pre-reset browser session');
    const targetState = path.join(fixture.tempDir, 'matport/state');
    const targetDatabaseFile = await findLocalDatabaseFile(targetState, {
      table: 'user', column: 'id', value: canonicalId,
    });
    const targetDatabase = new DatabaseSync(targetDatabaseFile, { readOnly: true });
    try {
      assert.equal(
        targetDatabase.prepare('SELECT count(*) AS count FROM session WHERE id = ?').get(existingSession.session.id).count,
        0,
        'the old MatPort session row was removed by password recovery',
      );
    } finally {
      targetDatabase.close();
    }

    const replay = await account.page.evaluate(async ({ token, password }) => {
      const response = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, newPassword: password }),
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    }, { token: resetToken, password: syntheticPassword() });
    assert.ok(replay.status >= 400, 'the consumed recovery link cannot be replayed');

    await account.page.getByRole('link', { name: 'Return to MatMetrics', exact: true }).click();
    await account.page.getByRole('button', { name: 'Open account menu' }).waitFor({ state: 'visible' });
    await account.page.getByRole('button', { name: 'Open account menu' }).click();
    await account.page.getByRole('menuitem', { name: 'Sign In', exact: true }).click();
    await account.page.getByRole('dialog').waitFor({ state: 'visible' });
    await account.page.getByLabel('Email').fill(account.email);
    await account.page.getByLabel('Password').fill(recoveredPassword);
    await account.page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const recoveredSession = await readSession(account.page);
    assert.equal(recoveredSession.user.id, canonicalId, 'fresh password sign-in after recovery keeps the canonical account ID');
    assert.notEqual(recoveredSession.session.id, existingSession.session.id, 'fresh sign-in creates a new session');
    const recoveredCookie = (await account.context.cookies(APP_ORIGIN)).find((item) => item.name.endsWith('matport.session_token'));
    assert.ok(recoveredCookie, 'fresh password sign-in issued the normal browser session cookie');
    account.cookie = `${recoveredCookie.name}=${recoveredCookie.value}`;
    account.password = recoveredPassword;
    const recoveredTokenResponse = await account.page.evaluate(async () => {
      const response = await fetch('/api/auth/token', { cache: 'no-store' });
      return { status: response.status, body: await response.json().catch(() => null) };
    });
    assert.equal(recoveredTokenResponse.status, 200);
    assert.ok(recoveredTokenResponse.body?.token, 'recovered token response body must contain a token');
    account.apiToken = recoveredTokenResponse.body.token;

    const envValues = {
      NODE_ENV: 'test',
      MATMETRICS_E2E_ALLOW_LOCAL_AUTH_ISSUER: 'true',
      CLOUDFLARE_AUTH_WORKER_URL: fixture.authWorkerUrl,
      CLOUDFLARE_DATA_WORKER_URL: dataWorker.localUrl,
      MATMETRICS_INTERNAL_API_SECRET: dataSecret,
      MATMETRICS_AUTH_FRONTEND_ORIGIN: APP_ORIGIN,
      MATMETRICS_AUTH_ISSUER: APP_ORIGIN,
      MATMETRICS_AUTH_JWKS_URL: `${fixture.authWorkerUrl}/api/auth/jwks`,
      MATMETRICS_AUTH_AUDIENCE: 'matmetrics-api',
      MATPORT_ONE_ACCOUNT_GATE_MODE: 'pilot',
      MATPORT_GATE_CANONICAL_ID: canonicalId,
      MATPORT_GATE_SIGNIN_IDENTIFIER: account.email,
      MATPORT_GATE_LEGACY_ISSUER: APP_ORIGIN,
      MATPORT_GATE_ISSUER: candidate.localUrl,
      MATPORT_AUTH_JWKS_URL: `${candidate.localUrl}/api/auth/jwks`,
      MATPORT_AUTH_WORKER_URL: candidate.localUrl,
      KEIKO_API_BASE_URL: keikoWorker.localUrl,
      KEIKO_SESSION_CUTOVER_USER_IDS: canonicalId,
    };
    for (const [key, value] of Object.entries(envValues)) {
      previousEnv[key] = process.env[key];
      process.env[key] = value;
    }
    const routePath = path.join(matmetricsRoot, 'src/app/api/[...path]/route.ts');
    routeDispatcher = await import(pathToFileURL(routePath).href);
    const mappedRoute = async (request) => {
      // The app route is invoked only after the application D1 has exactly one
      // canonical provider mapping. This fail-closed preflight is part of the
      // local rehearsal harness; the API handler still uses its current token contract.
      const dbPath = await findLocalDatabaseFile(dataPersist, {
        table: 'app_users', column: 'id', value: canonicalId,
      });
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const preflight = evaluateMappingPreflight(db.prepare(buildMappingPreflightQuery(canonicalId)).all());
        if (!preflight.ready) {
          return new Response(JSON.stringify({ error: 'Canonical app-user mapping is unavailable' }), {
            status: 409, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
          });
        }
        mappingGateCount += 1;
        const handler = routeDispatcher[request.method] ?? routeDispatcher.GET;
        return handler(request);
      } finally {
        db.close();
      }
    };
    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const headers = input instanceof Request ? input.headers : new Headers(init?.headers);
      const response = await originalFetch(input, init);
      if (url === `${candidate.localUrl}/__internal/keiko-token`) {
        const envelope = await response.clone().json().catch(() => null);
        if (typeof envelope?.token === 'string') {
          issuedKeikoTokens.push(envelope.token);
          matportTokenExchanges.push({
            token: envelope.token,
            cookie: headers.get('cookie'),
            authorization: headers.get('authorization'),
          });
        }
      }
      if (url.startsWith(`${keikoWorker.localUrl}/`)) {
        keikoRequestAuth.push({ authorization: headers.get('authorization'), cookie: headers.get('cookie') });
      }
      return response;
    };

    const makeAppRequest = (pathname) => createNextRequest(matmetricsRoot, `${APP_ORIGIN}${pathname}`, {
      headers: {
        authorization: `Bearer ${account.apiToken}`,
        cookie: account.cookie,
        origin: APP_ORIGIN,
        'sec-fetch-site': 'same-origin',
      },
    });
    const prefsBefore = await mappedRoute(makeAppRequest('/api/preferences'));
    assert.equal(prefsBefore.status, 200);
    routeResponseSnapshots.push(await snapshotResponse(prefsBefore));
    const prefsBeforeBody = await prefsBefore.json();
    assert.deepEqual(prefsBeforeBody, {
      preferences: { theme: 'light', rehearsalLabel: 'account-a-original' }, revision: 1,
    });
    assert.equal(JSON.stringify(prefsBeforeBody).includes('account-b-secret'), false);
    const { requireAuthenticatedUser } = await import(pathToFileURL(path.join(matmetricsRoot, 'src/lib/server-auth.ts')).href);
    const pilotRoute = await requireAuthenticatedUser(makeAppRequest('/api/preferences'));
    assert.equal(pilotRoute.oneAccountRoute?.application, 'matport');
    assert.equal(pilotRoute.oneAccountRoute?.writer, 'matport');
    const sessionsBefore = await mappedRoute(makeAppRequest('/api/sessions/list'));
    assert.equal(sessionsBefore.status, 200);
    routeResponseSnapshots.push(await snapshotResponse(sessionsBefore));
    const sessionsBeforeBody = await sessionsBefore.json();
    assert.equal(sessionsBeforeBody.sessions.length, 1);
    assert.equal(sessionsBeforeBody.sessions[0].id, sessionId);
    assert.equal(sessionsBeforeBody.sessions[0].keikoRevision, 2);
    assert.equal(JSON.stringify(sessionsBeforeBody).includes('account-b-secret'), false);
    const beforeHeaders = account.cookie;
    assert.ok(beforeHeaders.includes('matport.session_token='));

    const tokenPayload = JSON.parse(Buffer.from(account.apiToken.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(tokenPayload.sub, canonicalId);
    assert.equal(tokenPayload.appUserId, canonicalId);
    assert.equal(tokenPayload.aud, 'matmetrics-api');

    const missingMapping = `DELETE FROM auth_identities WHERE provider='better-auth' AND provider_subject=${quoteSql(canonicalId)};`;
    await runD1(dataWorker.wrangler, matmetricsRoot, dataWorker.configPath, dataPersist, dbIds.app, tempRoot, missingMapping, 'Simulate missing MatMetrics mapping');
    const gatesBeforeMissing = mappingGateCount;
    const actualMissing = await routeDispatcher.GET(makeAppRequest('/api/preferences'));
    assert.equal(actualMissing.status, 403, 'the server gate rejects the missing mapping');
    const missingResponse = await mappedRoute(makeAppRequest('/api/preferences'));
    assert.equal(missingResponse.status, 409, 'a missing mapping must fail before app-data dispatch');
    assert.equal(mappingGateCount, gatesBeforeMissing, 'the actual application handler is not called without a mapping');
    await runD1(dataWorker.wrangler, matmetricsRoot, dataWorker.configPath, dataPersist, dbIds.app, tempRoot, backfill, 'Restore canonical app mapping');

    const decoyId = 'synthetic-decoy-app-user';
    await runD1(dataWorker.wrangler, matmetricsRoot, dataWorker.configPath, dataPersist, dbIds.app, tempRoot,
      `INSERT INTO app_users(id,created_at,updated_at) VALUES (${quoteSql(decoyId)},${now},${now});`,
      'Prepare FK-valid synthetic conflict target');
    const conflictDetail = await runD1(dataWorker.wrangler, matmetricsRoot, dataWorker.configPath, dataPersist, dbIds.app, tempRoot,
      `INSERT INTO auth_identities(id,app_user_id,provider,provider_subject,created_at) VALUES ('synthetic-conflicting-link',${quoteSql(decoyId)},'better-auth',${quoteSql(canonicalId)},${now});`,
      'Reject conflicting MatMetrics mapping', true);
    assert.match(conflictDetail, /IDENTITY_MAPPING_CONFLICT/);
    await runD1(dataWorker.wrangler, matmetricsRoot, dataWorker.configPath, dataPersist, dbIds.app, tempRoot,
      `DELETE FROM app_users WHERE id=${quoteSql(decoyId)};`, 'Remove unmapped synthetic conflict target');
    const afterConflict = await mappedRoute(makeAppRequest('/api/preferences'));
    assert.equal(afterConflict.status, 200);
    routeResponseSnapshots.push(await snapshotResponse(afterConflict));
    const afterConflictBody = await afterConflict.text();
    assert.match(afterConflictBody, /account-a-original/);
    assert.equal(afterConflictBody.includes('account-b-secret'), false, 'a conflicting provider link cannot expose the other app user');

    const profileName = 'Synthetic Split Account Updated After Route Switch';
    const profileChange = await account.page.evaluate(async (name) => {
      const response = await fetch('/api/auth/update-user', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    }, profileName);
    assert.equal(profileChange.status, 200, 'profile edit uses the actual MatPort authentication route');
    assert.equal((await readSession(account.page)).user.name, profileName);
    const updatedToken = await account.page.evaluate(async () => {
      const response = await fetch('/api/auth/token', { cache: 'no-store' });
      return { status: response.status, body: await response.json() };
    });
    assert.equal(updatedToken.status, 200);
    account.apiToken = updatedToken.body.token;
    const updatedClaims = JSON.parse(Buffer.from(account.apiToken.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(updatedClaims.sub, canonicalId);
    assert.equal(updatedClaims.appUserId, canonicalId);

    // Route-only rollback: freeze MatPort identity changes for the mapping
    // reconciliation window, repeat the idempotent mapping replay, and read via
    // MatMetrics' real dispatcher while MatPort remains the identity source.
    const identityConfig = path.join(fixture.tempDir, 'matport/wrangler.json');
    const identityState = path.join(fixture.tempDir, 'matport/state');
    const identityDatabase = 'matport-handoff-fixture';
    const matportWrangler = path.join(matportRoot, 'node_modules/.bin/wrangler');
    await runD1(matportWrangler, matportRoot, identityConfig, identityState, identityDatabase, tempRoot,
      `CREATE TRIGGER route_rollback_freeze_identity_updates BEFORE UPDATE ON user BEGIN SELECT RAISE(ABORT,'IDENTITY_WRITES_FROZEN'); END;`,
      'Freeze MatPort identity writes during route reconciliation');
    const frozenWrite = await runD1(matportWrangler, matportRoot, identityConfig, identityState, identityDatabase, tempRoot,
      `UPDATE user SET updatedAt=updatedAt+1 WHERE id=${quoteSql(canonicalId)};`,
      'Reject identity writes while frozen', true);
    assert.match(frozenWrite, /IDENTITY_WRITES_FROZEN/);
    await runD1(dataWorker.wrangler, matmetricsRoot, dataWorker.configPath, dataPersist, dbIds.app, tempRoot, backfill, 'Route rollback mapping reconciliation');
    await runD1(dataWorker.wrangler, matmetricsRoot, dataWorker.configPath, dataPersist, dbIds.app, tempRoot, backfill, 'Route rollback mapping retry');

    process.env.MATPORT_ONE_ACCOUNT_GATE_MODE = 'rollback';
    const rollbackRoute = await requireAuthenticatedUser(makeAppRequest('/api/preferences'));
    assert.deepEqual(rollbackRoute.oneAccountRoute, {
      application: 'matmetrics', writer: 'matport', session: 'matport',
    });

    const routeAfterRollback = await mappedRoute(makeAppRequest('/api/preferences'));
    assert.equal(routeAfterRollback.status, 200);
    routeResponseSnapshots.push(await snapshotResponse(routeAfterRollback));
    assert.deepEqual(await routeAfterRollback.json(), prefsBeforeBody, 'application data remains attached to its original app-user ID');
    const sessionsAfterRollback = await mappedRoute(makeAppRequest('/api/sessions/list'));
    assert.equal(sessionsAfterRollback.status, 200);
    routeResponseSnapshots.push(await snapshotResponse(sessionsAfterRollback));
    const sessionsAfterRollbackBody = await sessionsAfterRollback.json();
    assert.equal(sessionsAfterRollbackBody.sessions.length, 1, 'sessions list must have exactly one entry after rollback');
    assert.equal(sessionsAfterRollbackBody.sessions[0].id, sessionId);
    assert.equal(sessionsAfterRollbackBody.sessions[0].keikoRevision, 2);
    const identityFile = await findLocalDatabaseFile(identityState, {
      table: 'user', column: 'id', value: canonicalId,
    });
    const identityDb = new DatabaseSync(identityFile, { readOnly: true });
    let storedProfile;
    let legacyProfile;
    let appMappingRows;
    let appUserIds;
    try {
      storedProfile = identityDb.prepare('SELECT id,name,email FROM user WHERE id=?').get(canonicalId);
    } finally {
      identityDb.close();
    }
    const sourceFile = await findLocalDatabaseFile(fixture.stateDir, {
      table: 'user', column: 'id', value: canonicalId,
    });
    const sourceDb = new DatabaseSync(sourceFile, { readOnly: true });
    try {
      legacyProfile = sourceDb.prepare('SELECT id,name,email FROM user WHERE id=?').get(canonicalId);
    } finally {
      sourceDb.close();
    }
    const appFile = await findLocalDatabaseFile(dataPersist, {
      table: 'app_users', column: 'id', value: canonicalId,
    });
    const appDb = new DatabaseSync(appFile, { readOnly: true });
    try {
      appMappingRows = appDb.prepare("SELECT app_user_id,provider_subject FROM auth_identities WHERE provider='better-auth' AND provider_subject=?").all(canonicalId).map((row) => ({ ...row }));
      appUserIds = appDb.prepare('SELECT id FROM app_users ORDER BY id').all().map((row) => row.id);
    } finally {
      appDb.close();
    }
    assert.deepEqual({ ...storedProfile }, { id: canonicalId, name: profileName, email: account.email });
    assert.equal(legacyProfile.name, 'Synthetic Split Account', 'MatMetrics legacy source was not a second identity writer');
    assert.deepEqual(appMappingRows, [{ app_user_id: canonicalId, provider_subject: canonicalId }]);
    assert.ok(appUserIds.includes(canonicalId));
    assert.equal(appUserIds.includes(decoyId), false, 'the rejected conflict did not leave another app identity');

    await runD1(matportWrangler, matportRoot, identityConfig, identityState, identityDatabase, tempRoot,
      'DROP TRIGGER route_rollback_freeze_identity_updates;', 'Resume MatPort as sole identity writer');
    await runD1(matportWrangler, matportRoot, identityConfig, identityState, identityDatabase, tempRoot,
      `UPDATE user SET updatedAt=updatedAt WHERE id=${quoteSql(canonicalId)};`,
      'Verify MatPort remains writable after route-only rollback');

    assert.ok(issuedKeikoTokens.length >= 2, 'the MatMetrics session route exchanged for a scoped Keiko token');
    for (const token of issuedKeikoTokens) {
      assert.equal(account.apiToken.includes(token), false);
      const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
      assert.equal(claims.sub, canonicalId);
      assert.equal(claims.appUserId, canonicalId);
      assert.equal(claims.aud, 'keiko-dojo-api');
      assert.equal(claims.scope, 'sessions:read');
    }
    for (const response of routeResponseSnapshots) {
      const exposedText = `${response.body}\n${response.headers}`;
      for (const token of issuedKeikoTokens) assert.equal(exposedText.includes(token), false);
    }
    assert.ok(matportTokenExchanges.every((exchange) => exchange.cookie === account.cookie));
    assert.ok(matportTokenExchanges.every((exchange) => exchange.authorization?.startsWith('Bearer ')));
    assert.ok(keikoRequestAuth.length >= 2);
    for (const entry of keikoRequestAuth) {
      assert.equal(entry.cookie, null, 'MatPort session cookies stay between MatMetrics and MatPort');
      assert.ok(issuedKeikoTokens.includes(entry.authorization?.slice('Bearer '.length)));
    }
    assert.deepEqual(
      fixture.inbox.messages.map((message) => message.to),
      [account.email, account.email],
      'the local inbox received only this account’s verification and recovery messages',
    );
    assert.equal(fixture.inbox.unexpectedRequests(), 0, 'the synthetic inbox received no unexpected requests');

    const summary = `Passed: the synthetic legacy canary and enrolled identity completed the browser route rehearsal, single-use recovery, session revocation, and route-only rollback. Preferences and the Keiko session remained linked; MatPort remained the sole identity writer. Fake inbox messages=${fixture.inbox.messages.length}.`;
    const sensitiveValues = [account.email, account.password, canonicalId, account.cookie, account.apiToken, ...issuedKeikoTokens];
    const includesSensitiveValue = sensitiveValues.some((value) => value.length > 0 && summary.includes(value));
    assert.equal(includesSensitiveValue, false, 'rehearsal diagnostics must not expose identity or token material');
    t.diagnostic(summary);
    t.diagnostic('Not exercised: existing source sessions were not backfilled; physical-device passkeys were not used; no password hash transfer, production account, email delivery, deployment, or writer handback was attempted.');
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await account?.close().catch(() => {});
    await Promise.all(workers.reverse().map((worker) => worker.stop()));
    await browser?.close().catch(() => {});
    await candidate?.stop().catch(() => {});
    await fixture?.stop().catch(() => {});
    await rm(tempRoot, { recursive: true, force: true });
  }
});

async function findLocalDatabaseFile(statePath, { table, column, value }) {
  const { readdir } = await import('node:fs/promises');
  const { DatabaseSync } = await import('node:sqlite');
  const files = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute);
      } else if (entry.name.endsWith('.sqlite')) {
        files.push(absolute);
      }
    }
  }
  await walk(statePath);
  assert.match(table, /^[a-z_][A-Za-z0-9_]*$/);
  assert.match(column, /^[a-z_][A-Za-z0-9_]*$/);
  const matches = [];
  for (const file of files) {
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const row = db.prepare(`SELECT 1 AS found FROM ${table} WHERE ${column}=? LIMIT 1`).get(value);
      if (row) matches.push({ file, modifiedAt: (await stat(file)).mtimeMs });
    } catch {
      // D1 persistence can contain historical snapshots that do not have the current schema.
    } finally {
      db?.close();
    }
  }
  assert.ok(matches.length, `Local D1 has the expected ${table}.${column} row`);
  matches.sort((left, right) => right.modifiedAt - left.modifiedAt);
  return matches[0].file;
}

async function snapshotResponse(response) {
  return {
    body: await response.clone().text(),
    headers: Array.from(response.headers.entries()).map(([name, value]) => `${name}: ${value}`).join('\n'),
  };
}
