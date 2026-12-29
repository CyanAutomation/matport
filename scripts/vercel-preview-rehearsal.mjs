import { pathToFileURL } from 'node:url';

const API_ORIGIN = 'https://api.vercel.com';
// Verified Vercel team ID and slug for the isolated bootstrap production alias.
const BOOTSTRAP_TEAM_SLUGS = new Map([
  ['team_iiAXOy3dlpmr9L51Ul3BumS9', 'cyanautomations-projects'],
]);
const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const OIDC_AUDIENCE = 'https://github.com/CyanAutomation';
const OIDC_REPOSITORY = 'CyanAutomation/matport';
const OIDC_REPOSITORY_ID = '1468708278';
const OIDC_REPOSITORY_OWNER_ID = '68898852';
const OIDC_WORKFLOW = 'MatPort Vercel Preview rehearsal';
const OIDC_WORKFLOW_REF = 'CyanAutomation/matport/.github/workflows/vercel-preview-rehearsal.yml@refs/heads/main';
const OIDC_ENVIRONMENT = 'matport-vercel-preview-rehearsal';
const OIDC_SUBJECT = `repo:${OIDC_REPOSITORY}:environment:${OIDC_ENVIRONMENT}`;
const MARKER_PATH = '/matport-preview-marker.txt';
const MARKER_TEXT = 'matport-preview-marker-v1\n';
const HISTORY_PATH = '/api/sessions/list';
const ROUTE_COOKIE_NAME = '__Secure-mm-auth-route=';
const SESSION_COOKIE_NAMES = ['__Secure-matport.session_token=', 'matport.session_token='];
const MAX_API_BODY_BYTES = 1_048_576;
const MAX_APP_BODY_BYTES = 65_536;
const OIDC_HEADER = 'x-vercel-trusted-oidc-idp-token';
const PREVIEW_ROUTES = new Map([
  [MARKER_PATH, 'GET'],
  ['/api/auth/__handoff', 'POST'],
  ['/api/auth/sign-in/email', 'POST'],
  ['/api/auth/token', 'GET'],
  [HISTORY_PATH, 'GET'],
  ['/api/auth/sign-out', 'POST'],
]);

const fail = (code, evidence) => {
  const error = new Error(code);
  error.code = code;
  if (evidence) error.evidence = evidence;
  throw error;
};

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidId(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

function escapeRegexLiteral(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parsePreviewTarget(value, projectName) {
  let target;
  try {
    target = new URL(value);
  } catch {
    fail('invalid_scope');
  }
  // Vercel deployment URLs use <project>-<unique-hash>-<scope-slug>.vercel.app.
  const hostPattern = new RegExp(`^${escapeRegexLiteral(projectName)}(?:-[a-z0-9]+)+\\.vercel\\.app$`);
  if (target.protocol !== 'https:' || target.port || target.username || target.password ||
      target.pathname !== '/' || target.search || target.hash || !hostPattern.test(target.hostname)) {
    fail('invalid_scope');
  }
  return target;
}

function validateScope(scope, phase) {
  if (!isRecord(scope)) fail('invalid_scope');
  const ids = [
    [scope.projectId, /^prj_[A-Za-z0-9]+$/],
    [scope.teamId, /^team_[A-Za-z0-9]+$/],
    [scope.bootstrapDeploymentId, /^dpl_[A-Za-z0-9]+$/],
    [scope.markerDeploymentId, /^dpl_[A-Za-z0-9]+$/],
  ];
  if (!ids.every(([value, pattern]) => isValidId(value, pattern)) ||
      !isValidId(scope.projectName, /^matport-gate-\d{8}-\d{4}$/)) fail('invalid_scope');
  const deploymentIds = [scope.bootstrapDeploymentId, scope.markerDeploymentId];
  if (phase === 'history') {
    if (!isValidId(scope.appDeploymentId, /^dpl_[A-Za-z0-9]+$/)) fail('invalid_scope');
    deploymentIds.push(scope.appDeploymentId);
  }
  if (new Set(deploymentIds).size !== deploymentIds.length) fail('invalid_scope');
  const markerTarget = parsePreviewTarget(scope.markerUrl, scope.projectName);
  const appTarget = phase === 'history' ? parsePreviewTarget(scope.appUrl, scope.projectName) : undefined;
  if (appTarget && markerTarget.origin === appTarget.origin) fail('invalid_scope');
  return { markerOrigin: markerTarget.origin, appOrigin: appTarget?.origin };
}

function decodeJwtPayload(token) {
  if (typeof token !== 'string' || token.length < 40 || token.length > 16_384) fail('oidc_token_missing');
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) fail('oidc_claims_rejected');
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    fail('oidc_claims_rejected');
  }
  if (!isRecord(payload)) fail('oidc_claims_rejected');
  return payload;
}

