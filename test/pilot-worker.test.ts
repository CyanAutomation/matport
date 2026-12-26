import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AuthEnvironment } from '../src/auth';
import { createWorker } from '../src/index';
import { createPilotWorker } from '../rehearsal/pilot-worker';

const pilotOrigin = 'https://matport-auth-pilot.example.workers.dev';
const frontendOrigin = 'https://matmetrics-pilot.example.vercel.app';
const inboxToken = '0123456789abcdef0123456789abcdef';
const pilotEnvironment = {
  ...env,
  BETTER_AUTH_SECRET: 'test-only-better-auth-secret-0123456789abcdef',
  ENVIRONMENT: 'pilot',
  AUTH_PUBLIC_URL: pilotOrigin,
  AUTH_FRONTEND_ORIGIN: frontendOrigin,
  AUTH_RP_ID: 'example.vercel.app',
  AUTH_ISSUER: pilotOrigin,
  AUTH_AUDIENCE: 'matmetrics-api',
  AUTH_SIGNUP_ENABLED: 'true',
  AUTH_PASSKEY_ENROLMENT_ENABLED: 'false',
  AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED: 'true',
  AUTH_PILOT_EMAIL: 'synthetic-pilot@example.test',
  AUTH_PILOT_CANONICAL_ID: 'pilot-user',
  AUTH_PILOT_EXPIRES_AT: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  PILOT_INBOX_TOKEN: inboxToken,
  PILOT_INBOX_EXPIRES_AT: new Date(Date.now() + 9 * 60 * 1000).toISOString(),
} as AuthEnvironment & { AUTH_PILOT_EMAIL: string; PILOT_INBOX_TOKEN: string };

