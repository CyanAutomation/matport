import { createAuth, type AuthEnvironment } from './auth';

export const KEIKO_TOKEN_PATH = '/__internal/keiko-token';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };
const KEIKO_AUDIENCE = 'keiko-dojo-api';
const KEIKO_READ_SCOPE = 'sessions:read';
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_PILOT_DURATION_MS = 24 * 60 * 60 * 1000;

function isLoopbackHttpOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === value && url.protocol === 'http:' && LOCAL_HOSTNAMES.has(url.hostname);
  } catch {
    return false;
  }
}

/** The default Worker exchange is restricted to loopback development. */
export function isKeikoTokenExchangeEnabled(
  environment: Pick<
    AuthEnvironment,
    | 'ENVIRONMENT'
    | 'AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED'
    | 'AUTH_PUBLIC_URL'
    | 'AUTH_ISSUER'
  >,
): boolean {
  return (
    environment.ENVIRONMENT === 'development' &&
    environment.AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED === 'true' &&
    isLoopbackHttpOrigin(environment.AUTH_PUBLIC_URL) &&
    isLoopbackHttpOrigin(environment.AUTH_ISSUER)
  );
}

/** The hosted pilot is short-lived and confined to one exact Workers.dev origin. */
export function isPilotKeikoTokenExchangeEnabled(
  environment: Pick<
    AuthEnvironment,
    | 'ENVIRONMENT'
    | 'AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED'
    | 'AUTH_PUBLIC_URL'
    | 'AUTH_ISSUER'
    | 'AUTH_PILOT_EXPIRES_AT'
  >,
  now = Date.now(),
): boolean {
  if (
    environment.ENVIRONMENT !== 'pilot' ||
    environment.AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED !== 'true'
  ) return false;
  let publicUrl: URL;
  let issuer: URL;
  try {
    publicUrl = new URL(environment.AUTH_PUBLIC_URL);
    issuer = new URL(environment.AUTH_ISSUER);
  } catch {
    return false;
  }
  const expiresAt = Date.parse(environment.AUTH_PILOT_EXPIRES_AT ?? '');
  const expiryWindow = expiresAt - now;
  return (
    publicUrl.origin === environment.AUTH_PUBLIC_URL &&
    publicUrl.protocol === 'https:' &&
    publicUrl.port === '' &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+workers\.dev$/i.test(publicUrl.hostname) &&
    issuer.origin === environment.AUTH_ISSUER &&
    issuer.origin === publicUrl.origin &&
    Number.isFinite(expiresAt) &&
    expiryWindow > 0 &&
    expiryWindow <= MAX_PILOT_DURATION_MS
  );
}

function exchangeNotFoundResponse(): Response {
  return Response.json(
    { code: 'NOT_FOUND', message: 'Not found' },
    { status: 404, headers: NO_STORE_HEADERS },
  );
}

