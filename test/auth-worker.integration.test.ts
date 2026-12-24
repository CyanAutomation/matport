import { env } from 'cloudflare:workers';
import { hashPassword } from 'better-auth/crypto';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { beforeEach, describe, expect, it } from 'vitest';
import { createAuth, type AuthEnvironment } from '../src/auth';
import {
  createLocalOnlyWorker,
  createWorker,
  type AuthEmailMessage,
} from '../src/index';

const capturedEmails: AuthEmailMessage[] = [];
const emailAdapter = {
  async send(message: AuthEmailMessage) {
    capturedEmails.push(message);
  },
};

let worker = createWorker(
  {
    ...env,
    AUTH_SIGNUP_ENABLED: 'false',
    AUTH_PASSKEY_ENROLMENT_ENABLED: 'false',
  } as AuthEnvironment,
  emailAdapter,
);

let signupEnabled = false;
let passkeyEnrolmentEnabled = false;
let keikoExchangeEnabled = false;

function rebuildWorker() {
  worker = createWorker(
    {
      ...env,
      AUTH_SIGNUP_ENABLED: signupEnabled ? 'true' : 'false',
      AUTH_PASSKEY_ENROLMENT_ENABLED: passkeyEnrolmentEnabled ? 'true' : 'false',
      AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED: keikoExchangeEnabled ? 'true' : 'false',
    } as AuthEnvironment,
    emailAdapter,
  );
}

function setSignupEnabled(enabled: boolean) {
  signupEnabled = enabled;
  rebuildWorker();
}

function setPasskeyEnrolmentEnabled(enabled: boolean) {
  passkeyEnrolmentEnabled = enabled;
  rebuildWorker();
}

function setKeikoExchangeEnabled(enabled: boolean) {
  keikoExchangeEnabled = enabled;
  rebuildWorker();
}

