import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createGitHubOidcTokenSupplier, decodeJwtPayload, OIDC_AUDIENCE, verifyOidcToken } from './github-oidc.mjs';
import { validateScope, verifyVercelReadback, safeCorrelation } from './vercel-preview-rehearsal.mjs';
import { readJson } from './rehearsal-http.mjs';

const ROUTES = new Map([
  ['/api/auth/__handoff', 'POST'], ['/api/auth/sign-in/email', 'POST'],
  ['/api/auth/sign-out', 'POST'], ['/api/auth/get-session', 'GET'], ['/api/auth/token', 'GET'],
  ['/api/auth/update-user', 'POST'], ['/api/auth/request-password-reset', 'POST'],
  ['/api/auth/reset-password', 'POST'], ['/api/preferences', 'GET|PUT'], ['/api/sessions/list', 'GET'],
]);
const READINESS_ROUTE = '/api/internal/legacy-history-rehearsal/ready';
const reportableRoute = route => ROUTES.has(route) || route === READINESS_ROUTE;
class GateFailure extends Error {
  constructor(code, response) {
    super(code);
    this.code = code;
    if (reportableRoute(response?.route)) this.route = response.route;
    if (response && Number.isInteger(response.status) && response.status >= 100 && response.status <= 599) {
      this.httpStatus = response.status;
      try { this.correlation = safeCorrelation({ headers: new Headers(response.headers ?? {}) }); } catch {}
    }
  }
}
const fail = (code, response) => { throw new GateFailure(code, response); };
const requireThat = (value, code) => { if (!value) fail(code); };
const parse = (response) => {
  try { return JSON.parse(response.body); } catch { fail('invalid_response', response); }
};
const status = (response, expected = 200) => {
  if (response.status !== expected) fail('unexpected_status', response);
};