async function exchangeKeikoToken(
  request: Request,
  auth: ReturnType<typeof createAuth>,
  environment: AuthEnvironment,
  trustedOrigins: string[],
  allowedAccountId?: string,
): Promise<Response> {
  if (request.method !== 'POST') {
    return Response.json(
      { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' },
      { status: 405, headers: { ...NO_STORE_HEADERS, Allow: 'POST' } },
    );
  }

  if (
    !trustedOrigins.includes(request.headers.get('Origin') ?? '') ||
    request.headers.get('Sec-Fetch-Site') !== 'same-origin'
  ) {
    return Response.json(
      { code: 'CSRF_REJECTED', message: 'Request origin is not allowed' },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const contentType = request.headers
    .get('content-type')
    ?.split(';', 1)[0]
    .trim()
    .toLowerCase();
  if (contentType !== 'application/json') {
    return Response.json(
      { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Expected JSON' },
      { status: 415, headers: NO_STORE_HEADERS },
    );
  }

  const contentLength = request.headers.get('content-length');
  if (contentLength !== null && !/^\d+$/.test(contentLength)) {
    return Response.json(
      { code: 'BAD_REQUEST', message: 'Invalid request' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  const declaredLength = contentLength === null ? null : Number(contentLength);
  if (declaredLength !== null && (!Number.isSafeInteger(declaredLength) || declaredLength > 4096)) {
    return Response.json(
      { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds the 4 KiB limit' },
      { status: 413, headers: NO_STORE_HEADERS },
    );
  }

  let bytes: Uint8Array;
  try {
    if (!request.body) throw new Error('Missing request body');
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) {
        await reader.cancel().catch(() => {});
        return Response.json(
          { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds the 4 KiB limit' },
          { status: 413, headers: NO_STORE_HEADERS },
        );
      }
      chunks.push(value);
    }
    bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } catch {
    return Response.json(
      { code: 'BAD_REQUEST', message: 'Invalid request' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    return Response.json(
      { code: 'BAD_REQUEST', message: 'Invalid request' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  if (
    typeof body !== 'object' ||
    body === null ||
    Array.isArray(body) ||
    !('expectedUserId' in body) ||
    typeof body.expectedUserId !== 'string' ||
    !body.expectedUserId.trim() ||
    body.expectedUserId.length > 255 ||
    !('scopes' in body) ||
    !Array.isArray(body.scopes) ||
    body.scopes.length !== 1 ||
    body.scopes[0] !== KEIKO_READ_SCOPE ||
    Object.keys(body).some((key) => !['expectedUserId', 'scopes'].includes(key))
  ) {
    return Response.json(
      { code: 'BAD_REQUEST', message: 'Invalid request' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const authorization = request.headers.get('authorization');
  const bearer = authorization && /^Bearer ([^\s]{1,16384})$/i.exec(authorization.trim());
  if (!bearer) {
    return Response.json(
      { code: 'AUTHENTICATION_REQUIRED', message: 'A valid MatPort bearer token is required' },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  let bearerUserId: string | null = null;
  try {
    const verified = await auth.api.verifyJWT({ body: { token: bearer[1]! } });
    const payload = verified.payload;
    if (
      payload &&
      typeof payload.sub === 'string' &&
      payload.sub.length > 0 &&
      payload.appUserId === payload.sub
    ) {
      bearerUserId = payload.sub;
    }
  } catch {
    // Invalid signature, issuer, audience or expiry all fail closed.
  }
  if (!bearerUserId) {
    return Response.json(
      { code: 'AUTHENTICATION_REQUIRED', message: 'A valid MatPort bearer token is required' },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (body.expectedUserId !== bearerUserId) {
    return Response.json(
      { code: 'USER_MISMATCH', message: 'Bearer user does not match the requested user' },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  let session;
  try {
    session = await auth.api.getSession({ headers: request.headers });
  } catch {
    return Response.json(
      { code: 'SESSION_UNAVAILABLE', message: 'Session validation is unavailable' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
  if (!session?.user?.id) {
    return Response.json(
      { code: 'AUTHENTICATION_REQUIRED', message: 'A valid session is required' },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (session.user.id !== body.expectedUserId) {
    return Response.json(
      { code: 'USER_MISMATCH', message: 'Authenticated user does not match the session' },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  if (
    allowedAccountId && session.user.id !== allowedAccountId
  ) {
    return Response.json(
      { code: 'PILOT_ACCOUNT_REQUIRED', message: 'Exchange is limited to the enrolled pilot account' },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + 300;
  try {
    const result = await auth.api.signJWT({
      body: {
        payload: {
          sub: session.user.id,
          appUserId: session.user.id,
          scope: KEIKO_READ_SCOPE,
          iat: now,
          exp: expiresAt,
        },
        overrideOptions: {
          jwt: {
            issuer: environment.AUTH_ISSUER,
            audience: KEIKO_AUDIENCE,
            expirationTime: '5m',
          },
        },
      },
    });
    return Response.json(
      { token: result.token, expiresAt, scopes: [KEIKO_READ_SCOPE] },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return Response.json(
      { code: 'TOKEN_ISSUANCE_UNAVAILABLE', message: 'Token issuance is unavailable' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
}

/** The route in the default Worker stays loopback-only. */
export async function handleKeikoTokenExchange(
  request: Request,
  auth: ReturnType<typeof createAuth>,
  environment: AuthEnvironment,
  trustedOrigins: string[],
): Promise<Response> {
  if (!isKeikoTokenExchangeEnabled(environment)) return exchangeNotFoundResponse();
  return exchangeKeikoToken(request, auth, environment, trustedOrigins);
}

/** The staging entry point uses isolated keys and accepts only one synthetic account. */
export async function handlePilotKeikoTokenExchange(
  request: Request,
  auth: ReturnType<typeof createAuth>,
  environment: AuthEnvironment,
  trustedOrigins: string[],
  canonicalId: string,
): Promise<Response> {
  if (!isPilotKeikoTokenExchangeEnabled(environment) || typeof canonicalId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,255}$/.test(canonicalId)) {
    return exchangeNotFoundResponse();
  }
  return exchangeKeikoToken(request, auth, environment, trustedOrigins, canonicalId);
}
