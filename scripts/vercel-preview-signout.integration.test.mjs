import assert from 'node:assert/strict';
import test from 'node:test';
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { endSyntheticSession } from './vercel-preview-rehearsal.mjs';

test('synthetic sign-out revokes a real Better Auth session locally', async () => {
  const origin = 'https://matport-gate-20261229-0745-app123-cyanautomations-projects.vercel.app';
  const auth = betterAuth({
    baseURL: origin,
    secret: 'synthetic-local-test-secret-at-least-32-characters',
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    emailAndPassword: { enabled: true },
    telemetry: { enabled: false },
  });
  const signup = await auth.handler(new Request(origin + '/api/auth/sign-up/email', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Synthetic', email: 'synthetic-pilot@example.test', password: 'synthetic-password-123' }),
  }));
  assert.equal(signup.status, 200);
  const cookie = signup.headers.getSetCookie().find((value) => value.includes('better-auth.session_token='))?.split(';')[0];
  assert.ok(cookie);
  const getSession = () => auth.handler(new Request(origin + '/api/auth/get-session', { headers: { cookie } }));
  assert.ok((await (await getSession()).json())?.user?.id);

  await endSyntheticSession({
    origin, cookie, common: { origin, 'sec-fetch-site': 'same-origin' },
    fetchImpl: (url, init) => auth.handler(new Request(url, init)),
  });
  assert.equal(await (await getSession()).json(), null);
});