function verifyOidcToken(token, now, expectedDispatchSha) {
  const claims = decodeJwtPayload(token);
  const exactClaims = {
    iss: OIDC_ISSUER,
    aud: OIDC_AUDIENCE,
    repository: OIDC_REPOSITORY,
    repository_id: OIDC_REPOSITORY_ID,
    repository_owner: 'CyanAutomation',
    repository_owner_id: OIDC_REPOSITORY_OWNER_ID,
    workflow: OIDC_WORKFLOW,
    workflow_ref: OIDC_WORKFLOW_REF,
    ref: 'refs/heads/main',
    event_name: 'workflow_dispatch',
    environment: OIDC_ENVIRONMENT,
    sub: OIDC_SUBJECT,
    sha: expectedDispatchSha,
    workflow_sha: expectedDispatchSha,
  };
  if (Object.entries(exactClaims).some(([key, value]) => claims[key] !== value) ||
      !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.nbf) || !Number.isSafeInteger(claims.exp) ||
      claims.iat > now + 60 || claims.nbf > now + 30 || claims.exp <= now ||
      claims.exp - claims.iat > 600 || now - claims.iat > 600) fail('oidc_claims_rejected');
}

async function readBounded(response, maximumBytes) {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) fail('response_too_large');
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximumBytes) {
        await reader.cancel();
        fail('response_too_large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    fail('invalid_response');
  }
}

async function readJson(response, maximumBytes) {
  const text = await readBounded(response, maximumBytes);
  try {
    return JSON.parse(text);
  } catch {
    fail('invalid_response');
  }
}

function makeApiReader(fetchImpl, token, scope) {
  const getJson = async (pathname, params = {}) => {
    const url = new URL(pathname, API_ORIGIN);
    url.searchParams.set('teamId', scope.teamId);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    if (url.origin !== API_ORIGIN || url.username || url.password || url.hash) fail('invalid_scope');
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      });
    } catch {
      fail('vercel_readback_unavailable');
    }
    if (response.status !== 200) fail('vercel_readback_unavailable');
    const result = await readJson(response, MAX_API_BODY_BYTES);
    if (!isRecord(result)) fail('vercel_readback_unavailable');
    return result;
  };
  return getJson;
}

function safeProjectDomain(domain, scope) {
  if (!isRecord(domain) || domain.name !== `${scope.projectName}.vercel.app` ||
      domain.projectId !== scope.projectId || domain.verified !== true ||
      ['redirect', 'redirectStatusCode', 'gitBranch', 'customEnvironmentId']
        .some((key) => domain[key] != null) ||
      (domain.verification != null && (!Array.isArray(domain.verification) || domain.verification.length))) {
    fail('deployment_scope_mismatch');
  }
}

function recordProjectDomains(domains, scope, foundDefault) {
  for (const domain of domains) {
    safeProjectDomain(domain, scope);
    if (foundDefault) fail('deployment_scope_mismatch');
    foundDefault = true;
  }
  return foundDefault;
}

function requireDefaultDomain(foundDefault) {
  if (!foundDefault) fail('deployment_scope_mismatch');
}

async function verifyProjectDomains(getJson, scope) {
  let until;
  let foundDefault = false;
  for (let page = 0; page < 100; page++) {
    const query = { limit: '100' };
    if (until != null) query.until = until;
    const result = await getJson(`/v9/projects/${scope.projectId}/domains`, query);
    if (!Array.isArray(result.domains) || !isRecord(result.pagination)) fail('deployment_scope_mismatch');
    foundDefault = recordProjectDomains(result.domains, scope, foundDefault);
    const next = result.pagination.next;
    if (next == null) return requireDefaultDomain(foundDefault);
    if (typeof next !== 'string' || !next || next === until) fail('vercel_readback_unavailable');
    until = next;
  }
  fail('vercel_readback_unavailable');
}

