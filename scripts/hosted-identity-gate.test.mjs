import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { inspectBrowserPayload, runGateChecks } from './hosted-identity-gate.mjs';

const ref = 'refs/heads/rehearsal/hosted-gate-20261230-2300';
const sha = 'a'.repeat(40);
const canonical = '11111111-1111-4111-8111-111111111111';
const jwt = (claims) => 'eyJhbGciOiJSUzI1NiJ9.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.c2ln';
const claims = { iss: 'https://token.actions.githubusercontent.com', aud: 'https://github.com/CyanAutomation',
  repository: 'CyanAutomation/matport', repository_id: '1468708278', repository_owner: 'CyanAutomation',
  repository_owner_id: '68898852', workflow: 'MatPort Vercel Preview rehearsal',
  workflow_ref: 'CyanAutomation/matport/.github/workflows/vercel-preview-rehearsal.yml@' + ref,
  ref, event_name: 'workflow_dispatch', environment: 'matport-vercel-preview-rehearsal',
  sub: 'repo:CyanAutomation@68898852/matport@1468708278:environment:matport-vercel-preview-rehearsal',
  sha, workflow_sha: sha, iat: 1000, nbf: 1000, exp: 1300 };

test('both protected jobs verify the exact dispatch checkout before running tooling', async () => {
  const workflow = await readFile(new URL('../.github/workflows/vercel-preview-rehearsal.yml', import.meta.url), 'utf8');
  const preview = workflow.split('  hosted-preview-rehearsal:\n')[1].split('  isolated-hosted-identity-gate:\n')[0];
  const gate = workflow.split('  isolated-hosted-identity-gate:\n')[1];
  const guard = preview.match(/      - name: Verify exact dispatch checkout\n[\s\S]*?(?=      - uses:)/)?.[0];
  assert.ok(guard, 'preview checkout guard is required');
  assert.match(guard, /EXPECTED_DISPATCH_SHA: \$\{\{ github\.sha \}\}/);
  assert.match(guard, /git rev-parse --verify HEAD/);
  assert.match(guard, /GITHUB_EVENT_NAME/);
  assert.match(guard, /GITHUB_REF/);
  assert.match(guard, /GITHUB_SHA/);
  assert.ok(gate.includes(guard), 'gate must use the same checkout guard');
  const checkout = gate.slice(0, gate.indexOf(guard));
  assert.match(checkout, /actions\/checkout@[a-f0-9]{40}/);
  assert.match(checkout, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(checkout, /persist-credentials: false/);
  assert.ok(gate.indexOf(guard) < gate.indexOf('actions/setup-node@'));
});

test('gate scope requires a main dispatch and a short isolated window', async () => {
  const { validateGateWindow } = await import('./hosted-identity-gate.mjs');
  const now = Date.parse('2026-12-30T23:55:00Z');
  const env = { GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_SHA: 'a'.repeat(40), VERCEL_PROJECT_NAME: 'matport-gate-20261230-2350',
    MATPORT_GATE_EXPIRES_AT: '2026-12-31T00:15:00Z' };
  assert.equal(validateGateWindow(env, now), '20261230-2350');
  for (const patch of [{ GITHUB_REF: ref }, { GITHUB_SHA: 'bad' },
    { MATPORT_GATE_EXPIRES_AT: '2026-12-31T01:00:00Z' },
    { VERCEL_PROJECT_NAME: 'matport-gate-20261229-1200' }])
    assert.throws(() => validateGateWindow({ ...env, ...patch }, now));
});

test('browser data rejects embedded tokens and private canary data', () => {
  assert.doesNotThrow(() => inspectBrowserPayload({ status: 200, body: '{"sessions":[]}', headers: {} }));
  for (const body of [jwt(claims), 'account-b-secret'])
    assert.throws(() => inspectBrowserPayload({ status: 200, body, headers: {} }));
  assert.throws(() => inspectBrowserPayload({ status: 200, body: '{}', headers: { x: jwt(claims) } }));
});

test('a failed gate stops before recovery and does not expose credentials', async () => {
  const calls = [];
  const session = { async call(path) { calls.push(path); return { status: 404, body: 'private', headers: {} }; },
    async close() {}, async cookies() { return []; } };
  await assert.rejects(runGateChecks({ phase: 'pilot', newSession: async () => session,
    readMailbox: async () => { throw Error('unexpected mailbox'); }, origin: 'https://example.test',
    canonical, pilotPassword: 'private-password', canaryPassword: 'private-canary-password',
    identityIssuer: 'https://identity.example.test', legacyIssuer: 'https://legacy.example.test' }),
    (error) => !error.message.includes('private'));
  assert.deepEqual(calls, ['/api/auth/__handoff']);
});

test('browser requests cannot leave the exact origin or use unapproved methods and queries', async () => {
  const { browserRouteAllowed } = await import('./hosted-identity-gate.mjs');
  const origin = 'https://example.test';
  assert.equal(browserRouteAllowed(origin + '/api/preferences', 'PUT', origin), true);
  for (const [url, method] of [[origin + '/api/preferences?x=1', 'GET'],
    ['https://other.test/api/preferences', 'GET'], [origin + '/api/auth/token', 'POST'],
    [origin + '/api/sessions/create', 'POST']])
    assert.equal(browserRouteAllowed(url, method, origin), false);
});

test('pilot checks recovery, continuity and sign-out with synthetic browser sessions', async () => {
  const calls = [];
  let count = 0, updated = false, reset = false;
  const make = async () => {
    const index = count++;
    let email = '', signed = false, sessionId = 'session-' + index;
    const respond = (status, body) => ({ status, body: JSON.stringify(body), headers: {} });
    return {
      async call(path, options = {}) {
        calls.push(path);
        if (path === '/api/auth/__handoff') { email = options.body.identifier; return respond(200, {}); }
        if (path === '/api/auth/sign-in/email') { signed = true; return respond(200, {}); }
        if (path === '/api/auth/get-session') return respond(200, signed ? {
          session: { id: sessionId }, user: { id: email.includes('canary') ? 'synthetic-isolation-canary' : canonical,
            name: updated ? 'Synthetic Hosted Gate Updated' : 'Synthetic Pilot' } } : null);
        if (path === '/api/auth/token') {
          const legacy = email.includes('canary'), id = legacy ? 'synthetic-isolation-canary' : canonical;
          return respond(200, { token: jwt({ sub: id, appUserId: id, aud: 'matmetrics-api',
            iss: legacy ? 'https://legacy.example.test' : 'https://identity.example.test', exp: Math.floor(Date.now()/1000) + 1000 }) });
        }
        if (path === '/api/preferences') {
          if (options.method === 'PUT') { updated = true; return respond(200, { preferences: {}, revision: 2 }); }
          return respond(200, { preferences: { rehearsalLabel: updated ? 'account-a-hosted-updated' : 'account-a-original' }, revision: 1 });
        }
        if (path === '/api/sessions/list') return respond(200, { sessions: email.includes('canary')
          ? [{ id: 'synthetic-legacy-session-existing' }] : [{ id: 'synthetic-keiko-session-existing', keikoRevision: 2 }] });
        if (path === '/api/auth/update-user') return respond(200, {});
        if (path === '/api/auth/request-password-reset') return respond(200, {});
        if (path === '/api/auth/reset-password') {
          if (reset) return respond(400, {});
          reset = true; signed = false; return respond(200, {});
        }
        if (path === '/api/auth/sign-out') { signed = false; return respond(200, {}); }
        throw Error('unexpected');
      },
      async cookies() { return [{ name: 'matport.session_token', secure: true, httpOnly: true, domain: 'example.test' }]; },
      async close() {},
    };
  };
  const result = await runGateChecks({ phase: 'pilot', newSession: make,
    readMailbox: async () => 'https://example.test/reset-password?token=' + 'x'.repeat(40),
    origin: 'https://example.test', canonical, pilotPassword: 'private-password',
    canaryPassword: 'private-canary-password', identityIssuer: 'https://identity.example.test',
    legacyIssuer: 'https://legacy.example.test' });
  assert.equal(result.priorSessionRevoked, true);
  assert.equal(result.keikoContinuity, true);
  assert.equal(calls.filter((p) => p === '/api/auth/reset-password').length, 2);
});
test('gate errors retain only safe HTTP evidence', async () => {
  const { formatGateFailure } = await import('./hosted-identity-gate.mjs');
  let failure;
  const session = { async call() { return { status: 503, body: 'private-secret', headers: {
    'x-vercel-id': 'pdx1::iad1::jfnnk-1798672033674-38fa13ff3a08',
    'cf-ray': 'private-secret', 'set-cookie': 'private-secret',
  } }; }, async close() {} };
  try {
    await runGateChecks({ phase: 'pilot', newSession: async () => session,
      canonical, pilotPassword: 'private-password', canaryPassword: 'private-canary-password' });
  } catch (error) { failure = error; }
  const result = formatGateFailure(failure);
  assert.equal(result.httpStatus, 503);
  assert.equal(result.correlation.vercelRequestId, 'pdx1::iad1::jfnnk-1798672033674-38fa13ff3a08');
  assert.doesNotMatch(JSON.stringify(result), /private-secret|set-cookie/);
  assert.deepEqual(formatGateFailure(new Error('private-secret')), { status: 'blocked', reason: 'gate_failed' });
});
test('browser payload checks reject credential fields', () => {
  for (const body of ['{"password":"secret"}', '{"client_secret":"secret"}', 'Bearer private-token'])
    assert.throws(() => inspectBrowserPayload({ body, headers: {} }));
});
test('workflow exposes the gate only through a main protected dispatch', async () => {
  const { readFile } = await import('node:fs/promises');
  const workflow = await readFile(new URL('../.github/workflows/vercel-preview-rehearsal.yml', import.meta.url), 'utf8');
  assert.match(workflow, /isolated-hosted-identity-gate:\n    if: github.event_name == 'workflow_dispatch' && github.ref == 'refs\/heads\/main' && startsWith\(inputs.phase, 'gate-'\)/);
  assert.match(workflow, /VERCEL_PROJECT_TOKEN: \$\{\{ secrets.VERCEL_REHEARSAL_PROJECT_TOKEN \}\}/);
  assert.doesNotMatch(workflow, /secrets\.VERCEL_PROJECT_TOKEN\b/);
});
test('preserves the primary failure when sign-out also fails', async () => {
  const { formatGateFailure } = await import('./hosted-identity-gate.mjs');
  const calls = [];
  const session = { async call(path) { calls.push(path); return {
    status: path === '/api/auth/__handoff' ? 200 : path === '/api/auth/sign-in/email' ? 503 : 500,
    body: 'private-secret', headers: {},
  }; }, async close() {} };
  let failure;
  try {
    await runGateChecks({ phase: 'legacy-write', newSession: async () => session,
      canonical, pilotPassword: 'private-password', canaryPassword: 'private-canary-password' });
  } catch (error) { failure = error; }
  const result = formatGateFailure(failure);
  assert.equal(result.httpStatus, 503);
  assert.equal(result.cleanupFailed, true);
  assert.equal(calls.at(-1), '/api/auth/sign-out');
  assert.doesNotMatch(JSON.stringify(result), /private-secret/);
});
test('reports only an allowlisted route for a failed gate request', async () => {
  const { formatGateFailure } = await import('./hosted-identity-gate.mjs');
  const session = { async call() { return { status: 503, route: '/api/sessions/list',
    body: 'private-secret', headers: {} }; }, async close() {} };
  let failure;
  try {
    await runGateChecks({ phase: 'pilot', newSession: async () => session, canonical,
      pilotPassword: 'private-password', canaryPassword: 'private-canary-password' });
  } catch (error) { failure = error; }
  assert.equal(formatGateFailure(failure).route, '/api/sessions/list');
  assert.doesNotMatch(JSON.stringify(formatGateFailure(failure)), /private-secret/);
});

test('pilot resource guard bounds the total lifetime and reserves cleanup time', async () => {
  const { validatePilotResourceWindow } = await import('./hosted-identity-gate.mjs');
  const now = Date.parse('2026-12-30T23:55:00Z');
  const env = { GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_SHA: 'a'.repeat(40), VERCEL_PROJECT_NAME: 'matport-gate-20261230-2350',
    MATPORT_GATE_EXPIRES_AT: '2026-12-31T00:15:00Z',
    MATPORT_PILOT_RESOURCE_EXPIRES_AT: '2026-12-31T00:50:00Z' };
  assert.equal(validatePilotResourceWindow(env, now), '20261230-2350');
  // A 30-minute activation leaves 30 minutes before the fixed 60-minute deadline.
  assert.equal(validatePilotResourceWindow({ ...env, MATPORT_GATE_EXPIRES_AT: '2026-12-31T00:20:00Z' }, now),
    '20261230-2350');
  for (const patch of [
    { MATPORT_PILOT_RESOURCE_EXPIRES_AT: undefined },
    { MATPORT_PILOT_RESOURCE_EXPIRES_AT: '2026-12-31T00:51:00Z' },
    { MATPORT_PILOT_RESOURCE_EXPIRES_AT: '2026-12-31T00:25:00Z' },
    { MATPORT_GATE_EXPIRES_AT: '2026-12-31T00:20:01Z' },
    { MATPORT_GATE_EXPIRES_AT: '2026-12-31T00:40:00Z' },
    { GITHUB_REF: 'refs/heads/other' },
  ]) assert.throws(() => validatePilotResourceWindow({ ...env, ...patch }, now));
  assert.throws(() => validatePilotResourceWindow(env, Date.parse('2026-12-31T00:05:01Z')));
});
