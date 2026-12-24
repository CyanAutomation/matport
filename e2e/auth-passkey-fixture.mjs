import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLoopbackPort } from './support/port.mjs';

export const APP_ORIGIN = 'https://matmetrics-teal.vercel.app';
export const RP_ID = 'matmetrics-teal.vercel.app';
export const WRONG_RP_ID = 'wrong.example';

// The route rehearsal runner pins the exact source checkout before using it.
const repoRoot = path.resolve(process.env.MATMETRICS_CHECKOUT ?? '');
if (!process.env.MATMETRICS_CHECKOUT) throw new Error('MATMETRICS_CHECKOUT is required');
const workerRoot = path.join(repoRoot, 'workers/matmetrics-auth');
const workerBundleBuilder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'build-source-worker.mjs');
const workerBin = path.join(workerRoot, 'node_modules/.bin/wrangler');
const nextBin = path.join(repoRoot, 'node_modules/next/dist/bin/next');
const migrationsDir = path.join(repoRoot, 'workers/matmetrics-data/migrations');
const databaseName = 'matmetrics-auth-browser-fixture';

function secret() {
  return randomBytes(32).toString('base64url');
}

async function run(description, command, args, options = {}) {
  await new Promise((resolve, reject) => {
    let output = '';
    const child = spawn(command, args, {
      ...options,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    child.once('error', () => reject(new Error(`Could not start ${description}`)));
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else {
        const safeLines = output.split(/\r?\n/).filter((line) =>
          /\b(?:error|failed|cannot|unsupported|invalid)\b/i.test(line) &&
          !/secret|token|password|cookie|credential|reset|authorization|api[_ -]?key|https?:\/\//i.test(line)
        ).slice(-4);
        reject(new Error(`${description} failed${safeLines.length ? `: ${safeLines.join(' | ')}` : ''}`));
      }
    });
  });
}

