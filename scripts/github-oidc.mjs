import { readJson } from './rehearsal-http.mjs';

const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
export const OIDC_AUDIENCE = 'https://github.com/CyanAutomation';
const OIDC_REPOSITORY_OWNER = 'CyanAutomation';
const OIDC_REPOSITORY_NAME = 'matport';
const OIDC_REPOSITORY = `${OIDC_REPOSITORY_OWNER}/${OIDC_REPOSITORY_NAME}`;
const OIDC_REPOSITORY_ID = '1468708278';
const OIDC_REPOSITORY_OWNER_ID = '68898852';
const OIDC_WORKFLOW = 'MatPort Vercel Preview rehearsal';
const OIDC_WORKFLOW_REF = 'CyanAutomation/matport/.github/workflows/vercel-preview-rehearsal.yml@refs/heads/main';
const OIDC_ENVIRONMENT = 'matport-vercel-preview-rehearsal';
const OIDC_SUBJECT = `repo:${OIDC_REPOSITORY_OWNER}@${OIDC_REPOSITORY_OWNER_ID}/${OIDC_REPOSITORY_NAME}@${OIDC_REPOSITORY_ID}:environment:${OIDC_ENVIRONMENT}`;

const fail = (code) => {
  const error = new Error(code);
  error.code = code;
  throw error;
};

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function decodeJwtPayload(token) {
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

export function verifyOidcToken(token, now, expectedDispatchSha) {
  const claims = decodeJwtPayload(token);
  const exactClaims = {
    iss: OIDC_ISSUER,
    aud: OIDC_AUDIENCE,
    repository: OIDC_REPOSITORY,
    repository_id: OIDC_REPOSITORY_ID,
    repository_owner: OIDC_REPOSITORY_OWNER,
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

function parseRunnerUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail('oidc_request_url_invalid');
  }
  // GitHub documents *.actions.githubusercontent.com for OIDC retrieval. Limit the
  // bearer capability to that domain even if the runner environment is poisoned.
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.actions.githubusercontent.com') ||
      url.port || url.username || url.password || url.hash) {
    fail('oidc_request_url_invalid');
  }
  return url;
}

function runnerOidcRequestUrl(env, audience) {
  if (audience !== OIDC_AUDIENCE) fail('oidc_audience_invalid');
  const { ACTIONS_ID_TOKEN_REQUEST_URL: requestUrl, ACTIONS_ID_TOKEN_REQUEST_TOKEN: requestToken } = env;
  if (typeof requestUrl !== 'string' || !requestUrl || typeof requestToken !== 'string' || !requestToken) {
    fail('oidc_request_unavailable');
  }
  const url = parseRunnerUrl(requestUrl);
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
    fail('oidc_request_network_failed');
  }
  if (response.status !== 200) fail('oidc_request_http_failed');
  let body;
  try {
    body = await readJson(response, 32_768);
  } catch {
    fail('oidc_response_invalid');
  }
  if (!isRecord(body) || typeof body.value !== 'string' || !body.value) fail('oidc_response_invalid');
  return body.value;
}

export function createGitHubOidcTokenSupplier({ fetchImpl = fetch, env = process.env } = {}) {
  return (audience) => fetchRunnerOidcToken(fetchImpl, env, audience);
}
