import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createGitHubOidcTokenSupplier, runPreviewRehearsal } from './vercel-preview-rehearsal.mjs';

const now = 1_800_000_000;
const scope = {
  projectId: 'prj_isolated123',
  projectName: 'matport-gate-20261229-0745',
  teamId: 'team_iiAXOy3dlpmr9L51Ul3BumS9',
  bootstrapDeploymentId: 'dpl_productionmarker123',
  markerDeploymentId: 'dpl_harmlessmarker123',
  markerUrl: 'https://matport-gate-20261229-0745-marker123-cyanautomations-projects.vercel.app',
  appDeploymentId: 'dpl_isolatedapp123',
  appUrl: 'https://matport-gate-20261229-0745-app123-cyanautomations-projects.vercel.app',
};
const expectedUserId = '12345678-1234-4234-8234-123456789abc';
const dispatchSha = 'a'.repeat(40);
const markerText = 'matport-preview-marker-v1\n';

function jwt(claims) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}.offline-signature`;
}

function identityClaims(overrides = {}) {
  return {
    iss: 'https://token.actions.githubusercontent.com',
    aud: 'https://github.com/CyanAutomation',
    repository: 'CyanAutomation/matport',
    repository_id: '1468708278',
    repository_owner: 'CyanAutomation',
    repository_owner_id: '68898852',
    workflow: 'MatPort Vercel Preview rehearsal',
    workflow_ref: 'CyanAutomation/matport/.github/workflows/vercel-preview-rehearsal.yml@refs/heads/main',
    ref: 'refs/heads/main',
    event_name: 'workflow_dispatch',
    environment: 'matport-vercel-preview-rehearsal',
    sub: 'repo:CyanAutomation@68898852/matport@1468708278:environment:matport-vercel-preview-rehearsal',
    sha: dispatchSha,
    workflow_sha: dispatchSha,
    iat: now - 20,
    nbf: now - 20,
    exp: now + 240,
    ...overrides,
  };
}

function response(body, status = 200, headers = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function fixtureDomainPage(url, domains, domainPages) {
  if (!domainPages) return { domains, pagination: { next: null } };
  const page = url.searchParams.get('until') === 'cursor2' ? 1 : 0;
  return domainPages[page];
}

function fixture({
  phase = 'marker',
  teamId = scope.teamId,
  token = jwt(identityClaims()),
  anonymousStatus = 302,
  anonymousLocation = 'https://vercel.com/sso-api?url=https%3A%2F%2Fprotected.example.test',
  protection = { deploymentType: 'all' },
  domains = [{ name: `${scope.projectName}.vercel.app`, projectId: scope.projectId, verified: true }],
  domainPages,
  marker = markerText,
  bootstrap = {},
  markerDeployment = {},
  appDeployment = {},
  readinessStatus = 200,
  readinessBody = { ready: true },
  readinessToken = 'r'.repeat(48),
  sessionCookie = '__Secure-matport.session_token=private-cookie',
  signOutBody = { success: true },
  signOutStatus = 200,
  historyStatus = 200,
  historyBody = { sessions: [{ id: 'synthetic-keiko-session-existing', keikoRevision: 2 }] },
} = {}) {
  const calls = [];
  let markerAuthenticatedCalls = 0;
  let historyCalls = 0;
  const appToken = jwt({ iss: 'https://matport-gate-identity.scheimann.workers.dev', aud: 'matmetrics-api', sub: expectedUserId,
    appUserId: expectedUserId, exp: now + 900 });
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    calls.push({ url: url.toString(), method: init.method ?? 'GET', headers, redirect: init.redirect });
    if (url.origin === 'https://api.vercel.com') {
      assert.equal(init.method ?? 'GET', 'GET', 'Vercel metadata calls must stay read-only');
      assert.equal(init.redirect, 'error');
      assert.equal(headers.get('authorization'), 'Bearer scoped-vercel-project-token');
      assert.equal(headers.has('x-vercel-trusted-oidc-idp-token'), false,
        'the short-lived GitHub OIDC token must not be sent to the Vercel API');
      if (url.pathname === `/v9/projects/${scope.projectId}`) {
        return response({ id: scope.projectId, name: scope.projectName, accountId: teamId,
          ssoProtection: protection, link: null, gitRepository: null });
      }
      if (url.pathname === `/v9/projects/${scope.projectId}/domains`) {
        return response(fixtureDomainPage(url, domains, domainPages));
      }
      if (url.pathname === `/v13/deployments/${scope.bootstrapDeploymentId}`) {
        return response({ id: scope.bootstrapDeploymentId, projectId: scope.projectId, target: 'production',
          readyState: 'READY', url: `${scope.projectName}-prod123456-cyanautomations-projects.vercel.app`,
          alias: [`${scope.projectName}.vercel.app`], ...bootstrap });
      }
      if (url.pathname === `/v13/deployments/${scope.markerDeploymentId}`) {
        return response({ id: scope.markerDeploymentId, projectId: scope.projectId, target: null,
          readyState: 'READY', alias: [], url: new URL(scope.markerUrl).hostname, ...markerDeployment });
      }
      if (url.pathname === `/v13/deployments/${scope.appDeploymentId}`) {
        return response({ id: scope.appDeploymentId, projectId: scope.projectId, target: null,
          readyState: 'READY', alias: [], url: new URL(scope.appUrl).hostname, ...appDeployment });
      }
      assert.fail(`Unexpected Vercel API path ${url.pathname}`);
    }

    const markerOrigin = new URL(scope.markerUrl).origin;
    const appOrigin = new URL(scope.appUrl).origin;
    assert.ok([markerOrigin, appOrigin].includes(url.origin), 'OIDC and app credentials must stay on an exact verified Preview origin');
    assert.notEqual(headers.get('authorization'), 'Bearer scoped-vercel-project-token',
      'the Vercel project token must never leave the API origin');
    if (url.origin === markerOrigin && url.pathname === '/matport-preview-marker.txt') {
      if (!headers.has('x-vercel-trusted-oidc-idp-token')) {
        assert.equal(init.redirect, 'manual', 'anonymous check must not follow redirects');
        return new Response('', { status: anonymousStatus, headers: { location: anonymousLocation } });
      }
      assert.equal(init.redirect, 'error', 'authenticated requests must reject redirects');
      markerAuthenticatedCalls++;
      assert.equal(headers.get('x-vercel-trusted-oidc-idp-token'), token);
      assert.equal(init.method, 'GET');
      return new Response(marker, { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    assert.equal(phase, 'history', 'only the history phase may call application auth routes');
    if (url.pathname === '/api/sessions/list' && !headers.has('x-vercel-trusted-oidc-idp-token')) {
      assert.equal(init.redirect, 'manual', 'anonymous app request must not follow redirects');
      return new Response('', { status: anonymousStatus, headers: { location: anonymousLocation } });
    }
    assert.equal(init.redirect, 'error', 'authenticated requests must reject redirects');
    if (url.pathname === '/api/internal/legacy-history-rehearsal/ready') {
      assert.equal(init.method, 'GET');
      assert.equal(headers.get('authorization'), 'Bearer ' + 'r'.repeat(48));
      return response(readinessBody, readinessStatus);
    }
    if (url.pathname === '/api/auth/__handoff') {
      assert.equal(init.method, 'POST');
      assert.equal(headers.get('origin'), appOrigin);
      assert.deepEqual(JSON.parse(init.body), { identifier: 'synthetic-pilot@example.test' });
      return new Response('{}', { status: 200, headers: { 'set-cookie': '__Secure-mm-auth-route=private-route; Path=/api/auth; Secure; HttpOnly' } });
    }
    if (url.pathname === '/api/auth/sign-in/email') {
      assert.equal(init.method, 'POST');
      assert.equal(headers.get('origin'), appOrigin);
      assert.equal(headers.get('sec-fetch-site'), 'same-origin');
      assert.equal(headers.get('cookie'), '__Secure-mm-auth-route=private-route');
      assert.deepEqual(JSON.parse(init.body), { email: 'synthetic-pilot@example.test', password: 'never-print-this' });
      return new Response('{}', { status: 200, headers: { 'set-cookie': sessionCookie + '; Path=/; Secure; HttpOnly' } });
    }
    if (url.pathname === '/api/auth/token') {
      assert.equal(init.method, 'GET');
      assert.equal(headers.get('cookie'), sessionCookie);
      return response({ token: appToken });
    }
    if (url.pathname === '/api/sessions/list') {
      historyCalls++;
      assert.equal(init.method, 'GET');
      assert.equal(headers.get('authorization'), `Bearer ${appToken}`);
      assert.equal(headers.get('cookie'), sessionCookie);
      return response(historyBody, historyStatus, {
        'x-vercel-id': 'pdx1::iad1::jfnnk-1798672033674-38fa13ff3a08', 'cf-ray': '0123456789abcdef-SJC',
      });
    }
    if (url.pathname === '/api/auth/sign-out') {
      assert.equal(init.method, 'POST');
      assert.equal(headers.get('cookie'), sessionCookie);
      assert.equal(headers.get('origin'), appOrigin);
      assert.equal(headers.get('sec-fetch-site'), 'same-origin');
      assert.equal(headers.get('content-type'), 'application/json');
      assert.deepEqual(JSON.parse(init.body), {});
      return response(signOutBody, signOutStatus);
    }
    assert.fail(`Unexpected Preview path ${url.pathname}`);
  };
  const supplierCalls = [];
  return {
    calls,
    get historyCalls() { return historyCalls; },
    get markerAuthenticatedCalls() { return markerAuthenticatedCalls; },
    args: {
      scope: { ...scope, teamId },
      phase,
      expectedDispatchSha: dispatchSha,
      expectedUserId: phase === 'history' ? expectedUserId : undefined,
      vercelProjectToken: 'scoped-vercel-project-token',
      pilotEmail: phase === 'history' ? 'synthetic-pilot@example.test' : undefined,
      pilotPassword: phase === 'history' ? 'never-print-this' : undefined,
      readinessToken: phase === 'history' ? readinessToken : undefined,
      now: () => now,
      fetchImpl,
      tokenSupplier: async (audience) => {
        supplierCalls.push(audience);
        return token;
      },
    },
    supplierCalls,
  };
}

test('marker phase verifies exact project and deployment readback, anonymous denial, then OIDC marker access', async () => {
  const f = fixture();
  const result = await runPreviewRehearsal(f.args);
  assert.deepEqual(result, { phase: 'marker', status: 'verified', anonymousStatus: 302, authenticatedStatus: 200 });
  assert.equal(f.supplierCalls.length, 1);
  assert.equal(f.supplierCalls[0], 'https://github.com/CyanAutomation');
  assert.equal(f.markerAuthenticatedCalls, 1);
  assert.equal(f.calls.filter((call) => new URL(call.url).hostname ===
    `${scope.projectName}-productionmarker123-cyanautomation.vercel.app`).length, 0,
  'the Production bootstrap deployment is metadata-only');
  assert.equal(f.calls.filter((call) => call.url.includes('/api/sessions/list')).length, 0);
  assert.ok(f.calls.every((call) => call.url.startsWith('https://api.vercel.com/') ||
    call.url.startsWith(scope.markerUrl) || call.url.startsWith(scope.appUrl)));
});

test('accepts the short project name and rejects Vercel’s observed truncated default domain', async () => {
  const accepted = fixture();
  assert.equal((await runPreviewRehearsal(accepted.args)).status, 'verified');
  assert.match(scope.projectName, /^matport-gate-\d{8}-\d{4}$/);
  for (const url of [scope.markerUrl, scope.appUrl]) {
    assert.ok(new URL(url).hostname.split('.')[0].length <= 63, 'the immutable deployment label fits the DNS limit');
  }
  assert.equal(accepted.calls.filter((call) => new URL(call.url).pathname.endsWith('/domains')).length, 1);
  for (const host of [
    'matport-gate-rehearsal-20261229-074.vercel.app',
    'matport-gate-20261229-0745-custom.vercel.app',
  ]) {
    const rejected = fixture({ domains: [{ name: host, projectId: scope.projectId, verified: true }] });
    await assert.rejects(runPreviewRehearsal(rejected.args), (error) => error.code === 'deployment_scope_mismatch');
    assert.equal(rejected.supplierCalls.length, 0, 'no OIDC token is requested for an unexpected project domain');
    assert.equal(rejected.markerAuthenticatedCalls, 0);
  }
  const legacyName = fixture();
  legacyName.args.scope = { ...scope, projectName: 'matport-gate-rehearsal-20261229-0745' };
  await assert.rejects(runPreviewRehearsal(legacyName.args), (error) => error.code === 'invalid_scope');
  assert.equal(legacyName.calls.length, 0, 'the previous long naming convention is rejected before any request');
});

test('history phase performs a synthetic sign-in and exactly one Keiko history request, then signs out', async () => {
  const f = fixture({ phase: 'history' });
  const result = await runPreviewRehearsal(f.args);
  assert.deepEqual(result, {
    phase: 'history', status: 'verified', anonymousStatus: 302,
    historyStatus: 200, historySessions: 1,
    correlation: { vercelRequestId: 'pdx1::iad1::jfnnk-1798672033674-38fa13ff3a08', cloudflareRayId: '0123456789abcdef-SJC' },
  });
  assert.equal(f.historyCalls, 1, 'an uncertain history outcome must never be retried');
  assert.equal(f.calls.filter((call) => new URL(call.url).pathname === '/api/auth/sign-out').length, 1);
  assert.equal(JSON.stringify(result).includes('never-print-this'), false);
  assert.equal(JSON.stringify(result).includes('private-cookie'), false);
});

test('a 503 remains unattributed, is reported without body, and is never retried', async () => {
  const f = fixture({ phase: 'history', historyStatus: 503, historyBody: { message: 'private upstream detail' } });
  await assert.rejects(runPreviewRehearsal(f.args), (error) => {
    assert.equal(error.code, 'history_unattributed');
    assert.deepEqual(error.evidence, {
      phase: 'history', status: 503,
      correlation: { vercelRequestId: 'pdx1::iad1::jfnnk-1798672033674-38fa13ff3a08', cloudflareRayId: '0123456789abcdef-SJC' },
    });
    assert.equal(String(error).includes('private upstream detail'), false);
    return true;
  });
  assert.equal(f.historyCalls, 1);
});

test('rejects an expired or wrong-identity GitHub OIDC token before authenticated traffic', async () => {
  for (const claims of [
    identityClaims({ exp: now }),
    identityClaims({ repository: 'attacker/matport' }),
    identityClaims({ repository_id: '1' }),
    identityClaims({ repository_owner_id: '1' }),
    identityClaims({ workflow_ref: 'CyanAutomation/matport/.github/workflows/other.yml@refs/heads/main' }),
    identityClaims({ sha: 'b'.repeat(40) }),
    identityClaims({ workflow_sha: 'b'.repeat(40) }),
    identityClaims({ sha: undefined }),
    identityClaims({ workflow_sha: undefined }),
    identityClaims({ event_name: 'pull_request' }),
    identityClaims({ ref: 'refs/heads/feature' }),
    identityClaims({ environment: 'other-environment' }),
    identityClaims({ aud: 'https://github.com/other' }),
    identityClaims({ sub: 'repo:CyanAutomation/matport:environment:matport-vercel-preview-rehearsal' }),
  ]) {
    const f = fixture({ token: jwt(claims) });
    await assert.rejects(runPreviewRehearsal(f.args), (error) => error.code === 'oidc_claims_rejected');
    assert.equal(f.markerAuthenticatedCalls, 0);
  }
});

test('rejects missing, malformed, and anonymous-allowed credentials without reaching marker', async () => {
  for (const token of ['', 'not-a-jwt']) {
    const f = fixture({ token });
    await assert.rejects(runPreviewRehearsal(f.args), (error) => error.code === 'oidc_token_missing' || error.code === 'oidc_claims_rejected');
    assert.equal(f.markerAuthenticatedCalls, 0);
  }
  const allowed = fixture({ anonymousStatus: 200 });
  await assert.rejects(runPreviewRehearsal(allowed.args), (error) => error.code === 'anonymous_not_denied');
  assert.equal(allowed.supplierCalls.length, 0);
  assert.equal(allowed.markerAuthenticatedCalls, 0);
  for (const anonymousLocation of [
    'https://public.example.test/landing',
    'https://vercel.com/login',
    'https://vercel.com.evil.example/sso-api',
  ]) {
    const redirect = fixture({ anonymousStatus: 302, anonymousLocation });
    await assert.rejects(runPreviewRehearsal(redirect.args), (error) => error.code === 'anonymous_not_denied');
    assert.equal(redirect.supplierCalls.length, 0);
  }
  const disabledProtection = fixture({ protection: { deploymentType: 'all', enabled: false } });
  await assert.rejects(runPreviewRehearsal(disabledProtection.args), (error) => error.code === 'deployment_scope_mismatch');
  assert.equal(disabledProtection.supplierCalls.length, 0);
  for (const protection of [
    { deploymentType: 'all' },
    { deploymentType: 'all', enabled: true },
    { deploymentType: 'all_except_custom_domains' },
    { deploymentType: 'all_except_custom_domains', enabled: true },
  ]) {
    const protectedProject = fixture({ protection });
    assert.equal((await runPreviewRehearsal(protectedProject.args)).status, 'verified');
  }
  for (const protection of [
    null,
    { deploymentType: 'all', enabled: false },
    { deploymentType: 'all_except_custom_domains', enabled: false },
    { deploymentType: 'none' },
  ]) {
    const unprotectedProject = fixture({ protection });
    await assert.rejects(runPreviewRehearsal(unprotectedProject.args), (error) => error.code === 'deployment_scope_mismatch');
    assert.equal(unprotectedProject.supplierCalls.length, 0);
  }
  const noProjectToken = fixture();
  noProjectToken.args.vercelProjectToken = '';
  await assert.rejects(runPreviewRehearsal(noProjectToken.args), (error) => error.code === 'vercel_project_token_missing');
  assert.equal(noProjectToken.supplierCalls.length, 0);
});

test('rejects the Production target, foreign project, aliases, and a deployment URL mismatch before OIDC', async () => {
  const cases = [
    { overrides: { markerDeployment: { target: 'production' } } },
    { overrides: { markerDeployment: { projectId: 'prj_other' } } },
    { overrides: { markerDeployment: { alias: ['matmetrics-teal.vercel.app'] } } },
    { overrides: { markerDeployment: { url: 'matmetrics-teal.vercel.app' } } },
    { phase: 'history', overrides: { appDeployment: { target: 'production' } } },
    { phase: 'history', overrides: { appDeployment: { alias: ['matmetrics-teal.vercel.app'] } } },
    { overrides: { bootstrap: { id: 'dpl_other' } } },
    { overrides: { bootstrap: { projectId: 'prj_other' } } },
    { overrides: { bootstrap: { alias: ['matmetrics-teal.vercel.app'] } } },
    { overrides: { bootstrap: { url: `${scope.projectName}-onlyhash.vercel.app` } } },
  ];
  for (const { phase = 'marker', overrides } of cases) {
    const f = fixture({ ...overrides, phase });
    await assert.rejects(runPreviewRehearsal(f.args), (error) => error.code === 'deployment_scope_mismatch');
    assert.equal(f.supplierCalls.length, 0);
    assert.equal(f.markerAuthenticatedCalls, 0);
  }
});

test('the runner token supplier requests only the exact GitHub audience from the runner OIDC endpoint', async () => {
  const token = jwt(identityClaims());
  let call;
  const supplier = createGitHubOidcTokenSupplier({
    env: {
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://pipelines.actions.githubusercontent.com/runner/oidc?api-version=2.0',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'short-lived-runner-request-capability',
    },
    fetchImpl: async (url, init) => {
      call = { url: new URL(String(url)), init };
      return response({ value: token });
    },
  });
  assert.equal(await supplier('https://github.com/CyanAutomation'), token);
  assert.equal(call.url.origin, 'https://pipelines.actions.githubusercontent.com');
  assert.equal(call.url.searchParams.get('audience'), 'https://github.com/CyanAutomation');
  assert.equal(call.init.method, 'GET');
  assert.equal(call.init.redirect, 'error');
  assert.equal(new Headers(call.init.headers).get('authorization'), 'Bearer short-lived-runner-request-capability');
  await assert.rejects(supplier('https://github.com/other'), (error) => error.code === 'oidc_audience_invalid');
  const wrongPort = createGitHubOidcTokenSupplier({
    env: {
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://pipelines.actions.githubusercontent.com:8443/runner/oidc',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'short-lived-runner-request-capability',
    },
    fetchImpl: async () => assert.fail('runner token capability must not be sent to a nonstandard port'),
  });
  await assert.rejects(wrongPort('https://github.com/CyanAutomation'), (error) => error.code === 'oidc_request_url_invalid');
});

test('history identity must match the synthetic pilot and only the single seeded session is accepted', async () => {
  const noSession = fixture({ phase: 'history', historyBody: { sessions: [] } });
  await assert.rejects(runPreviewRehearsal(noSession.args), (error) => error.code === 'history_shape_mismatch');
  assert.equal(noSession.historyCalls, 1);
  const mismatchedUser = fixture({ phase: 'history' });
  mismatchedUser.args.expectedUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await assert.rejects(runPreviewRehearsal(mismatchedUser.args), (error) => error.code === 'app_identity_mismatch');
  assert.equal(mismatchedUser.historyCalls, 0);
});

test('workflow permissions and dispatch restrictions keep the hosted job off pull requests', async () => {
  const workflow = await readFile(new URL('../.github/workflows/vercel-preview-rehearsal.yml', import.meta.url), 'utf8');
  const docs = await readFile(new URL('../docs/vercel-preview-rehearsal.md', import.meta.url), 'utf8');
  assert.match(workflow, /^on:\n  pull_request:\n    branches: \[main\]\n  workflow_dispatch:/m);
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.match(workflow, /id-token: write/);
  assert.match(workflow, /if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment: matport-vercel-preview-rehearsal/);
  assert.match(workflow, /needs: offline-contract/);
  assert.equal((workflow.match(/id-token: write/g) ?? []).length, 2, 'only protected jobs may request runner OIDC');
  assert.match(workflow, /marker_deployment_id:/);
  assert.match(workflow, /description: Exact isolated project name \(matport-gate-YYYYMMDD-HHMM\)/);
  assert.match(docs, /Name the isolated project exactly `matport-gate-YYYYMMDD-HHMM`/);
  assert.match(docs, /truncated label, custom alias, or other domain is rejected/);
  assert.match(docs, /63-character DNS label limit/);
  assert.match(workflow, /app_deployment_id:/);
  assert.match(workflow, /if: inputs\.phase == 'history' && \(inputs\.app_deployment_id == '' \|\| inputs\.app_url == ''\)/);
  assert.match(workflow, /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1/);
  assert.match(workflow, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(workflow, /EXPECTED_DISPATCH_SHA: \$\{\{ github\.sha \}\}/);
  assert.match(workflow, /git rev-parse --verify HEAD/);
  assert.match(workflow, /MATPORT_DISPATCH_SHA: \$\{\{ github\.sha \}\}/);
  assert.match(workflow, /scripts\/vercel-preview-rehearsal\.test\.mjs/);
  assert.doesNotMatch(workflow, /actions\/upload-artifact/);
  assert.doesNotMatch(workflow, /pull_request_target|workflow_run|schedule:/);
});

test('permits only the verified team production alias on the inert bootstrap', async () => {
  const defaultAlias = `${scope.projectName}.vercel.app`;
  const teamAlias = `${scope.projectName}-cyanautomations-projects.vercel.app`;
  const accepted = fixture({ bootstrap: { alias: [defaultAlias, teamAlias] } });
  assert.equal((await runPreviewRehearsal(accepted.args)).status, 'verified');
  for (const options of [
    { teamId: 'team_other123', bootstrap: { alias: [defaultAlias, teamAlias] } },
    { bootstrap: { alias: [defaultAlias, `${scope.projectName}-other-team.vercel.app`] } },
    { bootstrap: { alias: [defaultAlias, `${teamAlias}.example.test`] } },
    { bootstrap: { alias: [defaultAlias, 'matmetrics-teal.vercel.app'] } },
    { markerDeployment: { alias: [teamAlias] } },
    { phase: 'history', appDeployment: { alias: [teamAlias] } },
  ]) {
    const rejected = fixture(options);
    await assert.rejects(runPreviewRehearsal(rejected.args), (error) => error.code === 'deployment_scope_mismatch');
    assert.equal(rejected.supplierCalls.length, 0);
  }
});

test('requires the default alias on the bootstrap deployment', async () => {
  const teamAlias = `${scope.projectName}-cyanautomations-projects.vercel.app`;
  for (const alias of [[], [teamAlias]]) {
    const rejected = fixture({ bootstrap: { alias } });
    await assert.rejects(runPreviewRehearsal(rejected.args), (error) => error.code === 'deployment_scope_mismatch');
    assert.equal(rejected.supplierCalls.length, 0);
    assert.ok(rejected.calls.every((call) => call.url.startsWith('https://api.vercel.com/')));
  }
  const accepted = fixture({ bootstrap: { alias: [{ domain: `${scope.projectName}.vercel.app` }, teamAlias] } });
  assert.equal((await runPreviewRehearsal(accepted.args)).status, 'verified');
});

test('requires the verified default domain across the complete project inventory', async () => {
  const defaultDomain = { name: `${scope.projectName}.vercel.app`, projectId: scope.projectId, verified: true };
  for (const options of [
    { domains: [] },
    { domainPages: [{ domains: [], pagination: { next: 'cursor2' } }, { domains: [], pagination: { next: null } }] },
    { domainPages: [{ domains: [defaultDomain], pagination: { next: 'cursor2' } },
      { domains: [defaultDomain], pagination: { next: null } }] },
    { domainPages: [{ domains: [defaultDomain], pagination: { next: 'cursor2' } },
      { domains: [{ ...defaultDomain, name: 'matmetrics-teal.vercel.app' }], pagination: { next: null } }] },
    { domains: [{ ...defaultDomain, verified: false }] },
    { domains: [{ ...defaultDomain, projectId: 'prj_other' }] },
  ]) {
    const rejected = fixture(options);
    await assert.rejects(runPreviewRehearsal(rejected.args), (error) => error.code === 'deployment_scope_mismatch');
    assert.equal(rejected.supplierCalls.length, 0);
    assert.ok(rejected.calls.every((call) => call.url.startsWith('https://api.vercel.com/')));
  }
  const accepted = fixture({ domainPages: [
    { domains: [], pagination: { next: 'cursor2' } },
    { domains: [defaultDomain], pagination: { next: null } },
  ] });
  assert.equal((await runPreviewRehearsal(accepted.args)).status, 'verified');
  assert.equal(accepted.calls.filter((call) => new URL(call.url).pathname.endsWith('/domains')).length, 2);
});

test('hosted phases use only the separate rehearsal project credential', async () => {
  const workflow = await readFile(new URL('../.github/workflows/vercel-preview-rehearsal.yml', import.meta.url), 'utf8');
  assert.equal(workflow.split('VERCEL_PROJECT_TOKEN: ${{ secrets.VERCEL_REHEARSAL_PROJECT_TOKEN }}').length - 1, 3);
  assert.doesNotMatch(workflow, /secrets\.VERCEL_PROJECT_TOKEN\b/);
  const docs = await readFile(new URL('../docs/vercel-preview-rehearsal.md', import.meta.url), 'utf8');
  assert.match(docs, /VERCEL_REHEARSAL_PROJECT_TOKEN/);
});

test('history requires protected readiness before sign-in and never retries a failed readiness', async () => {
  const good = fixture({ phase: 'history' });
  await runPreviewRehearsal(good.args);
  const paths = good.calls.map((call) => new URL(call.url).pathname);
  assert.ok(paths.indexOf('/api/internal/legacy-history-rehearsal/ready') < paths.indexOf('/api/auth/__handoff'));
  assert.equal(paths.filter((p) => p === '/api/internal/legacy-history-rehearsal/ready').length, 1);
  for (const [options, code, evidence] of [
    [{ readinessToken: null }, 'history_readiness_token_missing', undefined],
    [{ readinessToken: 'invalid-secret' }, 'history_readiness_token_invalid', undefined],
    [{ readinessStatus: 404, readinessBody: 'private upstream detail' }, 'history_readiness_http_failed', { httpStatus: 404 }],
    [{ readinessStatus: 503, readinessBody: { ready: false } }, 'history_readiness_http_failed', { httpStatus: 503 }],
    [{ readinessBody: 'private upstream detail' }, 'history_readiness_response_invalid', undefined],
    [{ readinessBody: { ready: false } }, 'history_readiness_not_ready', undefined],
    [{ readinessBody: { ready: true, private: 'private upstream detail' } }, 'history_readiness_response_invalid', undefined],
    [{ readinessBody: 'x'.repeat(70_000) }, 'history_readiness_response_invalid', undefined],
  ]) {
    const bad = fixture({ phase: 'history', ...options });
    await assert.rejects(runPreviewRehearsal(bad.args), (error) => {
      assert.equal(error.code, code);
      assert.deepEqual(error.evidence, evidence);
      assert.doesNotMatch(JSON.stringify({ message: error.message, evidence: error.evidence }), /private upstream detail|invalid-secret|r{43}/);
      return true;
    });
    assert.equal(bad.historyCalls, 0);
    assert.equal(bad.calls.filter((c) => new URL(c.url).pathname.startsWith('/api/auth/')).length, 0);
    const readinessCalls = bad.calls.filter((c) => new URL(c.url).pathname === '/api/internal/legacy-history-rehearsal/ready');
    assert.equal(readinessCalls.length, 'readinessToken' in options ? 0 : 1);
  }
});

test('sign-out handles the legacy session cookie and requires a successful JSON result', async () => {
  const legacy = fixture({ phase: 'history', sessionCookie: 'better-auth.session_token=private-cookie' });
  await runPreviewRehearsal(legacy.args);
  assert.equal(legacy.calls.filter((c) => new URL(c.url).pathname === '/api/auth/sign-out').length, 1);
  const unsuccessful = fixture({ phase: 'history', signOutBody: { success: false } });
  await assert.rejects(runPreviewRehearsal(unsuccessful.args), (error) => error.code === 'session_cleanup_failed');
  assert.equal(unsuccessful.historyCalls, 1, 'cleanup failure must not retry history');
});

test('sign-out failure does not hide an uncertain history outcome', async () => {
  const f = fixture({ phase: 'history', historyStatus: 503, signOutStatus: 400 });
  await assert.rejects(runPreviewRehearsal(f.args), (error) => {
    assert.equal(error.code, 'history_unattributed');
    assert.equal(error.cleanupFailed, true);
    assert.equal(error.evidence.status, 503);
    return true;
  });
  assert.equal(f.historyCalls, 1);
  assert.equal(f.calls.filter((c) => new URL(c.url).pathname === '/api/auth/sign-out').length, 1);
});

test('readiness transport failures are redacted and never retried', async () => {
  const f = fixture({ phase: 'history' });
  const fetchImpl = f.args.fetchImpl;
  let attempts = 0;
  f.args.fetchImpl = (url, init) => {
    if (new URL(url).pathname === '/api/internal/legacy-history-rehearsal/ready') {
      attempts++;
      throw new Error('private upstream detail');
    }
    return fetchImpl(url, init);
  };
  await assert.rejects(runPreviewRehearsal(f.args), (error) => {
    assert.equal(error.code, 'history_readiness_transport_failed');
    assert.doesNotMatch(error.message, /private upstream detail/);
    return true;
  });
  assert.equal(attempts, 1);
  assert.equal(f.historyCalls, 0);
});