export function validateGateWindow(env, now = Date.now()) {
  const match = /^matport-gate-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(env.VERCEL_PROJECT_NAME ?? '');
  requireThat(env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
    /^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '') && match && Number.isFinite(now), 'invalid_scope');
  const [, y, m, d, h, min] = match;
  const iso = `${y}-${m}-${d}T${h}:${min}:00Z`;
  const start = Date.parse(iso);
  const end = Date.parse(env.MATPORT_GATE_EXPIRES_AT);
  requireThat(Number.isFinite(start) && new Date(start).toISOString().replace('.000Z', 'Z') === iso &&
    Number.isFinite(end) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(env.MATPORT_GATE_EXPIRES_AT ?? '') &&
    new Date(end).toISOString().replace('.000Z', 'Z') === env.MATPORT_GATE_EXPIRES_AT &&
    now >= start && end - now >= 12 * 60 * 1000 && end - start <= 30 * 60 * 1000, 'invalid_scope');
  return `${y}${m}${d}-${h}${min}`;
}
// The resource deadline bounds staging and cleanup. The existing activation
// window remains capped at 30 minutes by validateGateWindow.
export function validatePilotResourceWindow(env, now = Date.now()) {
  const stamp = validateGateWindow(env, now);
  // validateGateWindow returns YYYYMMDD-HHMM in UTC; index 8 is the separator.
  const start = Date.parse(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:00Z`);
  const text = env.MATPORT_PILOT_RESOURCE_EXPIRES_AT ?? '';
  const deadline = Date.parse(text);
  const activationEnd = Date.parse(env.MATPORT_GATE_EXPIRES_AT);
  requireThat(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(text) &&
    Number.isFinite(deadline) && new Date(deadline).toISOString().replace('.000Z', 'Z') === text &&
    deadline - start === 60 * 60_000 && deadline - activationEnd >= 15 * 60_000 &&
    deadline - now >= 15 * 60_000, 'invalid_scope');
  return stamp;
}

export function inspectBrowserPayload(response) {
  const value = response.body + '\n' + JSON.stringify(response.headers ?? {});
  requireThat(value.length <= 65536 && !/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/.test(value) &&
    !/\bBearer\s+[A-Za-z0-9._~-]+/i.test(value) &&
    !/"(?:password|client_secret|access_token|refresh_token|authorization|cookie)"\s*:/i.test(value) &&
    !value.includes('account-b-secret'), 'browser_token_or_data_exposed');
}

export function recoveredPassword(password) {
  return createHash('sha256').update('matport-hosted-gate-recovery:').update(password).digest('base64url') + 'aA1!';
}

async function login(session, email, password, expectedId, onSignInAttempt = () => {}) {
  status(await session.call('/api/auth/__handoff', { method: 'POST', body: { identifier: email } }));
  onSignInAttempt();
  status(await session.call('/api/auth/sign-in/email', { method: 'POST', body: { email, password } }));
  const current = await session.call('/api/auth/get-session');
  status(current);
  const data = parse(current);
  requireThat(data?.user?.id === expectedId && typeof data?.session?.id === 'string', 'identity_mismatch');
  const cookies = await session.cookies();
  requireThat(cookies.some((c) => /^(?:__Secure-)?(?:matport|better-auth)\.session_token$/.test(c.name) &&
    c.secure && c.httpOnly && !c.domain.startsWith('.')), 'session_cookie_invalid');
  return data;
}

async function tokenFor(session, id, issuer) {
  const response = await session.call('/api/auth/token');
  status(response);
  const token = parse(response)?.token;
  const c = decodeJwtPayload(token);
  requireThat(c.sub === id && c.appUserId === id && c.aud === 'matmetrics-api' &&
    c.iss === issuer && Number.isSafeInteger(c.exp) && c.exp > Date.now() / 1000, 'token_identity_mismatch');
  return token;
}

function validateHistory(sessions) {
  requireThat(Array.isArray(sessions) && sessions.length === 1, 'history_mismatch');
  const session = sessions[0];
  requireThat(session?.id === 'synthetic-keiko-session-existing' && session?.keikoRevision === 2, 'history_mismatch');
}

async function readContinuity(session, token, expectedLabel) {
  const prefs = await session.call('/api/preferences', { bearer: token });
  status(prefs); inspectBrowserPayload(prefs);
  const data = parse(prefs);
  requireThat(data?.preferences?.rehearsalLabel === expectedLabel && Number.isInteger(data.revision),
    'preferences_mismatch');
  const history = await session.call('/api/sessions/list', { bearer: token });
  status(history); inspectBrowserPayload(history);
  validateHistory(parse(history)?.sessions);
  return data;
}

async function closeSession(session) {
  try { status(await session.call('/api/auth/sign-out', { method: 'POST', body: {} })); }
  finally { await session.close(); }
}

async function finishSession(session, active, primary) {
  try {
    if (active) await closeSession(session);
    else await session.close();
  } catch (error) {
    if (!primary) throw error;
    if (primary instanceof Error) primary.cleanupFailed = true;
  }
}

async function withLogin(options, email, password, id, action) {
  const session = await options.newSession();
  let loggedIn = false;
  let primary;
  try {
    const identity = await login(session, email, password, id, () => { loggedIn = true; });
    return await action(session, identity);
  } catch (error) {
    primary = error;
    throw error;
  } finally {
    await finishSession(session, loggedIn, primary);
  }
}

async function checkLegacyWrite(options) {
  await withLogin(options, 'synthetic-canary@example.test', options.canaryPassword, 'synthetic-isolation-canary', async (session) => {
    await tokenFor(session, 'synthetic-isolation-canary', options.legacyIssuer);
    const denied = await session.call('/api/auth/update-user', { method: 'POST', body: { name: 'Synthetic Rejected Write' } });
    requireThat(denied.status === 403, 'legacy_write_not_rejected');
  });
  return { phase: 'legacy-write', legacyWriteDenied: true };
}

async function checkLegacyHistory(options) {
  await withLogin(options, 'synthetic-canary@example.test', options.canaryPassword, 'synthetic-isolation-canary', async (session) => {
    const token = await tokenFor(session, 'synthetic-isolation-canary', options.legacyIssuer);
    const history = await session.call('/api/sessions/list', { bearer: token });
    status(history); inspectBrowserPayload(history);
    requireThat(parse(history)?.sessions?.[0]?.id === 'synthetic-legacy-session-existing', 'legacy_history_mismatch');
  });
}

async function checkRollback(options) {
  await withLogin(options, 'synthetic-pilot@example.test', recoveredPassword(options.pilotPassword), options.canonical,
    async (session, identity) => {
      requireThat(identity.user.name === 'Synthetic Hosted Gate Updated', 'profile_mismatch');
      const token = await tokenFor(session, options.canonical, options.identityIssuer);
      await readContinuity(session, token, 'account-a-hosted-updated');
    });
  return { phase: 'rollback', continuity: true, browserPayloadAudit: true };
}

async function resetPilot(session, options) {
  const started = Date.now();
  status(await session.call('/api/auth/request-password-reset', { method: 'POST',
    body: { email: 'synthetic-pilot@example.test', redirectTo: options.origin + '/reset-password' } }));
  const url = new URL(await options.readMailbox(started));
  requireThat(url.origin === options.origin && url.pathname === '/reset-password' &&
    /^[A-Za-z0-9_-]{16,256}$/.test(url.searchParams.get('token') ?? ''), 'invalid_recovery_link');
  const reset = { token: url.searchParams.get('token'), newPassword: recoveredPassword(options.pilotPassword) };
  status(await session.call('/api/auth/reset-password', { method: 'POST', body: reset }));
  const revoked = await session.call('/api/auth/get-session');
  requireThat(revoked.status === 200 && !parse(revoked)?.session?.id, 'session_not_revoked');
  const replay = await session.call('/api/auth/reset-password', { method: 'POST', body: reset });
  requireThat(replay.status >= 400 && replay.status < 500, 'recovery_replay_not_denied');
}

async function checkPilot(options) {
  await checkLegacyHistory(options);
  const session = await options.newSession();
  let active = false;
  let prior;
  let primary;
  try {
    prior = await login(session, 'synthetic-pilot@example.test', options.pilotPassword, options.canonical, () => { active = true; });
    const token = await tokenFor(session, options.canonical, options.identityIssuer);
    const prefs = await readContinuity(session, token, 'account-a-original');
    const changed = await session.call('/api/preferences', { method: 'PUT', bearer: token,
      body: { revision: prefs.revision, preferences: { ...prefs.preferences, rehearsalLabel: 'account-a-hosted-updated' } } });
    status(changed); inspectBrowserPayload(changed);
    status(await session.call('/api/auth/update-user', { method: 'POST', body: { name: 'Synthetic Hosted Gate Updated' } }));
    const updated = await session.call('/api/auth/get-session');
    status(updated);
    requireThat(parse(updated)?.user?.id === options.canonical && parse(updated)?.user?.name === 'Synthetic Hosted Gate Updated',
      'profile_mismatch');
    await resetPilot(session, options);
    active = false;
  } catch (error) {
    primary = error;
    throw error;
  } finally { await finishSession(session, active, primary); }
  await withLogin(options, 'synthetic-pilot@example.test', recoveredPassword(options.pilotPassword), options.canonical,
    async (fresh, identity) => {
      requireThat(identity.session.id !== prior.session.id && identity.user.name === 'Synthetic Hosted Gate Updated',
        'recovery_identity_mismatch');
      const token = await tokenFor(fresh, options.canonical, options.identityIssuer);
      await readContinuity(fresh, token, 'account-a-hosted-updated');
    });
  return { phase: 'pilot', legacyHistory: true, recoverySingleUse: true, priorSessionRevoked: true,
    profile: true, preferences: true, keikoContinuity: true, browserPayloadAudit: true };
}

function validateOptions(options) {
  requireThat(['pilot', 'rollback', 'legacy-write'].includes(options.phase), 'invalid_scope');
  requireThat(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(options.canonical ?? ''),
    'invalid_scope');
  requireThat([options.pilotPassword, options.canaryPassword].every((p) => typeof p === 'string' && p.length >= 12 && p.length <= 1024),
    'invalid_scope');
}

function validateGateCredentials(env) {
  validateOptions({ phase: env.MATPORT_GATE_PHASE, canonical: env.MATPORT_REHEARSAL_CANONICAL_ID,
    pilotPassword: env.MATPORT_REHEARSAL_PASSWORD, canaryPassword: env.MATPORT_REHEARSAL_CANARY_PASSWORD });
  requireThat(/^[A-Za-z0-9_-]{43,128}$/.test(env.MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN ?? '') &&
    /^[A-Za-z0-9_-]{32,128}$/.test(env.MATPORT_REHEARSAL_INBOX_TOKEN ?? '') &&
    [env.MATPORT_REHEARSAL_ACCESS_CLIENT_ID, env.MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET]
      .every(value => typeof value === 'string' && /^[A-Za-z0-9_.-]{16,256}$/.test(value)), 'invalid_scope');
}

export async function runGateChecks(options) {
  validateOptions(options);
  const checks = { pilot: checkPilot, rollback: checkRollback, 'legacy-write': checkLegacyWrite };
  return checks[options.phase](options);
}

export function browserRouteAllowed(url, method, origin) {
  try {
    const u = new URL(url);
    return u.origin === origin && !u.username && !u.password && !u.search && !u.hash &&
      (ROUTES.get(u.pathname)?.split('|').includes(method) ?? false);
  } catch { return false; }
}

async function browserSession(browser, origin, oidc) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await context.route('**/*', async (route) => {
    const request = route.request();
    const target = request.url();
    if (target === origin + '/__local_gate_browser') {
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Synthetic gate</title>' });
    }
    if (!browserRouteAllowed(target, request.method(), origin)) return route.abort();
    const headers = await request.allHeaders();
    return route.continue({ headers: { ...headers, 'x-vercel-trusted-oidc-idp-token': oidc } });
  });
  await page.goto(origin + '/__local_gate_browser');
  return {
    async call(path, { method = 'GET', body, bearer } = {}) {
      requireThat(ROUTES.get(path)?.split('|').includes(method), 'invalid_scope');
      try {
        const response = await page.evaluate(async ({ path, method, body, bearer }) => {
          const headers = { accept: 'application/json' };
          if (body !== undefined) headers['content-type'] = 'application/json';
          if (bearer) headers.authorization = 'Bearer ' + bearer;
          const response = await fetch(path, { method, headers, credentials: 'same-origin', signal: AbortSignal.timeout(20000),
            redirect: 'error', cache: 'no-store', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
          const reader = response.body?.getReader();
          const chunks = [];
          let size = 0;
          if (reader) {
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > 65536) { await reader.cancel(); throw new Error('response_too_large'); }
                chunks.push(value);
              }
            } finally { reader.releaseLock(); }
          }
          const bytes = new Uint8Array(size);
          let offset = 0;
          for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
          const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          return { status: response.status, body: text, headers: Object.fromEntries(response.headers.entries()) };
        }, { path, method, body, bearer });
        return { ...response, route: path };
      } catch { fail('browser_request_failed', { route: path }); }
    },
    cookies: () => context.cookies(origin),
    close: () => context.close(),
  };
}

async function mailboxReader({ origin, originForIdentity, inbox, accessId, accessSecret, started }) {
  requireThat(/^[A-Za-z0-9_-]{32,128}$/.test(inbox ?? '') && accessId && accessSecret, 'mailbox_scope_invalid');
  const endpoint = originForIdentity + '/__pilot/mailbox';
  for (let attempt = 0; attempt < 8; attempt++) {
    let response;
    try {
      response = await fetch(endpoint, { redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { authorization: 'Bearer ' + inbox, 'cf-access-client-id': accessId,
          'cf-access-client-secret': accessSecret, accept: 'application/json' } });
    } catch { fail('mailbox_unavailable'); }
    requireThat(response.status === 200, 'mailbox_unavailable');
    const rows = await readJson(response, 65536).catch(() => null);
    requireThat(Array.isArray(rows), 'mailbox_invalid');
    const matches = rows.filter((row) => row.kind === 'password-reset' &&
      row.recipient === 'synthetic-pilot@example.test' && row.created_at >= started &&
      row.expires_at > Date.now());
    requireThat(matches.length <= 1, 'mailbox_ambiguous');
    if (matches.length === 1) {
      const link = new URL(matches[0].url);
      requireThat(link.origin === origin && link.pathname === '/reset-password', 'invalid_recovery_link');
      return link.toString();
    }
    if (attempt < 7) await new Promise((resolve) => setTimeout(resolve, 15000));
  }
  fail('mailbox_timeout');
}


export function formatGateFailure(error) {
  const known = error instanceof GateFailure;
  const code = known && /^[a-z_]{1,64}$/.test(error.code) ? error.code : 'gate_failed';
  const result = { status: 'blocked', reason: code };
  if (known && reportableRoute(error.route)) result.route = error.route;
  if (known && Number.isInteger(error.httpStatus) && error.httpStatus >= 100 && error.httpStatus <= 599) {
    result.httpStatus = error.httpStatus;
    if (error.correlation) result.correlation = safeCorrelation({ headers: new Headers({
      ...(error.correlation.vercelRequestId ? { 'x-vercel-id': error.correlation.vercelRequestId } : {}),
      ...(error.correlation.cloudflareRayId ? { 'cf-ray': error.correlation.cloudflareRayId } : {}),
    }) });
  }
  if (error?.cleanupFailed === true) result.cleanupFailed = true;
  return result;
}

async function gatePreflight() {
  const e = process.env;
  const stamp = e.MATPORT_GATE_PHASE === 'pilot' ? validatePilotResourceWindow(e) : validateGateWindow(e);
  validateGateCredentials(e);
  const scope = { projectId: e.VERCEL_PROJECT_ID, projectName: e.VERCEL_PROJECT_NAME,
    teamId: e.VERCEL_TEAM_ID, bootstrapDeploymentId: e.VERCEL_BOOTSTRAP_DEPLOYMENT_ID,
    markerDeploymentId: e.VERCEL_MARKER_DEPLOYMENT_ID, markerUrl: e.VERCEL_MARKER_URL,
    appDeploymentId: e.VERCEL_APP_DEPLOYMENT_ID, appUrl: e.VERCEL_APP_URL };
  const { appOrigin: origin } = validateScope(scope, 'history');
  const identityIssuer = 'https://matport-gate-identity-' + stamp + '.scheimann.workers.dev';
  const legacyIssuer = 'https://matport-gate-legacy-' + stamp + '.scheimann.workers.dev';
  await verifyVercelReadback({ fetchImpl: fetch, vercelProjectToken: e.VERCEL_PROJECT_TOKEN, scope, phase: 'history' });
  const oidc = await createGitHubOidcTokenSupplier()(OIDC_AUDIENCE);
  verifyOidcToken(oidc, Math.floor(Date.now() / 1000), e.GITHUB_SHA);
  await checkAnonymous(origin);
  await checkReady(origin, oidc, e.MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN);
  return { e, origin, identityIssuer, legacyIssuer, oidc };
}

async function checkAnonymous(origin) {
  const anonymous = await fetch(origin + '/api/sessions/list', { redirect: 'manual', signal: AbortSignal.timeout(15000) });
  let denied = [401, 403].includes(anonymous.status);
  if (anonymous.status === 302) {
    try { const u = new URL(anonymous.headers.get('location')); denied = u.origin === 'https://vercel.com' &&
      u.pathname === '/sso-api' && !u.username && !u.password && !u.hash; } catch {}
  }
  requireThat(denied, 'anonymous_not_denied');
}

export async function checkReady(origin, oidc, token, send = fetch) {
  let ready;
  try {
    ready = await send(origin + READINESS_ROUTE, {
      redirect: 'error', signal: AbortSignal.timeout(20000), headers: {
        'x-vercel-trusted-oidc-idp-token': oidc,
        authorization: 'Bearer ' + token, accept: 'application/json',
      },
    });
  } catch {
    fail('history_transport_failed');
  }
  const evidence = { route: READINESS_ROUTE, status: ready.status, headers: ready.headers };
  if (ready.status !== 200) {
    const code = ready.status === 404 ? 'history_not_ready'
      : ready.status === 503 ? 'history_unavailable' : 'history_http_failed';
    fail(code, evidence);
  }
  let readiness;
  try { readiness = await readJson(ready, 65536); }
  catch { fail('history_response_invalid', evidence); }
  if (!readiness || readiness.ready !== true || Object.keys(readiness).length !== 1) {
    fail('history_response_invalid', evidence);
  }
}

async function main() {
  const { e, origin, identityIssuer, legacyIssuer, oidc } = await gatePreflight();
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const result = await runGateChecks({ phase: e.MATPORT_GATE_PHASE, origin,
      canonical: e.MATPORT_REHEARSAL_CANONICAL_ID, pilotPassword: e.MATPORT_REHEARSAL_PASSWORD,
      canaryPassword: e.MATPORT_REHEARSAL_CANARY_PASSWORD, identityIssuer, legacyIssuer,
      newSession: () => browserSession(browser, origin, oidc),
      readMailbox: (started) => mailboxReader({ origin, originForIdentity: identityIssuer, started,
        inbox: e.MATPORT_REHEARSAL_INBOX_TOKEN, accessId: e.MATPORT_REHEARSAL_ACCESS_CLIENT_ID,
        accessSecret: e.MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET }),
    });
    console.log(JSON.stringify({ status: 'verified', ...result }));
  } finally { await browser.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    console.error(JSON.stringify(formatGateFailure(error)));
    process.exitCode = 1;
  });
}
