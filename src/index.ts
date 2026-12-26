import { env } from 'cloudflare:workers';
import {
  createAuth,
  getAuthOriginConfiguration,
  type AuthEnvironment,
} from './auth';
import { handleKeikoTokenExchange, KEIKO_TOKEN_PATH } from './keiko-token-exchange';
import {
  createFakeEmailAdapter,
  type AuthEmailAdapter,
  type AuthEmailMessage,
} from './email';

export type { AuthEmailAdapter, AuthEmailMessage };

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function healthResponse(): Response {
  return Response.json({ ok: true }, { headers: NO_STORE_HEADERS });
}

function passkeyEnrolmentDisabledResponse(): Response {
  return Response.json(
    {
      code: 'PASSKEY_REGISTRATION_DISABLED',
      message: 'Passkey registration is disabled',
    },
    { status: 503, headers: NO_STORE_HEADERS },
  );
}

function lastPasskeyResponse(): Response {
  return Response.json(
    {
      code: 'LAST_PASSKEY_REQUIRED',
      message: 'Keep at least one passkey on your account.',
    },
    { status: 409, headers: NO_STORE_HEADERS },
  );
}

async function deletePasskeyIfAllowed(
  request: Request,
  auth: ReturnType<typeof createAuth>,
  environment: AuthEnvironment,
): Promise<Response | null> {
  if (
    request.method !== 'POST' ||
    new URL(request.url).pathname !== '/api/auth/passkey/delete-passkey'
  ) {
    return null;
  }

  let session;
  try {
    session = await auth.api.getSession({ headers: request.headers });
  } catch {
    return Response.json(
      {
        code: 'PASSKEY_DELETE_UNAVAILABLE',
        message: 'Passkey deletion is temporarily unavailable',
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
  if (!session?.user?.id) return null;

  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return null;
  }
  const id =
    typeof body === 'object' && body !== null && !Array.isArray(body) &&
    'id' in body && typeof body.id === 'string'
      ? body.id
      : null;
  if (!id) return null;

  try {
    // Keep the minimum-one rule in the DELETE statement itself. D1 serializes
    // writes, so two concurrent requests cannot both observe two keys and
    // then remove one each.
    const deletion = await environment.DB.prepare(`
      DELETE FROM passkey
      WHERE id = ? AND userId = ?
        AND (SELECT count(*) FROM passkey WHERE userId = ?) > 1
    `).bind(id, session.user.id, session.user.id).run();
    if ((deletion.meta?.changes ?? 0) > 0) {
      return Response.json({ status: true }, { headers: NO_STORE_HEADERS });
    }

    const [ownedCredential, remaining] = await Promise.all([
      environment.DB.prepare(
        'SELECT id FROM passkey WHERE id = ? AND userId = ?',
      ).bind(id, session.user.id).first<{ id: string }>(),
      environment.DB.prepare(
        'SELECT count(*) AS count FROM passkey WHERE userId = ?',
      ).bind(session.user.id).first<{ count: number }>(),
    ]);
    if (ownedCredential && (remaining?.count ?? 0) <= 1) {
      return lastPasskeyResponse();
    }
    // Let Better Auth retain its normal validation and ownership errors for a
    // missing credential, a foreign credential, or an invalid request body.
    return null;
  } catch {
    return Response.json(
      {
        code: 'PASSKEY_DELETE_UNAVAILABLE',
        message: 'Passkey deletion is temporarily unavailable',
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
}

export function createWorker(
  environment: AuthEnvironment,
  emailAdapter: AuthEmailAdapter,
) {
  const auth = createAuth(environment, emailAdapter);
  const trustedOrigins = getAuthOriginConfiguration(environment).trustedOrigins;

  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === '/healthz' && request.method === 'GET') {
        return healthResponse();
      }

      if (url.pathname === KEIKO_TOKEN_PATH) {
        return handleKeikoTokenExchange(request, auth, environment, trustedOrigins);
      }

      if (MUTATING_METHODS.has(request.method)) {
        const origin = request.headers.get('Origin');
        if (
          !origin ||
          !trustedOrigins.includes(origin) ||
          request.headers.get('Sec-Fetch-Site') !== 'same-origin'
        ) {
          return Response.json(
            { code: 'CSRF_REJECTED', message: 'Request origin is not allowed' },
            { status: 403, headers: NO_STORE_HEADERS },
          );
        }
      }

      if (
        request.method === 'GET' &&
        url.pathname === '/api/auth/passkey/list-user-passkeys' &&
        (request.headers.get('Sec-Fetch-Site') !== 'same-origin' ||
          (request.headers.has('Origin') &&
            !trustedOrigins.includes(request.headers.get('Origin')!)))
      ) {
        return Response.json(
          { code: 'CSRF_REJECTED', message: 'Request origin is not allowed' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      const registrationPath =
        (request.method === 'GET' &&
          url.pathname === '/api/auth/passkey/generate-register-options') ||
        (request.method === 'POST' &&
          url.pathname === '/api/auth/passkey/verify-registration');
      if (
        registrationPath &&
        environment.AUTH_PASSKEY_ENROLMENT_ENABLED !== 'true'
      ) {
        return passkeyEnrolmentDisabledResponse();
      }

      const allowedPasskeyRequest =
        (request.method === 'GET' && [
          '/api/auth/passkey/generate-authenticate-options',
          '/api/auth/passkey/generate-register-options',
          '/api/auth/passkey/list-user-passkeys',
        ].includes(url.pathname)) ||
        (request.method === 'POST' && [
          '/api/auth/passkey/verify-authentication',
          '/api/auth/passkey/verify-registration',
          '/api/auth/passkey/delete-passkey',
          '/api/auth/passkey/update-passkey',
        ].includes(url.pathname));
      if (url.pathname.startsWith('/api/auth/passkey/') && !allowedPasskeyRequest) {
        return Response.json(
          { code: 'PASSKEY_MANAGEMENT_DISABLED', message: 'Passkey management is not available' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      const deletionResponse = await deletePasskeyIfAllowed(
        request,
        auth,
        environment,
      );
      if (deletionResponse) return deletionResponse;

      if (
        request.method === 'POST' &&
        url.pathname === '/api/auth/sign-up/email' &&
        environment.AUTH_SIGNUP_ENABLED !== 'true'
      ) {
        return Response.json(
          {
            code: 'EMAIL_PASSWORD_SIGN_UP_DISABLED',
            message: 'Email account creation is currently disabled',
          },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      return auth.handler(request);
    },
  };
}

export function createLocalOnlyWorker(environment: AuthEnvironment) {
  if (
    environment.ENVIRONMENT !== 'development' ||
    environment.AUTH_EMAIL_MODE !== 'local-fake'
  ) {
    throw new Error(
      'The fake email adapter is restricted to local development; configure a real email adapter before deployment',
    );
  }
  return createWorker(environment, createFakeEmailAdapter());
}

// The pilot entrypoint imports createWorker from this module. Keep this
// module's default export inert in pilot mode so the local-only fake email
// adapter is never instantiated by the hosted pilot bundle.
const defaultWorker = String(env.ENVIRONMENT) === 'pilot'
  ? {
      fetch: () => new Response(null, { status: 404, headers: NO_STORE_HEADERS }),
    }
  : createLocalOnlyWorker(env as AuthEnvironment);

export default defaultWorker as ExportedHandler<Env>;
