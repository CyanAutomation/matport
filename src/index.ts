import { env } from 'cloudflare:workers';
import {
  createAuth,
  getAuthOriginConfiguration,
  type AuthEnvironment,
} from './auth';
import {
  createFakeEmailAdapter,
  type AuthEmailAdapter,
  type AuthEmailMessage,
} from './email';

export type { AuthEmailAdapter, AuthEmailMessage };

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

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
        return Response.json({ ok: true }, { headers: NO_STORE_HEADERS });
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

      // This slice proves authentication of an existing credential only.
      // MatMetrics has separate enrollment and last-passkey deletion policies.
      const allowedPasskeyRequest =
        (request.method === 'GET' && [
          '/api/auth/passkey/generate-authenticate-options',
          '/api/auth/passkey/list-user-passkeys',
        ].includes(url.pathname)) ||
        (request.method === 'POST' && url.pathname === '/api/auth/passkey/verify-authentication');
      if (url.pathname.startsWith('/api/auth/passkey/') && !allowedPasskeyRequest) {
        return Response.json(
          { code: 'PASSKEY_MANAGEMENT_DISABLED', message: 'Passkey management is not available' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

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

export default createLocalOnlyWorker(env as AuthEnvironment) as ExportedHandler<Env>;