function startProcess(command, args, options) {
  const child = spawn(command, args, {
    ...options,
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let exited = false;
  child.once('exit', () => { exited = true; });
  child.once('error', () => { exited = true; });
  return {
    child,
    exited: () => exited,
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

async function waitFor(description, check, processHandles, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (processHandles.some((process) => process.exited())) {
      throw new Error(`${description} stopped before becoming ready`);
    }
    try {
      if (await check()) return;
    } catch {
      // Continue polling until the local service is ready.
    }
    await delay(200);
  }
  throw new Error(`${description} did not become ready`);
}

function createFakeInbox() {
  const messages = [];
  let unexpectedRequests = 0;
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== 'POST' || request.url !== '/deliver') {
        unexpectedRequests += 1;
        response.writeHead(404).end();
        return;
      }

      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        response.writeHead(400).end();
        return;
      }
      if (
        typeof payload?.to !== 'string' ||
        !payload.to.endsWith('@example.test') ||
        typeof payload?.text !== 'string' ||
        typeof payload?.subject !== 'string'
      ) {
        response.writeHead(400).end();
        return;
      }
      messages.push({ to: payload.to, subject: payload.subject, text: payload.text });
      response.writeHead(202).end();
    } catch {
      if (!response.headersSent && !response.destroyed) response.writeHead(500).end();
      else response.destroy();
    }
  });

  return {
    server,
    messages,
    unexpectedRequests: () => unexpectedRequests,
    async waitForLink(email, kind, afterIndex, timeoutMs = 15_000) {
      const deadline = Date.now() + timeoutMs;
      const subjectPattern = kind === 'verification'
        ? /verify your email/i
        : /set or reset your .*password/i;
      while (Date.now() < deadline) {
        const message = messages.slice(afterIndex).find((candidate) =>
          candidate.to === email && subjectPattern.test(candidate.subject)
        );
        if (message) {
          const rawLink = message.text.match(/https?:\/\/[^\s<>"']+/)?.[0];
          if (!rawLink) throw new Error('Fake inbox received an email without a same-origin link');
          const link = new URL(rawLink);
          if (link.origin !== APP_ORIGIN) throw new Error('Fake inbox received a link from an unexpected origin: ' + link.origin);
          return link.href;
        }
        await delay(25);
      }
      throw new Error(`Fake inbox did not receive the synthetic ${kind} email`);
    },
  };
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

export async function startAuthPasskeyFixture() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'matmetrics-auth-browser-'));
  const appRoot = path.join(tempDir, 'app');
  const stateDir = path.join(tempDir, 'wrangler-state');
  const bundlePath = path.join(tempDir, 'auth-worker.mjs');
  const configPath = path.join(tempDir, 'wrangler.jsonc');
  const devVarsPath = path.join(tempDir, '.dev.vars');
  const inbox = createFakeInbox();
  const frontendPort = await getLoopbackPort();
  const workerPort = await getLoopbackPort();
  const inboxPort = await listen(inbox.server);
  const inboxUrl = `http://127.0.0.1:${inboxPort}/deliver`;
  const authWorkerUrl = `http://127.0.0.1:${workerPort}`;
  const localRuntimeEnv = {
    ...process.env,
    HOME: tempDir,
    XDG_CONFIG_HOME: path.join(tempDir, 'xdg-config'),
    WRANGLER_LOG_PATH: path.join(tempDir, 'wrangler.log'),
    WRANGLER_SEND_METRICS: 'false',
  };
  const metrics = {
    unexpectedBrowserOrigins: [],
    staticAssetStatuses: [],
    staticAssetTypes: [],
    clientErrorNames: [],
    failedBrowserRequestCount: 0,
    authStatuses: new Map(),
    registrationRpIds: [],
    sessionCookie: null,
    browserResponses: [],
    localProxyFailures: [],
    redirectTargets: [],
    failedNavigations: [],
    adaptedRedirectCount: 0,
    wrongOriginRedirects: [],
  };
  const processes = [];

  try {
    await run('Auth Worker fixture bundle', process.execPath, [workerBundleBuilder], {
      cwd: workerRoot,
      env: {
        ...localRuntimeEnv,
        MATMETRICS_AUTH_BROWSER_BUNDLE_PATH: bundlePath,
      },
    });

    const config = {
      name: databaseName,
      main: './auth-worker.mjs',
      compatibility_date: '2026-09-15',
      compatibility_flags: ['nodejs_compat'],
      vars: {
        ENVIRONMENT: 'development',
        MATMETRICS_AUTH_PUBLIC_URL: APP_ORIGIN,
        MATMETRICS_AUTH_FRONTEND_ORIGIN: APP_ORIGIN,
        MATMETRICS_AUTH_RP_ID: RP_ID,
        MATMETRICS_AUTH_ISSUER: APP_ORIGIN,
        MATMETRICS_AUTH_AUDIENCE: 'matmetrics-api',
        MATMETRICS_AUTH_EMAIL_FROM: 'MatMetrics Test <auth@example.test>',
        MATMETRICS_EMAIL_PASSWORD_SIGNUP_ENABLED: 'true',
        MATMETRICS_AUTH_SIGNIN_ENABLED: 'true',
        MATMETRICS_PASSKEY_ENROLMENT_ENABLED: 'true',
        MATMETRICS_TEST_INBOX_URL: inboxUrl,
      },
      d1_databases: [{
        binding: 'DB',
        database_name: databaseName,
        database_id: '00000000-0000-0000-0000-000000000001',
        migrations_dir: path.relative(tempDir, migrationsDir),
      }],
      ratelimits: [
        { name: 'AUTH_SIGNIN_LIMITER', namespace_id: '991001', simple: { limit: 300, period: 60 } },
        { name: 'AUTH_REGISTRATION_LIMITER', namespace_id: '991002', simple: { limit: 300, period: 60 } },
      ],
    };
    await writeFile(configPath, JSON.stringify(config, null, 2));
    await writeFile(
      devVarsPath,
      `BETTER_AUTH_SECRET=${secret()}\nRESEND_API_KEY=re_test_${secret()}\n`,
      { mode: 0o600 }
    );

    const wranglerArgs = ['--config', configPath, '--persist-to', stateDir];
    await run('local D1 migration setup', workerBin, [
      'd1', 'migrations', 'apply', databaseName, '--local', ...wranglerArgs,
    ], { cwd: tempDir, env: localRuntimeEnv });

    const workerProcess = startProcess(workerBin, [
      'dev', '--local', '--ip', '127.0.0.1', '--port', String(workerPort), ...wranglerArgs,
    ], { cwd: tempDir, env: localRuntimeEnv });
    processes.push(workerProcess);
    await waitFor('local Auth Worker', async () => {
      const response = await fetch(`${authWorkerUrl}/healthz`);
      return response.ok;
    }, processes);

    const frontendEnv = {
      ...process.env,
      HOME: tempDir,
      XDG_CONFIG_HOME: path.join(tempDir, 'xdg-config'),
      WRANGLER_LOG_PATH: path.join(tempDir, 'wrangler.log'),
      CLOUDFLARE_AUTH_WORKER_URL: authWorkerUrl,
      NEXT_PUBLIC_BETTER_AUTH_ENABLED: 'true',
      NEXT_PUBLIC_EMAIL_PASSWORD_SIGNUP_ENABLED: 'true',
      NEXT_PUBLIC_PASSKEY_ENROLMENT_ENABLED: 'true',
      NEXT_TELEMETRY_DISABLED: '1',
      SENTRY_DSN: '',
      MATMETRICS_E2E_ALLOWED_HTTP_ORIGIN: authWorkerUrl,
      MATPORT_ONE_ACCOUNT_GATE_MODE: 'off',
      MATMETRICS_E2E_ALLOW_LOCAL_AUTH_ISSUER: 'true',
      WRANGLER_SEND_METRICS: 'false',
    };
    await mkdir(appRoot, { recursive: true });
    await cp(repoRoot, appRoot, {
      recursive: true,
      filter(source) {
        const relative = path.relative(repoRoot, source);
        if (!relative) return true;
        const parts = relative.split(path.sep);
        if (parts.some((part) => ['.git', 'node_modules', '.next', '.vercel', 'coverage'].includes(part))) return false;
        if (path.basename(source).startsWith('.env')) return false;
        return true;
      },
    });
    await symlink(path.join(repoRoot, 'node_modules'), path.join(appRoot, 'node_modules'), 'dir');
    const networkGuard = path.join(repoRoot, 'e2e/support/frontend-network-guard.mjs');
    await run('temporary MatMetrics production build', process.execPath, [
      '--import', networkGuard, nextBin, 'build', '--webpack',
    ], { cwd: appRoot, env: frontendEnv });

    const nextProcess = startProcess(process.execPath, [
      '--import', networkGuard,
      nextBin, 'start', '--hostname', '127.0.0.1', '--port', String(frontendPort),
    ], { cwd: appRoot, env: frontendEnv });
    processes.push(nextProcess);

    const frontendUrl = `http://127.0.0.1:${frontendPort}`;
    await waitFor('local MatMetrics app', async () => {
      const response = await fetch(frontendUrl);
      return response.status === 200;
    }, processes, 120_000);

    let activeFrontendProcess = nextProcess;
    async function restartFrontend(overrides = {}) {
      await activeFrontendProcess.stop();
      const index = processes.indexOf(activeFrontendProcess);
      if (index >= 0) processes.splice(index, 1);
      activeFrontendProcess = startProcess(process.execPath, [
        '--import', networkGuard,
        nextBin, 'start', '--hostname', '127.0.0.1', '--port', String(frontendPort),
      ], { cwd: appRoot, env: { ...frontendEnv, ...overrides } });
      processes.push(activeFrontendProcess);
      await waitFor('restarted local MatMetrics app', async () => {
        const response = await fetch(frontendUrl);
        return response.status === 200;
      }, processes, 120_000);
    }

    return {
      appOrigin: APP_ORIGIN,
      rpId: RP_ID,
      wrongRpId: WRONG_RP_ID,
      frontendUrl,
      authWorkerUrl,
      stateDir,
      inboxUrl,
      tempDir,
      inbox,
      metrics,
      restartFrontend,
      async stop() {
        await Promise.all(processes.slice().reverse().map((process) => process.stop()));
        await new Promise((resolve) => inbox.server.close(resolve));
        await rm(tempDir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await Promise.all(processes.slice().reverse().map((process) => process.stop()));
    await new Promise((resolve) => inbox.server.close(resolve));
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}

export function syntheticPassword() {
  return `${randomBytes(24).toString('base64url')}Aa7!`;
}

export function syntheticEmail() {
  return `phase1b-${randomUUID()}@example.test`;
}
