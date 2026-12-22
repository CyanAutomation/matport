import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthEnvironment, createAuth } from '../src/auth';
import {
  handleKeikoTokenExchange,
  handlePilotKeikoTokenExchange,
  isKeikoTokenExchangeEnabled,
  isPilotKeikoTokenExchangeEnabled,
  KEIKO_TOKEN_PATH,
} from '../src/keiko-token-exchange';

const now = Date.parse('2026-12-21T09:00:00.000Z');
const frontendOrigin = 'https://matmetrics-pilot.example.vercel.app';
const pilot = {
  ENVIRONMENT: 'pilot',
  AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED: 'true',
  AUTH_PUBLIC_URL: 'https://matport-pilot.scheimann.workers.dev',
  AUTH_FRONTEND_ORIGIN: frontendOrigin,
  AUTH_ISSUER: 'https://matport-pilot.scheimann.workers.dev',
  AUTH_AUDIENCE: 'matmetrics-api',
  AUTH_PILOT_EXPIRES_AT: '2026-12-21T20:00:00.000Z',
};

function exchangeRequest(
  expectedUserId = 'pilot-user',
  authenticated = true,
  fetchSite = 'same-origin',
) {
  return new Request(`${pilot.AUTH_PUBLIC_URL}${KEIKO_TOKEN_PATH}`, {
    method: 'POST',
    headers: {
      origin: frontendOrigin,
      'sec-fetch-site': fetchSite,
      'content-type': 'application/json',
      ...(authenticated ? {
        authorization: 'Bearer app-token',
        cookie: 'better-auth.session_token=pilot-session',
      } : {}),
    },
    body: JSON.stringify({ expectedUserId, scopes: ['sessions:read'] }),
  });
}

function fakeAuth(userId: string, email: string) {
  return {
    api: {
      verifyJWT: vi.fn(async () => ({ payload: { sub: userId, appUserId: userId } })),
      getSession: vi.fn(async () => ({ user: { id: userId, email } })),
      signJWT: vi.fn(async () => ({ token: 'pilot-keiko-token' })),
    },
  } as unknown as ReturnType<typeof createAuth>;
}

