import { randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const fail = (code) => { throw new Error(code); };
const validSecret = (value) => typeof value === 'string' && /^[A-Za-z0-9]{32}$/.test(value);
const validNote = (value) => typeof value === 'string' &&
  /^matport-rehearsal-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

function assertCleanEnvironment() {
  // A runtime check cannot undo preload hooks that have already executed.
  if (['NODE_DEBUG', 'NODE_OPTIONS', 'DEBUG', 'SSLKEYLOGFILE', 'NODE_TLS_REJECT_UNAUTHORIZED']
    .some((key) => process.env[key])) fail('invalid_scope');
}

function validateScope(scope) {
  if (!scope || !/^prj_[A-Za-z0-9]+$/.test(scope.projectId) ||
      !/^team_[A-Za-z0-9]+$/.test(scope.teamId) ||
      !/^matmetrics-legacy-fixture-\d{4}-\d{4}$/.test(scope.projectName)) fail('invalid_scope');
}

async function privateParent(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.resolve(file) !== file) fail('invalid_file');
  const parent = path.dirname(file);
  if (await realpath(parent) !== parent) fail('invalid_file');
  const info = await stat(parent);
  if (!info.isDirectory() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid()) fail('invalid_file');
}

async function privateRecord(file) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid() ||
        info.nlink !== 1 || info.size > 4096) fail('invalid_file');
    return JSON.parse(await handle.readFile('utf8'));
  } finally {
    await handle.close();
  }
}

async function scopedRecord(file, scope) {
  const record = await privateRecord(file);
  const sameScope = ['projectId', 'projectName', 'teamId'].every((key) => record[key] === scope[key]);
  if (!sameScope || !validNote(record.note) || !validSecret(record.secret)) fail('invalid_file');
  return record;
}

async function api(fetchImpl, token, scope, route, method = 'GET', body) {
  const url = new URL(route, 'https://api.vercel.com');
  url.searchParams.set('teamId', scope.teamId);
  try {
    const response = await fetchImpl(url, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) fail('api_unavailable');
    return await response.json();
  } catch {
    // Neither response bodies nor transport errors may reach the caller.
    fail('api_unavailable');
  }
}

async function verifyProject(fetchImpl, token, scope, generating) {
  const route = '/v9/projects/' + scope.projectId;
  const project = await api(fetchImpl, token, scope, route);
  if (project.id !== scope.projectId || project.name !== scope.projectName ||
      project.accountId !== scope.teamId) fail('scope_mismatch');
  if (!generating) return;
  verifyProjectProtection(project);
  await verifyProjectDomains(fetchImpl, token, scope, route);
}

function verifyProjectProtection(project) {
  const protection = project.ssoProtection;
  const allDeployments = protection?.deploymentType === 'all' &&
    (protection.enabled === undefined || protection.enabled === true);
  const standardProtection = protection?.deploymentType === 'all_except_custom_domains' &&
    protection.enabled === true;
  if ((!allDeployments && !standardProtection) || project.link || project.gitRepository) {
    fail('scope_mismatch');
  }
}

function isProjectLocalDomain(domain, scope) {
  return domain?.name === scope.projectName + '.vercel.app' &&
    domain.projectId === scope.projectId && domain.verified === true &&
    ['redirect', 'redirectStatusCode', 'gitBranch', 'customEnvironmentId']
      .every((key) => domain[key] == null) &&
    (domain.verification == null ||
      (Array.isArray(domain.verification) && domain.verification.length === 0));
}

function verifyDomainPage(domains, foundGenerated, scope) {
  if (domains.length > (foundGenerated ? 0 : 1) ||
      domains.some((domain) => !isProjectLocalDomain(domain, scope))) fail('scope_mismatch');
  return foundGenerated || domains.length === 1;
}

async function verifyProjectDomains(fetchImpl, token, scope, route) {
  // Only the verified, non-redirecting project-local Vercel domain is allowed.
  let foundGenerated = false;
  let until;
  for (let page = 0; page < 100; page++) {
    const query = '?limit=100' + (until == null ? '' : '&until=' + encodeURIComponent(until));
    const result = await api(fetchImpl, token, scope, route + '/domains' + query);
    if (!Array.isArray(result.domains) || !result.pagination) fail('scope_mismatch');
    foundGenerated = verifyDomainPage(result.domains, foundGenerated, scope);
    const next = result.pagination.next;
    if (next == null) return;
    if (next === until) fail('api_unavailable');
    until = next;
  }
  fail('api_unavailable');
}

