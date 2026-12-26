import { createAuth, getAuthOriginConfiguration, type AuthEnvironment } from '../src/auth';
import { createWorker, healthResponse } from '../src/index';
import type { AuthEmailMessage } from '../src/email';
import {
  handlePilotKeikoTokenExchange,
  isPilotKeikoTokenExchangeEnabled,
  KEIKO_TOKEN_PATH,
} from '../src/keiko-token-exchange';

export type PilotConfiguration = Omit<AuthEnvironment, 'DB'> & {
  AUTH_PILOT_EMAIL: string;
  AUTH_PILOT_CANONICAL_ID: string;
  PILOT_INBOX_TOKEN: string;
  PILOT_INBOX_EXPIRES_AT: string;
};
type PilotEnvironment = AuthEnvironment & PilotConfiguration;

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };
const PILOT_MAILBOX_TTL_MS = 10 * 60 * 1000;
const RECOVERY_ENDPOINTS = new Set([
  '/api/auth/sign-up/email',
  '/api/auth/sign-in/email',
  '/api/auth/request-password-reset',
  '/api/auth/send-verification-email',
]);

function constantTimeEqual(left: string, right: string): boolean {
  let difference = left.length ^ right.length;
  for (let index = 0; index < 128; index += 1) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return difference === 0;
}

function hasValidInboxConfiguration(environment: PilotConfiguration): boolean {
  return /^[A-Za-z0-9_-]{32,128}$/.test(environment.PILOT_INBOX_TOKEN) &&
    Number.isFinite(Date.parse(environment.PILOT_INBOX_EXPIRES_AT ?? ''));
}

function validPilotConfiguration(environment: PilotConfiguration): boolean {
  if (
    environment.ENVIRONMENT !== 'pilot' ||
    !isPilotKeikoTokenExchangeEnabled(environment) ||
    environment.AUTH_SIGNUP_ENABLED !== 'true' ||
    environment.AUTH_PASSKEY_ENROLMENT_ENABLED !== 'false' ||
    environment.AUTH_PILOT_EMAIL !== 'synthetic-pilot@example.test' ||
    !/^[A-Za-z0-9_-]{1,255}$/.test(environment.AUTH_PILOT_CANONICAL_ID ?? '') ||
    !hasValidInboxConfiguration(environment)
  ) return false;
  try {
    getAuthOriginConfiguration(environment);
    return true;
  } catch {
    return false;
  }
}

// The initial isolated ingress proof has no D1 binding. Keep its health path
// independent of authentication services and share the normal health response.
export function pilotHealthResponse(request: Request, environment: PilotConfiguration): Response {
  if (!validPilotConfiguration(environment) || request.method !== 'GET' ||
      new URL(request.url).pathname !== '/healthz') {
    return new Response(null, { status: 404, headers: NO_STORE_HEADERS });
  }
  return healthResponse();
}

async function sendToPilotInbox(
  environment: PilotEnvironment,
  message: AuthEmailMessage,
): Promise<void> {
  if (message.to !== environment.AUTH_PILOT_EMAIL) {
    throw new Error('Pilot inbox accepts only the configured synthetic account');
  }
  const createdAt = Date.now();
  const expiresAt = createdAt + PILOT_MAILBOX_TTL_MS;
  await environment.DB.prepare(
    'DELETE FROM pilot_mailbox WHERE expires_at <= ?',
  ).bind(createdAt).run();
  await environment.DB.prepare(
    'INSERT INTO pilot_mailbox (kind, recipient, url, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
  ).bind(message.kind, message.to, message.url, createdAt, expiresAt).run();
}

type PilotServices = {
  worker: ReturnType<typeof createWorker>;
  auth: ReturnType<typeof createAuth>;
  trustedOrigins: string[];
};

const localPilots = new WeakMap<PilotEnvironment, PilotServices>();

function isAuthorizedInbox(request: Request, environment: PilotEnvironment): boolean {
  const bearer = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(request.headers.get('authorization') ?? '');
  const remaining = Date.parse(environment.PILOT_INBOX_EXPIRES_AT ?? '') - Date.now();
  return Boolean(bearer && Number.isFinite(remaining) && remaining > 0 &&
    remaining <= PILOT_MAILBOX_TTL_MS && constantTimeEqual(bearer[1]!, environment.PILOT_INBOX_TOKEN));
}

function pilotServices(environment: PilotEnvironment): PilotServices {
  let services = localPilots.get(environment);
  if (!services) {
    const emailAdapter = {
      send: (message: AuthEmailMessage) => sendToPilotInbox(environment, message),
    };
    services = {
      worker: createWorker(environment, emailAdapter),
      auth: createAuth(environment, emailAdapter),
      trustedOrigins: getAuthOriginConfiguration(environment).trustedOrigins,
    };
    localPilots.set(environment, services);
  }
  return services;
}

export function createPilotWorker() {
  return {
    async fetch(request: Request, rawEnvironment: AuthEnvironment) {
      const environment = rawEnvironment as PilotEnvironment;
      if (!validPilotConfiguration(environment)) {
        return new Response(null, { status: 404, headers: NO_STORE_HEADERS });
      }

      const url = new URL(request.url);
      const services = pilotServices(environment);
      if (url.pathname === KEIKO_TOKEN_PATH) {
        return handlePilotKeikoTokenExchange(
          request,
          services.auth,
          environment,
          services.trustedOrigins,
          environment.AUTH_PILOT_CANONICAL_ID,
        );
      }

      if (url.pathname === '/__pilot/mailbox') {
        if (request.method !== 'GET') {
          return new Response(null, {
            status: 405,
            headers: { ...NO_STORE_HEADERS, Allow: 'GET' },
          });
        }
        if (!isAuthorizedInbox(request, environment)) {
          return new Response(null, { status: 401, headers: NO_STORE_HEADERS });
        }
        const now = Date.now();
        await environment.DB.prepare(
          'DELETE FROM pilot_mailbox WHERE expires_at <= ?',
        ).bind(now).run();
        const result = await environment.DB.prepare(
          'SELECT kind, recipient, url, created_at, expires_at FROM pilot_mailbox WHERE recipient = ? AND expires_at > ? ORDER BY id DESC LIMIT 10',
        ).bind(environment.AUTH_PILOT_EMAIL, now)
          .all<{
            kind: string;
            recipient: string;
            url: string;
            created_at: number;
            expires_at: number;
          }>();
        return Response.json(result.results, { headers: NO_STORE_HEADERS });
      }

      if (url.pathname.startsWith('/api/auth/passkey/')) {
        return Response.json(
          { code: 'PILOT_PASSKEY_DISABLED', message: 'Passkey flows are disabled in the account pilot' },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }

      if (request.method === 'POST' && RECOVERY_ENDPOINTS.has(url.pathname)) {
        try {
          const body = await request.clone().json() as { email?: unknown };
          if (body.email !== environment.AUTH_PILOT_EMAIL) {
            return new Response(null, { status: 403, headers: NO_STORE_HEADERS });
          }
        } catch {
          return new Response(null, { status: 400, headers: NO_STORE_HEADERS });
        }
      }

      if (request.headers.has('cookie')) {
        try {
          const session = await services.auth.api.getSession({ headers: request.headers });
          if (
            session?.user?.id && session.user.id !== environment.AUTH_PILOT_CANONICAL_ID
          ) {
            return new Response(null, { status: 403, headers: NO_STORE_HEADERS });
          }
        } catch {
          return new Response(null, { status: 503, headers: NO_STORE_HEADERS });
        }
      }

      return services.worker.fetch(request);
    },
  };
}

export default createPilotWorker();