function pilotRequest(
  path: string,
  options: { method?: string; body?: unknown; authorization?: string } = {},
) {
  const headers = new Headers({
    origin: frontendOrigin,
    'sec-fetch-site': 'same-origin',
  });
  if (options.body !== undefined) headers.set('content-type', 'application/json');
  if (options.authorization) headers.set('authorization', options.authorization);
  return new Request(`${pilotOrigin}${path}`, {
    method: options.method ?? 'GET',
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

describe('isolated pilot Worker', () => {
  const worker = createPilotWorker();

  beforeAll(async () => {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS pilot_mailbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('verification', 'password-reset')),
        recipient TEXT NOT NULL CHECK (recipient = 'synthetic-pilot@example.test'),
        url TEXT NOT NULL CHECK (length(url) <= 4096),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL CHECK (expires_at > created_at)
      )
    `).run();
    await env.DB.prepare('DELETE FROM pilot_mailbox').run();
  });

  it('keeps the default public route local-only even with pilot settings', async () => {
    const publicWorker = createWorker(
      pilotEnvironment,
      { async send() {} },
    );
    const response = await publicWorker.fetch(pilotRequest('/__internal/keiko-token', {
      method: 'POST',
      body: { expectedUserId: 'pilot-user', scopes: ['sessions:read'] },
    }));
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('token');
  });

  it('keeps passkey flows outside the one-account password rehearsal', async () => {
    const response = await worker.fetch(
      pilotRequest('/api/auth/passkey/generate-authenticate-options'),
      pilotEnvironment,
    );
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain('token');
  });

  it('stores only the synthetic account email in the authenticated short-lived inbox', async () => {
    const rejectedSignup = await worker.fetch(pilotRequest('/api/auth/sign-up/email', {
      method: 'POST',
      body: {
        name: 'Other Pilot',
        email: 'other@example.test',
        password: 'pilot-only-test-password-123',
      },
    }), pilotEnvironment);
    expect(rejectedSignup.status).toBe(403);

    const unauthenticatedRead = await worker.fetch(
      pilotRequest('/__pilot/mailbox'),
      pilotEnvironment,
    );
    expect(unauthenticatedRead.status).toBe(401);

    const signup = await worker.fetch(pilotRequest('/api/auth/sign-up/email', {
      method: 'POST',
      body: {
        name: 'Synthetic Pilot',
        email: 'synthetic-pilot@example.test',
        password: 'pilot-only-test-password-123',
        callbackURL: frontendOrigin,
      },
    }), pilotEnvironment);
    expect(signup.status).toBe(200);

    const response = await worker.fetch(
      pilotRequest('/__pilot/mailbox', {
        authorization: `Bearer ${inboxToken}`,
      }),
      pilotEnvironment,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const messages = await response.json() as Array<{
      id: number;
      kind: string;
      recipient: string;
      url: string;
      created_at: number;
      expires_at: number;
    }>;
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      kind: 'verification',
      recipient: 'synthetic-pilot@example.test',
    });
    expect(messages[0]!.url.startsWith(`${pilotOrigin}/`)).toBe(true);
    expect(messages[0]!.expires_at - messages[0]!.created_at).toBe(10 * 60 * 1000);

    const expiredAt = Date.now() - 1;
    await env.DB.prepare('UPDATE pilot_mailbox SET created_at = ?, expires_at = ? WHERE recipient = ?')
      .bind(expiredAt - 60_000, expiredAt, 'synthetic-pilot@example.test')
      .run();
    const afterExpiry = await worker.fetch(
      pilotRequest('/__pilot/mailbox', {
        authorization: `Bearer ${inboxToken}`,
      }),
      pilotEnvironment,
    );
    expect(await afterExpiry.json()).toEqual([]);
    const expiredCount = await env.DB.prepare(
      'SELECT count(*) AS count FROM pilot_mailbox WHERE expires_at <= ?',
    ).bind(Date.now()).first<{ count: number }>();
    expect(expiredCount?.count).toBe(0);
  });

  it('checks inbox method before revealing token validity', async () => {
    const invalidToken = await worker.fetch(pilotRequest('/__pilot/mailbox', {
      method: 'POST',
      authorization: 'Bearer 00000000000000000000000000000000',
    }), pilotEnvironment);
    const validToken = await worker.fetch(pilotRequest('/__pilot/mailbox', {
      method: 'POST',
      authorization: `Bearer ${inboxToken}`,
    }), pilotEnvironment);
    expect(invalidToken.status).toBe(405);
    expect(validToken.status).toBe(405);
  });

  it('rejects expired or overlong inbox credentials', async () => {
    for (const expiry of [new Date(Date.now() - 1).toISOString(),
      new Date(Date.now() + 11 * 60 * 1000).toISOString()]) {
      const expiredEnvironment = { ...pilotEnvironment, PILOT_INBOX_EXPIRES_AT: expiry };
      const response = await worker.fetch(pilotRequest('/__pilot/mailbox', {
        authorization: `Bearer ${inboxToken}`,
      }), expiredEnvironment);
      expect(response.status).toBe(401);
    }
  });

  it('rejects an invalid inbox expiry configuration on every route', async () => {
    for (const expiry of ['', 'SET_TO_LESS_THAN_TEN_MINUTES_FROM_ISSUE', 'invalid']) {
      const environment = { ...pilotEnvironment, PILOT_INBOX_EXPIRES_AT: expiry };
      expect((await worker.fetch(pilotRequest('/healthz'), environment)).status).toBe(404);
      expect((await worker.fetch(pilotRequest('/__pilot/mailbox', {
        authorization: `Bearer ${inboxToken}`,
      }), environment)).status).toBe(404);
    }
    const missing = { ...pilotEnvironment };
    Reflect.deleteProperty(missing, 'PILOT_INBOX_EXPIRES_AT');
    expect((await worker.fetch(pilotRequest('/healthz'), missing)).status).toBe(404);
  });

  it('keeps ordinary routes available after the inbox credential expires', async () => {
    const environment = { ...pilotEnvironment, PILOT_INBOX_EXPIRES_AT: new Date(Date.now() - 1).toISOString() };
    expect((await worker.fetch(pilotRequest('/healthz'), environment)).status).toBe(200);
    expect((await worker.fetch(pilotRequest('/__pilot/mailbox', {
      authorization: `Bearer ${inboxToken}`,
    }), environment)).status).toBe(401);
  });
});