function bypassMap(response) {
  const map = response?.protectionBypass;
  if (!map || typeof map !== 'object' || Array.isArray(map)) fail('reconcile_required');
  return map;
}

async function revoke(fetchImpl, token, scope, secret) {
  const response = await api(fetchImpl, token, scope,
    '/v1/projects/' + scope.projectId + '/protection-bypass', 'PATCH',
    { revoke: { secret, regenerate: false } });
  if (Object.hasOwn(bypassMap(response), secret)) fail('reconcile_required');
}

async function revokeRecordedBypass({ fetchImpl, token, scope, file }) {
  const record = await scopedRecord(file, scope);
  await verifyProject(fetchImpl, token, scope, false);
  try {
    await revoke(fetchImpl, token, scope, record.secret);
  } catch {
    fail('reconcile_required');
  }
  await unlink(file);
  return { status: 'revoked' };
}

async function storePrivateRecord(file, record) {
  const handle = await open(file, constants.O_WRONLY | constants.O_CREAT |
    constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(JSON.stringify(record));
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function generateBypass({ fetchImpl, token, scope, file, makeSecret }) {
  await verifyProject(fetchImpl, token, scope, true);
  const secret = makeSecret();
  const note = 'matport-rehearsal-' + randomUUID();
  if (!validSecret(secret)) fail('invalid_scope');
  await storePrivateRecord(file, { ...scope, note, secret });
  let entry;
  try {
    const response = await api(fetchImpl, token, scope,
      '/v1/projects/' + scope.projectId + '/protection-bypass', 'PATCH',
      { generate: { secret, note } });
    entry = bypassMap(response)[secret];
    if (!entry || entry.note !== note) fail('reconcile_required');
  } catch {
    // Keep the private record. Never retry generation after an uncertain result.
    fail('reconcile_required');
  }
  if (entry.isEnvVar !== false) {
    try {
      await revoke(fetchImpl, token, scope, secret);
      await unlink(file);
    } catch {
      fail('reconcile_required');
    }
    fail(entry.isEnvVar === true ? 'unsafe_configuration' : 'bypass_metadata_unavailable');
  }
  return { status: 'stored' };
}

// The only returned values are fixed status strings. The secret is generated and
// written locally before the API call, so even a lost response can be reconciled.
export async function runBypassOperation({
  operation, scope, file, token, confirmIsolated, fetchImpl = fetch,
  makeSecret = () => randomBytes(16).toString('hex'),
}) {
  try {
    assertCleanEnvironment();
    validateScope(scope);
    if (!confirmIsolated || !['generate', 'revoke'].includes(operation) ||
        typeof token !== 'string' || !token) fail('invalid_scope');
    await privateParent(file);
    if (operation === 'revoke') {
      return await revokeRecordedBypass({ fetchImpl, token, scope, file });
    }
    return await generateBypass({ fetchImpl, token, scope, file, makeSecret });
  } catch (error) {
    const allowed = new Set(['invalid_scope', 'invalid_file', 'scope_mismatch',
      'api_unavailable', 'reconcile_required', 'unsafe_configuration', 'bypass_metadata_unavailable']);
    fail(allowed.has(error?.message) ? error.message : 'procedure_failed');
  }
}

const previewRoutes = new Map([
  ['/', ['GET']], ['/reset-password', ['GET']],
  ['/api/auth/sign-in/email', ['POST']], ['/api/auth/sign-out', ['POST']],
  ['/api/auth/get-session', ['GET']], ['/api/auth/token', ['GET']],
  ['/api/auth/jwks', ['GET']], ['/api/auth/request-password-reset', ['POST']],
  ['/api/auth/reset-password', ['POST']], ['/api/auth/__handoff', ['POST']],
  ['/api/auth/__handoff/restore', ['POST']], ['/api/preferences', ['GET', 'PUT']],
  ['/api/sessions/list', ['GET']], ['/api/internal/legacy-history-rehearsal/ready', ['GET']],
]);

function isPlainHttpsUrl(target) {
  return target.protocol === 'https:' && !target.port && !target.username &&
    !target.password && !target.hash;
}

function previewTarget(url, method) {
  const target = new URL(url);
  const staticAsset = target.pathname.startsWith('/_next/static/') && method === 'GET';
  const bypassQuery = [...target.searchParams.keys()]
    .some((key) => key.toLowerCase().includes('vercel-protection-bypass'));
  if (!isPlainHttpsUrl(target) || bypassQuery ||
      (!staticAsset && !previewRoutes.get(target.pathname)?.includes(method))) {
    fail('invalid_scope');
  }
  return target;
}

function previewHeaders(input) {
  const headers = new Headers(input);
  const forbidden = ['host', 'x-forwarded-host', 'x-vercel-protection-bypass',
    'x-vercel-set-bypass-cookie', 'x-vercel-trusted-oidc-idp-token'];
  if (forbidden.some((name) => headers.has(name))) fail('invalid_scope');
  return headers;
}

function previewInput(url, init) {
  const method = (init.method ?? 'GET').toUpperCase();
  const body = init.body;
  if (body != null && (method === 'GET' || method === 'HEAD')) fail('invalid_scope');
  const target = previewTarget(url, method);
  const headers = previewHeaders(init.headers);
  return { target, method, headers, body };
}

function verifyDeployment(deployment, scope, deploymentId) {
  const projectId = deployment.projectId ?? deployment.project?.id;
  if (deployment.id !== deploymentId || projectId !== scope.projectId ||
      deployment.target !== null || deployment.readyState !== 'READY' ||
      !Array.isArray(deployment.alias) || deployment.alias.length) fail('scope_mismatch');
}

function verifyDeploymentHost(host, scope, target) {
  const prefix = scope.projectName + '-';
  if (typeof host !== 'string' || !host.startsWith(prefix) ||
      !/^[a-z0-9]+\.vercel\.app$/.test(host.slice(prefix.length)) ||
      target.hostname !== host) fail('scope_mismatch');
}

async function verifyPreview(fetchImpl, token, scope, deploymentId, target) {
  await verifyProject(fetchImpl, token, scope, true);
  const deployment = await api(fetchImpl, token, scope, '/v13/deployments/' + deploymentId);
  verifyDeployment(deployment, scope, deploymentId);
  verifyDeploymentHost(deployment.url, scope, target);
}

// The response stays inside the operator process. Callers must sanitize evidence
// before reporting it and must never log response bodies, headers or cookies.
export async function protectedPreviewRequest({
  scope, file, token, confirmIsolated, deploymentId, url, init = {}, fetchImpl = fetch,
}) {
  try {
    assertCleanEnvironment();
    validateScope(scope);
    if (!confirmIsolated || typeof token !== 'string' || !token ||
        !/^dpl_[A-Za-z0-9]+$/.test(deploymentId)) fail('invalid_scope');
    await privateParent(file);
    const record = await scopedRecord(file, scope);
    const { target, method, headers, body } = previewInput(url, init);
    await verifyPreview(fetchImpl, token, scope, deploymentId, target);
    headers.set('x-vercel-protection-bypass', record.secret);
    return await fetchImpl(target, { method, headers, body,
      redirect: 'error', signal: AbortSignal.timeout(20_000) });
  } catch {
    // Fetch errors can contain headers or URLs. Never propagate them.
    fail('preview_unavailable');
  }
}

function parseArguments(args) {
  const [operation, ...rest] = args;
  const values = {};
  const names = new Map([['--project-id', 'projectId'], ['--project-name', 'projectName'],
    ['--team-id', 'teamId'], ['--file', 'file']]);
  let confirmIsolated = false;
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i];
    if (key === '--confirm-isolated' && !confirmIsolated) {
      confirmIsolated = true;
    } else if (names.has(key) && !Object.hasOwn(values, names.get(key)) &&
        typeof rest[i + 1] === 'string' && !rest[i + 1].startsWith('--')) {
      values[names.get(key)] = rest[++i];
    } else {
      fail('invalid_scope');
    }
  }
  const { file, ...scope } = values;
  return { operation, scope, file, confirmIsolated };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const result = await runBypassOperation({ ...parseArguments(process.argv.slice(2)),
      token: process.env.VERCEL_TOKEN });
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    const reason = ['unsafe_configuration', 'bypass_metadata_unavailable'].includes(error?.message)
      ? error.message : 'operation_failed';
    process.stderr.write('Protected rehearsal: ' + reason + '. Inspect the private record and reconcile before retrying.\n');
    process.exitCode = 1;
  }
}