function request(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    authorization?: string;
    origin?: string | null;
    fetchSite?: string | null;
    redirect?: RequestRedirect;
  } = {},
): Request {
  const headers = new Headers();
  if (options.origin !== null) {
    headers.set('Origin', options.origin ?? env.AUTH_FRONTEND_ORIGIN);
  }
  if (options.fetchSite !== null) {
    headers.set('Sec-Fetch-Site', options.fetchSite ?? 'same-origin');
  }
  if (options.cookie) headers.set('Cookie', options.cookie);
  if (options.authorization) headers.set('Authorization', options.authorization);
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  const pathname = path.startsWith('/__internal/') ? path : `/api/auth${path}`;
  return new Request(`http://localhost:9002${pathname}`, {
    method: options.method ?? 'GET',
    headers,
    redirect: options.redirect,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

function workerFetch(path: string, options: Parameters<typeof request>[1] = {}) {
  return worker.fetch(request(path, options));
}

async function seedSyntheticAccount(
  userId = 'matport-synthetic-existing-user',
  email = 'synthetic-existing-user@example.test',
) {
  const now = Date.now();
  const password = 'local-synthetic-password-123';
  const passwordHash = await hashPassword(password);
  await env.DB.prepare(
    'INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt) VALUES (?, ?, ?, 1, NULL, ?, ?)',
  ).bind(userId, 'Synthetic Existing User', email, now, now).run();
  await env.DB.prepare(
    "INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, ?, ?, ?)",
  ).bind(`account-${userId}`, userId, userId, passwordHash, now, now).run();
  return { userId, email, password };
}

async function signIn(account: { email: string; password: string }) {
  const response = await workerFetch('/sign-in/email', {
    method: 'POST',
    body: { email: account.email, password: account.password },
  });
  expect(response.status).toBe(200);
  return response.headers.get('set-cookie')!.split(';', 1)[0]!;
}

async function seedPasskey(userId: string, id: string) {
  await env.DB.prepare(
    'INSERT INTO passkey (id, name, publicKey, userId, credentialID, counter, deviceType, backedUp, transports, createdAt, aaguid) VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?, ?, NULL)',
  ).bind(id, id, 'AQID', userId, `credential-${id}`, 'singleDevice', 'internal', Date.now()).run();
}

async function passkeyCount(userId: string) {
  const result = await env.DB.prepare(
    'SELECT count(*) AS count FROM passkey WHERE userId = ?',
  ).bind(userId).first<{ count: number }>();
  return result?.count ?? 0;
}

async function mappedIdentity(userId: string) {
  return env.DB.prepare(
    'SELECT app_user_id, provider, provider_subject FROM auth_identities WHERE app_user_id = ?',
  ).bind(userId).first<{
    app_user_id: string;
    provider: string;
    provider_subject: string;
  }>();
}

describe('MatPort local auth Worker', () => {
  beforeEach(() => {
    capturedEmails.length = 0;
    setSignupEnabled(false);
    setPasskeyEnrolmentEnabled(false);
    setKeikoExchangeEnabled(false);
  });

  it('refuses to install the fake email adapter outside explicitly local development', () => {
    const localEnvironment = {
      ...env,
      AUTH_EMAIL_MODE: 'local-fake',
    } as AuthEnvironment;
    expect(() => createLocalOnlyWorker({
      ...localEnvironment,
      ENVIRONMENT: 'production',
    })).toThrow(/local development/i);
    expect(() => createLocalOnlyWorker({
      ...localEnvironment,
      AUTH_EMAIL_MODE: '',
    })).toThrow(/local development/i);
  });

  it('keeps Better Auth signup disabled when the Worker signup flag is closed', async () => {
    const auth = createAuth(
      { ...env, AUTH_SIGNUP_ENABLED: 'false' } as AuthEnvironment,
      emailAdapter,
    );
    const response = await auth.handler(request('/sign-up/email', {
      method: 'POST',
      body: {
        name: 'Framework Gate User',
        email: 'framework-gate@example.test',
        password: 'local-synthetic-password-123',
      },
    }));
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await env.DB.prepare('SELECT id FROM user WHERE email = ?')
      .bind('framework-gate@example.test').first()).toBeNull();
  });

  it('uses a separate session cookie prefix only when the pilot environment requests it', async () => {
    const account = await seedSyntheticAccount('matport-cookie-prefix-user', 'matport-cookie-prefix@example.test');
    const pilotWorker = createWorker({
      ...env,
      AUTH_COOKIE_PREFIX: 'matport',
      AUTH_SIGNUP_ENABLED: 'false',
    } as AuthEnvironment, emailAdapter);
    const response = await pilotWorker.fetch(request('/sign-in/email', {
      method: 'POST',
      body: { email: account.email, password: account.password },
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toMatch(/(?:__Secure-)?matport\.session_token=/);
    expect(response.headers.get('set-cookie')).not.toMatch(/better-auth\.session_token=/);
    expect(response.headers.get('set-cookie')).not.toMatch(/;\s*Domain=/i);
  });

  it('keeps passkey enrolment off by default and permits it only with explicit local opt-in', async () => {
    const account = await seedSyntheticAccount();
    const cookie = await signIn(account);
    const disabled = await workerFetch('/passkey/generate-register-options', { cookie });
    expect(disabled.status).toBe(503);
    expect(await disabled.json()).toMatchObject({ code: 'PASSKEY_REGISTRATION_DISABLED' });

    setPasskeyEnrolmentEnabled(true);
    const options = await workerFetch('/passkey/generate-register-options', { cookie });
    expect(options.status).toBe(200);
    expect(await options.json()).toMatchObject({ rp: { id: env.AUTH_RP_ID } });

    const unauthenticated = await workerFetch('/passkey/generate-register-options');
    expect(unauthenticated.status).toBeGreaterThanOrEqual(400);
    expect(unauthenticated.status).not.toBe(403);

    expect((await workerFetch('/passkey/verify-registration', { method: 'POST', body: {} })).status)
      .toBeGreaterThanOrEqual(400);
    expect((await workerFetch('/passkey/verify-registration/', { method: 'POST', body: {} })).status).toBe(403);
  });

  it('lets an authenticated owner remove a spare passkey, rejects foreign credentials, and protects the last one', async () => {
    const owner = await seedSyntheticAccount();
    const other = await seedSyntheticAccount('matport-other-owner', 'other-owner@example.test');
    const cookie = await signIn(owner);
    await seedPasskey(owner.userId, 'owner-key-one');
    await seedPasskey(owner.userId, 'owner-key-two');
    await seedPasskey(other.userId, 'other-owner-key');

    const crossOrigin = await workerFetch('/passkey/delete-passkey', {
      method: 'POST', cookie, origin: 'https://attacker.example',
      body: { id: 'owner-key-one' },
    });
    expect(crossOrigin.status).toBe(403);
    expect(await passkeyCount(owner.userId)).toBe(2);

    const unauthenticated = await workerFetch('/passkey/delete-passkey', {
      method: 'POST', body: { id: 'owner-key-one' },
    });
    expect(unauthenticated.status).toBeGreaterThanOrEqual(400);
    expect(await passkeyCount(owner.userId)).toBe(2);

    const listing = await workerFetch('/passkey/list-user-passkeys', { cookie });
    expect(listing.status).toBe(200);
    expect((await listing.json() as Array<{ id: string }>).map((passkey) => passkey.id).sort())
      .toEqual(['owner-key-one', 'owner-key-two']);

    const rename = await workerFetch('/passkey/update-passkey', {
      method: 'POST', cookie, body: { id: 'owner-key-one', name: 'Phone' },
    });
    expect(rename.status).toBe(200);
    const foreignRename = await workerFetch('/passkey/update-passkey', {
      method: 'POST', cookie, body: { id: 'other-owner-key', name: 'Not yours' },
    });
    expect(foreignRename.status).toBeGreaterThanOrEqual(400);
    const foreignKey = await env.DB.prepare('SELECT name FROM passkey WHERE id = ?')
      .bind('other-owner-key').first<{ name: string }>();
    expect(foreignKey?.name).toBe('other-owner-key');

    const foreign = await workerFetch('/passkey/delete-passkey', {
      method: 'POST', cookie, body: { id: 'other-owner-key' },
    });
    expect(foreign.status).toBeGreaterThanOrEqual(400);
    expect(await passkeyCount(other.userId)).toBe(1);

    const spare = await workerFetch('/passkey/delete-passkey', {
      method: 'POST', cookie, body: { id: 'owner-key-one' },
    });
    expect(spare.status).toBe(200);
    expect(await spare.json()).toEqual({ status: true });
    expect(await passkeyCount(owner.userId)).toBe(1);

    const last = await workerFetch('/passkey/delete-passkey', {
      method: 'POST', cookie, body: { id: 'owner-key-two' },
    });
    expect(last.status).toBe(409);
    expect(await last.json()).toMatchObject({ code: 'LAST_PASSKEY_REQUIRED' });
    expect(await passkeyCount(owner.userId)).toBe(1);

    const session = await workerFetch('/get-session', { cookie });
    expect((await session.json() as { user: { id: string } }).user.id).toBe(owner.userId);
  });

  it('keeps at least one passkey when two deletions race', async () => {
    const owner = await seedSyntheticAccount();
    const cookie = await signIn(owner);
    await seedPasskey(owner.userId, 'racing-key-one');
    await seedPasskey(owner.userId, 'racing-key-two');

    const responses = await Promise.all([
      workerFetch('/passkey/delete-passkey', {
        method: 'POST', cookie, body: { id: 'racing-key-one' },
      }),
      workerFetch('/passkey/delete-passkey', {
        method: 'POST', cookie, body: { id: 'racing-key-two' },
      }),
    ]);
    expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
    expect(responses.some((response) => response.status === 409)).toBe(true);
    expect(await passkeyCount(owner.userId)).toBe(1);
  });

  it('requires same-origin fetch metadata for passkey inventory reads', async () => {
    expect((await workerFetch('/passkey/list-user-passkeys', { fetchSite: 'cross-site' })).status).toBe(403);
    expect((await workerFetch('/passkey/list-user-passkeys', {
      origin: 'https://attacker.example',
    })).status).toBe(403);
    expect((await workerFetch('/passkey/list-user-passkeys', {
      fetchSite: null,
    })).status).toBe(403);
    expect((await workerFetch('/passkey/list-user-passkeys')).status).not.toBe(403);
  });

  it('keeps registration closed by default and rejects cross-origin writes', async () => {
    const signup = await workerFetch('/sign-up/email', {
      method: 'POST',
      body: {
        name: 'New Synthetic User',
        email: 'new-synthetic-user@example.test',
        password: 'local-synthetic-password-123',
      },
    });
    expect(signup.status).toBe(403);

    setSignupEnabled(true);
    const crossOrigin = await workerFetch('/sign-up/email', {
      method: 'POST',
      origin: 'https://attacker.example',
      body: {
        name: 'New Synthetic User',
        email: 'cross-origin@example.test',
        password: 'local-synthetic-password-123',
      },
    });
    expect(crossOrigin.status).toBe(403);

    const lookalikeOrigin = await workerFetch('/passkey/verify-authentication', {
      method: 'POST',
      origin: 'http://localhost:9002.evil.test',
      body: {},
    });
    expect(lookalikeOrigin.status).toBe(403);
    const crossOriginRegistration = await workerFetch('/passkey/verify-registration', {
      method: 'POST',
      origin: 'https://attacker.example',
      body: {},
    });
    expect(crossOriginRegistration.status).toBe(403);
    const wrongFetchSite = await workerFetch('/passkey/verify-authentication', {
      method: 'POST',
      fetchSite: 'cross-site',
      body: {},
    });
    expect(wrongFetchSite.status).toBe(403);

    const missingOrigin = await workerFetch('/sign-up/email', {
      method: 'POST',
      origin: null,
      body: {
        name: 'New Synthetic User',
        email: 'missing-origin@example.test',
        password: 'local-synthetic-password-123',
      },
    });
    expect(missingOrigin.status).toBe(403);
  });

  it('signs in the seeded account, resolves its session, and invalidates it on sign-out', async () => {
    const account = await seedSyntheticAccount();
    const denied = await workerFetch('/sign-in/email', {
      method: 'POST',
      body: { email: account.email, password: 'wrong-password' },
    });
    expect(denied.status).toBeGreaterThanOrEqual(400);

    const signin = await workerFetch('/sign-in/email', {
      method: 'POST',
      body: { email: account.email, password: account.password },
    });
    expect(signin.status).toBe(200);
    const setCookie = signin.headers.get('set-cookie');
    expect(setCookie).toContain('better-auth.session_token=');
    expect(setCookie).not.toMatch(/;\s*Domain=/i);
    expect(setCookie).toMatch(/;\s*HttpOnly/i);
    const cookie = setCookie!.split(';', 1)[0]!;

    const sessionResponse = await workerFetch('/get-session', { cookie });
    const session = await sessionResponse.json() as { user: { id: string } };
    expect(session.user.id).toBe(account.userId);

    const signout = await workerFetch('/sign-out', { method: 'POST', cookie });
    expect(signout.status).toBe(200);
    const afterSignout = await workerFetch('/get-session', { cookie });
    expect(await afterSignout.json()).toBeNull();
  });

  it('recovers a verified existing account without changing its canonical ID', async () => {
    const account = await seedSyntheticAccount();
    const initialSignin = await workerFetch('/sign-in/email', {
      method: 'POST',
      body: { email: account.email, password: account.password },
    });
    const initialCookie = initialSignin.headers.get('set-cookie')!.split(';', 1)[0]!;

    const resetRequest = await workerFetch('/request-password-reset', {
      method: 'POST',
      body: { email: account.email, redirectTo: 'http://localhost:9002/reset-password' },
    });
    expect(resetRequest.status).toBe(200);
    const resetEmail = capturedEmails.find((message) => message.kind === 'password-reset');
    expect(resetEmail?.to).toBe(account.email);
    expect(new URL(resetEmail!.url).origin).toBe(env.AUTH_PUBLIC_URL);

    const reset = await workerFetch('/reset-password', {
      method: 'POST',
      body: { token: resetEmail!.token, newPassword: 'recovered-password-456' },
    });
    expect(reset.status).toBe(200);

    const user = await env.DB.prepare('SELECT id, emailVerified FROM user WHERE email = ?')
      .bind(account.email).first<{ id: string; emailVerified: number }>();
    expect(user).toEqual({ id: account.userId, emailVerified: 1 });
    expect(await mappedIdentity(account.userId)).toEqual({
      app_user_id: account.userId,
      provider: 'better-auth',
      provider_subject: account.userId,
    });
    const priorSession = await workerFetch('/get-session', { cookie: initialCookie });
    expect(await priorSession.json()).toBeNull();

    const recoveredSignin = await workerFetch('/sign-in/email', {
      method: 'POST',
      body: { email: account.email, password: 'recovered-password-456' },
    });
    expect(recoveredSignin.status).toBe(200);
    const recoveredCookie = recoveredSignin.headers.get('set-cookie')!.split(';', 1)[0]!;
    const recoveredSession = await workerFetch('/get-session', { cookie: recoveredCookie });
    const session = await recoveredSession.json() as { user: { id: string } };
    expect(session.user.id).toBe(account.userId);
  });

  it('creates a local mapping atomically on explicit test signup and allows retry after failure', async () => {
    const email = 'atomic-retry@example.test';
    setSignupEnabled(true);
    const beforeUsers = await env.DB.prepare('SELECT count(*) AS count FROM app_users')
      .first<{ count: number }>();
    const beforeIdentities = await env.DB.prepare('SELECT count(*) AS count FROM auth_identities')
      .first<{ count: number }>();
    await env.DB.prepare(`
      CREATE TRIGGER simulate_identity_failure
      BEFORE INSERT ON auth_identities
      BEGIN SELECT RAISE(ABORT, 'SIMULATED_IDENTITY_INSERT_FAILURE'); END
    `).run();

    const failed = await workerFetch('/sign-up/email', {
      method: 'POST',
      body: { name: 'Atomic Retry', email, password: 'local-synthetic-password-123' },
    });
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect(await env.DB.prepare('SELECT id FROM user WHERE email = ?').bind(email).first()).toBeNull();
    expect((await env.DB.prepare('SELECT count(*) AS count FROM app_users').first<{ count: number }>())?.count)
      .toBe(beforeUsers?.count);
    expect((await env.DB.prepare('SELECT count(*) AS count FROM auth_identities').first<{ count: number }>())?.count)
      .toBe(beforeIdentities?.count);
    await env.DB.prepare('DROP TRIGGER simulate_identity_failure').run();

    const retry = await workerFetch('/sign-up/email', {
      method: 'POST',
      body: { name: 'Atomic Retry', email, password: 'local-synthetic-password-123' },
    });
    expect(retry.status).toBe(200);
    const user = await env.DB.prepare('SELECT id FROM user WHERE email = ?').bind(email).first<{ id: string }>();
    expect(user?.id).toBeTruthy();
    const createdUser = await env.DB.prepare('SELECT emailVerified FROM user WHERE id = ?')
      .bind(user!.id).first<{ emailVerified: number }>();
    expect(createdUser?.emailVerified).toBe(0);
    expect(await mappedIdentity(user!.id)).toEqual({
      app_user_id: user!.id,
      provider: 'better-auth',
      provider_subject: user!.id,
    });
    const unverifiedSignin = await workerFetch('/sign-in/email', {
      method: 'POST',
      body: { email, password: 'local-synthetic-password-123' },
    });
    expect(unverifiedSignin.status).toBe(403);

    const verificationEmail = capturedEmails.find((message) => message.kind === 'verification');
    expect(verificationEmail?.to).toBe(email);
    const verificationResponse = await worker.fetch(
      new Request(verificationEmail!.url, { redirect: 'manual' }),
    );
    expect(verificationResponse.status).toBe(302);
    const verifiedSignin = await workerFetch('/sign-in/email', {
      method: 'POST',
      body: { email, password: 'local-synthetic-password-123' },
    });
    expect(verifiedSignin.status).toBe(200);
  });

  it('rejects an existing identity linked to a different canonical account', async () => {
    const conflictingId = 'synthetic-conflicting-user';
    const ownerId = 'synthetic-existing-owner';
    const now = Date.now();
    await env.DB.prepare('INSERT INTO app_users (id, created_at, updated_at) VALUES (?, ?, ?)')
      .bind(ownerId, now, now).run();
    await env.DB.prepare(
      'INSERT INTO auth_identities (id, app_user_id, provider, provider_subject, created_at) VALUES (?, ?, ?, ?, ?)',
    ).bind('conflicting-identity', ownerId, 'better-auth', conflictingId, now).run();

    let error: unknown;
    try {
      await env.DB.prepare(
        'INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt) VALUES (?, ?, ?, 1, NULL, ?, ?)',
      ).bind(conflictingId, 'Conflict', 'conflict@example.test', now, now).run();
    } catch (caught) {
      error = caught;
    }
    expect(String(error)).toContain('BETTER_AUTH_IDENTITY_CONFLICT');
    expect(await env.DB.prepare('SELECT id FROM user WHERE id = ?').bind(conflictingId).first()).toBeNull();
  });

  it('keeps the Keiko exchange disabled by default and the MatPort app token unchanged', async () => {
    const account = await seedSyntheticAccount();
    const signin = await workerFetch('/sign-in/email', {
      method: 'POST',
      body: { email: account.email, password: account.password },
    });
    const cookie = signin.headers.get('set-cookie')!.split(';', 1)[0]!;

    const unauthorized = await workerFetch('/token');
    expect(unauthorized.status).toBeGreaterThanOrEqual(400);
    const tokenResponse = await workerFetch('/token', { cookie });
    expect(tokenResponse.status).toBe(200);
    const { token } = await tokenResponse.json() as { token: string };
    const jwksResponse = await workerFetch('/jwks');
    const jwks = await jwksResponse.json() as { keys: JsonWebKey[] };
    const verified = await jwtVerify(token, createLocalJWKSet(jwks), {
      algorithms: ['EdDSA'],
      issuer: env.AUTH_ISSUER,
      audience: 'matmetrics-api',
    });
    expect(verified.payload.sub).toBe(account.userId);
    expect(verified.payload.appUserId).toBe(account.userId);
    expect(verified.payload.exp! - verified.payload.iat!).toBe(900);
    expect(verified.payload.aud).toBe('matmetrics-api');

    const keikoEndpoint = await workerFetch('/__internal/keiko-token', {
      method: 'POST',
      cookie,
      body: { expectedUserId: account.userId, scopes: ['sessions:read'] },
    });
    expect(keikoEndpoint.status).toBe(404);
    expect(await keikoEndpoint.text()).not.toContain('"token"');
  });

  it('issues only a five-minute sessions:read Keiko token after an authenticated local exchange', async () => {
    const account = await seedSyntheticAccount(
      'synthetic-keiko-exchange-user',
      'keiko-rehearsal@example.test',
    );
    const cookie = await signIn(account);
    const appTokenResponse = await workerFetch('/token', { cookie });
    expect(appTokenResponse.status).toBe(200);
    const { token: appToken } = await appTokenResponse.json() as { token: string };

    setKeikoExchangeEnabled(true);
    const exchange = () => workerFetch('/__internal/keiko-token', {
      method: 'POST',
      cookie,
      authorization: `Bearer ${appToken}`,
      body: { expectedUserId: account.userId, scopes: ['sessions:read'] },
    });
    const response = await exchange();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.has('set-cookie')).toBe(false);
    const envelope = await response.json() as {
      token: string;
      expiresAt: number;
      scopes: string[];
    };
    expect(envelope.scopes).toEqual(['sessions:read']);
    const jwksResponse = await workerFetch('/jwks');
    const jwks = await jwksResponse.json() as { keys: JsonWebKey[] };
    const verified = await jwtVerify(envelope.token, createLocalJWKSet(jwks), {
      algorithms: ['EdDSA'],
      issuer: env.AUTH_ISSUER,
      audience: 'keiko-dojo-api',
      maxTokenAge: '5m',
    });
    expect(verified.payload.sub).toBe(account.userId);
    expect(verified.payload.appUserId).toBe(account.userId);
    expect(verified.payload.scope).toBe('sessions:read');
    expect(verified.payload.exp! - verified.payload.iat!).toBe(300);
    expect(envelope.expiresAt).toBe(verified.payload.exp);

    const crossSiteBrowserAttempt = await workerFetch('/__internal/keiko-token', {
      method: 'POST',
      cookie,
      authorization: `Bearer ${appToken}`,
      origin: 'https://untrusted.example.test',
      fetchSite: 'cross-site',
      body: { expectedUserId: account.userId, scopes: ['sessions:read'] },
    });
    expect(crossSiteBrowserAttempt.status).toBe(403);
    expect(crossSiteBrowserAttempt.headers.get('access-control-allow-origin')).toBeNull();
    expect(await crossSiteBrowserAttempt.text()).not.toContain('"token"');

    const mismatchedIdentity = await workerFetch('/__internal/keiko-token', {
      method: 'POST',
      cookie,
      authorization: `Bearer ${appToken}`,
      body: { expectedUserId: 'different-synthetic-user', scopes: ['sessions:read'] },
    });
    expect(mismatchedIdentity.status).toBe(403);
    expect(await mismatchedIdentity.text()).not.toContain('"token"');

    const broaderScope = await workerFetch('/__internal/keiko-token', {
      method: 'POST',
      cookie,
      authorization: `Bearer ${appToken}`,
      body: { expectedUserId: account.userId, scopes: ['sessions:read', 'sessions:write'] },
    });
    expect(broaderScope.status).toBe(400);
    expect(await broaderScope.text()).not.toContain('"token"');
  });

  it('never enables the Keiko exchange outside development, even when explicitly requested', async () => {
    const previewOrigin = 'https://preview.matport.example.test';
    const previewWorker = createWorker({
      ...env,
      ENVIRONMENT: 'development',
      AUTH_PUBLIC_URL: previewOrigin,
      AUTH_FRONTEND_ORIGIN: previewOrigin,
      AUTH_RP_ID: 'example.test',
      AUTH_ISSUER: previewOrigin,
      AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED: 'true',
    } as AuthEnvironment, emailAdapter);
    const previewResponse = await previewWorker.fetch(new Request(
      previewOrigin + '/__internal/keiko-token',
      {
        method: 'POST',
        headers: {
          origin: previewOrigin,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ expectedUserId: 'synthetic-user', scopes: ['sessions:read'] }),
      },
    ));
    expect(previewResponse.status).toBe(404);
    expect(await previewResponse.text()).not.toContain('"token"');

    const remoteIssuerWorker = createWorker({
      ...env,
      ENVIRONMENT: 'development',
      AUTH_ISSUER: 'https://old-issuer.example.test',
      AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED: 'true',
    } as AuthEnvironment, emailAdapter);
    const remoteIssuerResponse = await remoteIssuerWorker.fetch(request('/__internal/keiko-token', {
      method: 'POST',
      body: { expectedUserId: 'synthetic-user', scopes: ['sessions:read'] },
    }));
    expect(remoteIssuerResponse.status).toBe(404);
    expect(await remoteIssuerResponse.text()).not.toContain('"token"');

    const productionWorker = createWorker({
      ...env,
      ENVIRONMENT: 'production',
      AUTH_PUBLIC_URL: 'https://matport.example.test',
      AUTH_FRONTEND_ORIGIN: 'https://matmetrics.example.test',
      AUTH_RP_ID: 'example.test',
      AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED: 'true',
    } as AuthEnvironment, emailAdapter);
    const response = await productionWorker.fetch(new Request(
      'https://matport.example.test/__internal/keiko-token',
      { method: 'POST' },
    ));
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('"token"');
  });
});