describe('staging-only Keiko exchange', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the public exchange loopback-only', () => {
    expect(isKeikoTokenExchangeEnabled(pilot)).toBe(false);
    expect(isKeikoTokenExchangeEnabled({
      ...pilot,
      ENVIRONMENT: 'development',
      AUTH_PUBLIC_URL: 'https://matport-pilot.scheimann.workers.dev',
      AUTH_ISSUER: 'https://matport-pilot.scheimann.workers.dev',
    })).toBe(false);
  });

  it('enables only an exact, unexpired Workers.dev pilot issuer for at most one day', () => {
    expect(isPilotKeikoTokenExchangeEnabled(pilot, now)).toBe(true);
    for (const override of [
      { ENVIRONMENT: 'production' },
      { AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED: 'false' },
      { AUTH_PUBLIC_URL: 'https://matport-pilot.example.test' },
      { AUTH_PUBLIC_URL: 'http://matport-pilot.scheimann.workers.dev' },
      { AUTH_ISSUER: 'https://other-pilot.scheimann.workers.dev' },
      { AUTH_PILOT_EXPIRES_AT: '2026-12-21T08:59:59.999Z' },
      { AUTH_PILOT_EXPIRES_AT: '2026-12-22T09:00:00.001Z' },
    ]) {
      expect(isPilotKeikoTokenExchangeEnabled({ ...pilot, ...override }, now)).toBe(false);
    }
  });

  it('returns not found from the public handler in pilot and production', async () => {
    const auth = fakeAuth('pilot-user', 'synthetic-pilot@example.test');
    for (const environment of [
      pilot,
      {
        ...pilot,
        ENVIRONMENT: 'production',
        AUTH_PUBLIC_URL: 'https://matport.example.test',
        AUTH_ISSUER: 'https://matport.example.test',
      },
    ]) {
      const response = await handleKeikoTokenExchange(
        exchangeRequest(),
        auth,
        environment as AuthEnvironment,
        [frontendOrigin],
      );
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain('pilot-keiko-token');
    }
  });

  it('rejects direct unauthenticated public calls to the pilot entry point', async () => {
    const auth = fakeAuth('pilot-user', 'synthetic-pilot@example.test');
    const response = await handlePilotKeikoTokenExchange(
      exchangeRequest('pilot-user', false),
      auth,
      pilot as AuthEnvironment,
      [frontendOrigin],
      'synthetic-pilot@example.test',
    );
    expect(response.status).toBe(401);
    expect(auth.api.verifyJWT).not.toHaveBeenCalled();
    expect(await response.text()).not.toContain('pilot-keiko-token');
  });

  it('rejects browser cross-site calls before checking credentials', async () => {
    const auth = fakeAuth('pilot-user', 'synthetic-pilot@example.test');
    const response = await handlePilotKeikoTokenExchange(
      exchangeRequest('pilot-user', false, 'cross-site'),
      auth,
      pilot as AuthEnvironment,
      [frontendOrigin],
      'synthetic-pilot@example.test',
    );
    expect(response.status).toBe(403);
    expect(auth.api.verifyJWT).not.toHaveBeenCalled();
  });

  it('rejects an authenticated non-pilot account', async () => {
    const auth = fakeAuth('another-user', 'another-user@example.test');
    const response = await handlePilotKeikoTokenExchange(
      exchangeRequest('another-user'),
      auth,
      pilot as AuthEnvironment,
      [frontendOrigin],
      'synthetic-pilot@example.test',
    );
    expect(response.status).toBe(403);
    expect(auth.api.signJWT).not.toHaveBeenCalled();
    expect(await response.text()).not.toContain('pilot-keiko-token');
  });

  it('issues only a five-minute sessions:read token for the synthetic account', async () => {
    const auth = fakeAuth('pilot-user', 'synthetic-pilot@example.test');
    const response = await handlePilotKeikoTokenExchange(
      exchangeRequest(),
      auth,
      pilot as AuthEnvironment,
      [frontendOrigin],
      'synthetic-pilot@example.test',
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    const envelope = await response.json() as { token: string; expiresAt: number; scopes: string[] };
    expect(envelope).toMatchObject({ token: 'pilot-keiko-token', scopes: ['sessions:read'] });
    expect(auth.api.signJWT).toHaveBeenCalledOnce();
    const signingCall = vi.mocked(auth.api.signJWT).mock.calls[0]![0] as unknown as {
      body: {
        payload: { iat: number; exp: number };
        overrideOptions: { jwt: { expirationTime: string } };
      };
    };
    expect(signingCall.body.payload.exp - signingCall.body.payload.iat).toBe(300);
    expect(signingCall.body.overrideOptions.jwt.expirationTime).toBe('5m');
    expect(envelope.expiresAt).toBe(signingCall.body.payload.exp);
  });

  it('returns not found after the pilot expires without checking credentials', async () => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(pilot.AUTH_PILOT_EXPIRES_AT));
    const auth = fakeAuth('pilot-user', 'synthetic-pilot@example.test');
    const response = await handlePilotKeikoTokenExchange(
      exchangeRequest(),
      auth,
      pilot as AuthEnvironment,
      [frontendOrigin],
      'synthetic-pilot@example.test',
    );
    expect(response.status).toBe(404);
    expect(auth.api.verifyJWT).not.toHaveBeenCalled();
    expect(auth.api.signJWT).not.toHaveBeenCalled();
  });

  it('does not enable the staging entry point in production', async () => {
    const auth = fakeAuth('pilot-user', 'synthetic-pilot@example.test');
    const response = await handlePilotKeikoTokenExchange(
      exchangeRequest(),
      auth,
      {
        ...pilot,
        ENVIRONMENT: 'production',
        AUTH_PUBLIC_URL: 'https://matport.example.test',
        AUTH_ISSUER: 'https://matport.example.test',
      } as AuthEnvironment,
      [frontendOrigin],
      'synthetic-pilot@example.test',
    );
    expect(response.status).toBe(404);
    expect(auth.api.verifyJWT).not.toHaveBeenCalled();
  });
});