function deploymentHost(value) {
  if (typeof value !== 'string' || !value) fail('deployment_scope_mismatch');
  if (!value.startsWith('https://')) return value;
  try {
    return new URL(value).hostname;
  } catch {
    fail('deployment_scope_mismatch');
  }
}

function verifyPreviewTarget(deployment, scope, expectedUrl) {
  let expectedHost;
  try {
    expectedHost = new URL(expectedUrl).hostname;
  } catch {
    fail('deployment_scope_mismatch');
  }
  const host = deploymentHost(deployment.url);
  const pattern = new RegExp(`^${escapeRegexLiteral(scope.projectName)}(?:-[a-z0-9]+)+\\.vercel\\.app$`);
  if (deployment.target !== null || deployment.alias.length !== 0 || host !== expectedHost || !pattern.test(host)) {
    fail('deployment_scope_mismatch');
  }
}

function aliasHost(alias) {
  return typeof alias === 'string' ? alias : alias?.domain;
}

function isProjectProductionAlias(alias, scope) {
  const host = aliasHost(alias);
  const teamSlug = BOOTSTRAP_TEAM_SLUGS.get(scope.teamId);
  return host === `${scope.projectName}.vercel.app` ||
    (teamSlug !== undefined && host === `${scope.projectName}-${teamSlug}.vercel.app`);
}

function verifyBootstrapTarget(deployment, scope) {
  const host = deploymentHost(deployment.url);
  const pattern = new RegExp(`^${escapeRegexLiteral(scope.projectName)}(?:-[a-z0-9]+){2,}\\.vercel\\.app$`);
  const hasDefaultAlias = deployment.alias.some((alias) => aliasHost(alias) === `${scope.projectName}.vercel.app`);
  const aliasesAreProjectLocal = deployment.alias.every((alias) => isProjectProductionAlias(alias, scope));
  if (deployment.target !== 'production' || !pattern.test(host) || !hasDefaultAlias || !aliasesAreProjectLocal) {
    fail('deployment_scope_mismatch');
  }
}

async function verifyDeployment(getJson, scope, deploymentId, expectedTarget, expectedUrl) {
  const deployment = await getJson(`/v13/deployments/${deploymentId}`);
  const projectId = deployment.projectId ?? deployment.project?.id;
  if (deployment.id !== deploymentId || projectId !== scope.projectId ||
      deployment.readyState !== 'READY' || !Array.isArray(deployment.alias)) fail('deployment_scope_mismatch');
  if (expectedTarget === null) return verifyPreviewTarget(deployment, scope, expectedUrl);
  if (expectedTarget !== 'production') fail('invalid_scope');
  verifyBootstrapTarget(deployment, scope);
}

function hasRequiredProtection(project) {
  const protection = project.ssoProtection;
  // The documented Vercel project response omits `enabled` for an active
  // ssoProtection object; setting it to null disables protection.
  const fullProtection = protection?.deploymentType === 'all' &&
    (protection.enabled === undefined || protection.enabled === true);
  const standardProtection = protection?.deploymentType === 'all_except_custom_domains' &&
    (protection.enabled === undefined || protection.enabled === true);
  return fullProtection || standardProtection;
}

function verifyProjectMetadata(project, scope) {
  if (project.id !== scope.projectId || project.name !== scope.projectName || project.accountId !== scope.teamId ||
      project.link || project.gitRepository || !hasRequiredProtection(project)) fail('deployment_scope_mismatch');
}

async function verifyVercelReadback({ fetchImpl, vercelProjectToken, scope, phase }) {
  if (typeof vercelProjectToken !== 'string' || vercelProjectToken.length < 16 || vercelProjectToken.length > 4096) {
    fail('vercel_project_token_missing');
  }
  const getJson = makeApiReader(fetchImpl, vercelProjectToken, scope);
  const project = await getJson(`/v9/projects/${scope.projectId}`);
  verifyProjectMetadata(project, scope);
  await verifyProjectDomains(getJson, scope);
  await verifyDeployment(getJson, scope, scope.bootstrapDeploymentId, 'production');
  await verifyDeployment(getJson, scope, scope.markerDeploymentId, null, scope.markerUrl);
  if (phase === 'history') await verifyDeployment(getJson, scope, scope.appDeploymentId, null, scope.appUrl);
}

