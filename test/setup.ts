import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { beforeEach, vi } from 'vitest';

beforeEach(async () => {
  vi.stubGlobal('fetch', async () => {
    throw new Error('Unexpected outbound network request in local auth tests');
  });
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await applyD1Migrations(env.DB, env.TEST_IDENTITY_MIGRATIONS);
  await env.DB.prepare('DELETE FROM session').run();
  await env.DB.prepare('DELETE FROM passkey').run();
  await env.DB.prepare('DELETE FROM account').run();
  await env.DB.prepare('DELETE FROM verification').run();
  await env.DB.prepare('DELETE FROM user').run();
  await env.DB.prepare('DELETE FROM jwks').run();
  await env.DB.prepare('DELETE FROM auth_identities').run();
  await env.DB.prepare('DELETE FROM app_users').run();
});