function safeCorrelation(response) {
  const read = (name, pattern) => {
    const value = response.headers.get(name);
    return typeof value === 'string' && value.length <= 128 && pattern.test(value) ? value : null;
  };
  return {
    vercelRequestId: read('x-vercel-id', /^[A-Za-z0-9._:-]{1,128}$/),
    cloudflareRayId: read('cf-ray', /^[A-Za-z0-9-]{8,64}$/),
  };
}

async function previewFetch(fetchImpl, origin, pathname, init, authenticated) {
  if (PREVIEW_ROUTES.get(pathname) !== init.method) fail('invalid_scope');
  const url = new URL(pathname, origin);
  if (url.origin !== origin || url.search || url.hash || url.username || url.password) fail('invalid_scope');
  try {
    return await fetchImpl(url, {
      ...init,
      redirect: authenticated ? 'error' : 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    fail('preview_request_unavailable');
  }
}

function privateHostCookie(response, names, failureCode) {
  const cookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')].filter(Boolean);
  const matching = cookies.filter((cookie) => names.some((name) => cookie.startsWith(name)));
  if (matching.length !== 1 || matching[0].split(';').some((attribute) => /^\s*domain=/i.test(attribute))) {
    fail(failureCode);
  }
  return matching[0].split(';', 1)[0];
}

function verifyAppToken(token, expectedUserId, now) {
  const claims = decodeJwtPayload(token);
  if (claims.aud !== 'matmetrics-api' || claims.sub !== expectedUserId ||
      claims.appUserId !== expectedUserId || !Number.isSafeInteger(claims.exp) || claims.exp <= now) {
    fail('app_identity_mismatch');
  }
}

function verifyHistoryBody(body) {
  if (!isRecord(body) || !Array.isArray(body.sessions) || body.sessions.length !== 1 ||
      !isRecord(body.sessions[0]) || body.sessions[0].id !== 'synthetic-keiko-session-existing' ||
      body.sessions[0].keikoRevision !== 2) fail('history_shape_mismatch');
}

function validatePilotCredentials(pilotEmail, pilotPassword, expectedUserId) {
  if (pilotEmail !== 'synthetic-pilot@example.test' || typeof pilotPassword !== 'string' ||
      pilotPassword.length < 12 || pilotPassword.length > 1024 ||
      typeof expectedUserId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(expectedUserId)) {
    fail('synthetic_credentials_missing');
  }
}

async function startSyntheticSession({ fetchImpl, origin, common, pilotEmail, pilotPassword }) {
  const handoff = await previewFetch(fetchImpl, origin, '/api/auth/__handoff', {
    method: 'POST',
    headers: { ...common, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ identifier: pilotEmail }),
  }, true);
  if (handoff.status !== 200) fail('auth_route_selection_failed');
  let routeCookie;
  try {
    routeCookie = privateHostCookie(handoff, [ROUTE_COOKIE_NAME], 'auth_route_selection_failed');
  } catch {
    fail('auth_route_selection_failed');
  }
  let login;
  try {
    login = await previewFetch(fetchImpl, origin, '/api/auth/sign-in/email', {
      method: 'POST',
      headers: { ...common, cookie: routeCookie, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ email: pilotEmail, password: pilotPassword }),
    }, true);
  } catch {
    fail('session_reconcile_required');
  }
  if (login.status !== 200) fail('synthetic_sign_in_failed');
  try {
    return privateHostCookie(login, SESSION_COOKIE_NAMES, 'session_reconcile_required');
  } catch {
    fail('session_reconcile_required');
  }
}

async function getAppToken({ fetchImpl, origin, common, cookie, expectedUserId, now }) {
  const response = await previewFetch(fetchImpl, origin, '/api/auth/token', {
    method: 'GET', headers: { ...common, cookie, accept: 'application/json' },
  }, true);
  if (response.status !== 200) fail('app_token_unavailable');
  const body = await readJson(response, MAX_APP_BODY_BYTES);
  if (!isRecord(body) || typeof body.token !== 'string') fail('app_token_unavailable');
  verifyAppToken(body.token, expectedUserId, now);
  return body.token;
}

async function queryKeikoHistory({ fetchImpl, origin, common, cookie, appToken }) {
  // This request is intentionally single-shot. Never retry an uncertain read.
  const response = await previewFetch(fetchImpl, origin, HISTORY_PATH, {
    method: 'GET',
    headers: { ...common, cookie, authorization: `Bearer ${appToken}`, accept: 'application/json' },
  }, true);
  const correlation = safeCorrelation(response);
  if (response.status === 503) {
    fail('history_unattributed', { phase: 'history', status: 503, correlation });
  }
  if (response.status !== 200) fail('history_request_failed', {
    phase: 'history', status: response.status, correlation,
  });
  verifyHistoryBody(await readJson(response, MAX_APP_BODY_BYTES));
  return { historyStatus: 200, historySessions: 1, correlation };
}

async function endSyntheticSession({ fetchImpl, origin, common, cookie }) {
  try {
    const response = await previewFetch(fetchImpl, origin, '/api/auth/sign-out', {
      method: 'POST', headers: { ...common, cookie, accept: 'application/json' },
    }, true);
    if (response.status !== 200) fail('session_cleanup_failed');
  } catch {
    fail('session_cleanup_failed');
  }
}

async function historyCheck({ fetchImpl, origin, oidcToken, pilotEmail, pilotPassword, expectedUserId, now }) {
  validatePilotCredentials(pilotEmail, pilotPassword, expectedUserId);
  const common = { [OIDC_HEADER]: oidcToken, origin, 'sec-fetch-site': 'same-origin' };
  let cookie;
  let primaryError;
  let result;
  try {
    cookie = await startSyntheticSession({ fetchImpl, origin, common, pilotEmail, pilotPassword });
    const appToken = await getAppToken({ fetchImpl, origin, common, cookie, expectedUserId, now });
    result = await queryKeikoHistory({ fetchImpl, origin, common, cookie, appToken });
  } catch (error) {
    primaryError = error;
  } finally {
    if (cookie) await endSyntheticSession({ fetchImpl, origin, common, cookie });
  }
  if (primaryError) throw primaryError;
  return result;
}

export async function runPreviewRehearsal({
  scope,
  phase,
  vercelProjectToken,
  pilotEmail,
  pilotPassword,
  expectedUserId,
  expectedDispatchSha,
  tokenSupplier,
  fetchImpl = fetch,
  now = () => Math.floor(Date.now() / 1000),
} = {}) {
  if (!['marker', 'history'].includes(phase) || !/^[a-f0-9]{40}$/.test(expectedDispatchSha ?? '') ||
      typeof fetchImpl !== 'function' ||
      typeof tokenSupplier !== 'function' || typeof now !== 'function') fail('invalid_scope');
  const origins = validateScope(scope, phase);

  await verifyVercelReadback({ fetchImpl, vercelProjectToken, scope, phase });
  const origin = phase === 'marker' ? origins.markerOrigin : origins.appOrigin;
  const denialAndOrigin = await getAnonymousDenial({ fetchImpl, origin, phase });
  let oidcToken;
  try {
    oidcToken = await tokenSupplier(OIDC_AUDIENCE);
  } catch {
    fail('oidc_token_missing');
  }
  if (typeof oidcToken !== 'string' || !oidcToken) fail('oidc_token_missing');
  verifyOidcToken(oidcToken, now(), expectedDispatchSha);
  if (phase === 'marker') {
    const marker = await authenticatedMarker({ fetchImpl, origin: origins.markerOrigin, oidcToken });
    return { phase, status: 'verified', ...denialAndOrigin, ...marker };
  }
  const history = await historyCheck({
    fetchImpl, origin: origins.appOrigin, oidcToken, pilotEmail, pilotPassword, expectedUserId, now: now(),
  });
  return { phase, status: 'verified', ...denialAndOrigin, ...history };
}

async function getAnonymousDenial({ fetchImpl, origin, phase }) {
  const pathname = phase === 'marker' ? MARKER_PATH : HISTORY_PATH;
  const anonymous = await previewFetch(fetchImpl, origin, pathname,
    { method: 'GET', headers: { accept: phase === 'marker' ? 'text/plain' : 'application/json' } }, false);
  if (![401, 403].includes(anonymous.status) && !isVercelLoginRedirect(anonymous, origin)) {
    fail('anonymous_not_denied');
  }
  return { anonymousStatus: anonymous.status };
}

function isVercelLoginRedirect(response, origin) {
  if (response.status !== 302) return false;
  try {
    const target = new URL(response.headers.get('location'));
    return target.origin === 'https://vercel.com' && target.pathname === '/sso-api' &&
      !target.username && !target.password && target.hash === '' && origin.startsWith('https://');
  } catch {
    return false;
  }
}

async function authenticatedMarker({ fetchImpl, origin, oidcToken }) {
  const authenticated = await previewFetch(fetchImpl, origin, MARKER_PATH,
    { method: 'GET', headers: { accept: 'text/plain', [OIDC_HEADER]: oidcToken } }, true);
  if (authenticated.status !== 200 || (await readBounded(authenticated, 1024)) !== MARKER_TEXT) {
    fail('preview_marker_mismatch');
  }
  return { authenticatedStatus: authenticated.status };
}

function runnerOidcRequestUrl(env, audience) {
  if (audience !== OIDC_AUDIENCE || typeof env.ACTIONS_ID_TOKEN_REQUEST_URL !== 'string' ||
      typeof env.ACTIONS_ID_TOKEN_REQUEST_TOKEN !== 'string' || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
    fail('oidc_token_missing');
  }
  let url;
  try {
    url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  } catch {
    fail('oidc_token_missing');
  }
  if (url.protocol !== 'https:' || url.hostname !== 'pipelines.actions.githubusercontent.com' || url.port ||
      url.username || url.password || url.hash) fail('oidc_token_missing');
  url.searchParams.set('audience', audience);
  return url;
}

async function fetchRunnerOidcToken(fetchImpl, env, audience) {
  const url = runnerOidcRequestUrl(env, audience);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}`, accept: 'application/json' },
    });
  } catch {
    fail('oidc_token_missing');
  }
  if (response.status !== 200) fail('oidc_token_missing');
  const body = await readJson(response, 32_768);
  if (!isRecord(body) || typeof body.value !== 'string' || !body.value) fail('oidc_token_missing');
  return body.value;
}

export function createGitHubOidcTokenSupplier({ fetchImpl = fetch, env = process.env } = {}) {
  return (audience) => fetchRunnerOidcToken(fetchImpl, env, audience);
}

function environmentScope(env) {
  return {
    projectId: env.VERCEL_PROJECT_ID,
    projectName: env.VERCEL_PROJECT_NAME,
    teamId: env.VERCEL_TEAM_ID,
    bootstrapDeploymentId: env.VERCEL_BOOTSTRAP_DEPLOYMENT_ID,
    markerDeploymentId: env.VERCEL_MARKER_DEPLOYMENT_ID,
    markerUrl: env.VERCEL_MARKER_URL,
    appDeploymentId: env.VERCEL_APP_DEPLOYMENT_ID,
    appUrl: env.VERCEL_APP_URL,
  };
}

function cliErrorCode(error) {
  const allowed = new Set([
    'invalid_scope', 'vercel_project_token_missing', 'vercel_readback_unavailable',
    'deployment_scope_mismatch', 'oidc_token_missing', 'oidc_claims_rejected',
    'anonymous_not_denied', 'preview_marker_mismatch', 'preview_request_unavailable',
    'response_too_large', 'invalid_response', 'synthetic_credentials_missing',
    'auth_route_selection_failed', 'synthetic_sign_in_failed', 'session_reconcile_required',
    'app_token_unavailable', 'app_identity_mismatch',
    'history_shape_mismatch', 'history_request_failed', 'session_cleanup_failed',
    'history_unattributed',
  ]);
  return allowed.has(error?.code) ? error.code : 'procedure_failed';
}

async function main() {
  const env = process.env;
  const scope = environmentScope(env);
  try {
    const result = await runPreviewRehearsal({
      scope,
      phase: env.REHEARSAL_PHASE,
      vercelProjectToken: env.VERCEL_PROJECT_TOKEN,
      pilotEmail: env.MATPORT_REHEARSAL_EMAIL,
      pilotPassword: env.MATPORT_REHEARSAL_PASSWORD,
      expectedUserId: env.MATPORT_REHEARSAL_CANONICAL_ID,
      expectedDispatchSha: env.MATPORT_DISPATCH_SHA,
      tokenSupplier: createGitHubOidcTokenSupplier(),
    });
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    const reason = cliErrorCode(error);
    const output = reason === 'history_unattributed'
      ? { phase: 'history', status: 'blocked', reason: 'unattributed', ...error.evidence }
      : { status: 'blocked', reason };
    process.stderr.write(JSON.stringify(output) + '\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
