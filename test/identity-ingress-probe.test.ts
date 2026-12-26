import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ingress from '../rehearsal/identity-ingress-probe';

const origin = 'https://matport-gate-identity-20261224.scheimann.workers.dev';
const probe = 'a'.repeat(32);
// The first ingress version deliberately has no D1 binding.
const environment = {
  ENVIRONMENT: 'pilot',
  AUTH_PUBLIC_URL: origin,
  AUTH_FRONTEND_ORIGIN: 'https://matport-gate-rehearsal-20261224.vercel.app',
  AUTH_RP_ID: 'matport-gate-rehearsal-20261224.vercel.app',
  AUTH_ISSUER: origin,
  AUTH_AUDIENCE: 'matmetrics-api',
  AUTH_SIGNUP_ENABLED: 'true',
  AUTH_PASSKEY_ENROLMENT_ENABLED: 'false',
  AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED: 'true',
  AUTH_PILOT_EMAIL: 'synthetic-pilot@example.test',
  AUTH_PILOT_CANONICAL_ID: 'synthetic-test-id',
  AUTH_PILOT_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString(),
  PILOT_INBOX_TOKEN: 'a'.repeat(32),
  PILOT_INBOX_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString(),
  BETTER_AUTH_SECRET: 'synthetic-test-secret-0123456789abcdef',
  IDENTITY_PROBE_ONLY: 'true',
} satisfies Parameters<typeof ingress.fetch>[1];

afterEach(() => vi.restoreAllMocks());

describe('isolated identity ingress probe', () => {
  it('runs the real health handler without a D1 binding and logs only correlation metadata', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const request = new Request(`${origin}/healthz?probe=${probe}`, {
      headers: { 'cf-ray': '0123456789abcdef-MAD', 'cf-access-jwt-assertion': 'private-assertion' },
    });
    const withoutDatabaseAccess = Object.defineProperty({ ...environment }, 'DB', {
      get() { throw new Error('The probe must not access D1'); },
    });
    const response = await ingress.fetch(request, withoutDatabaseAccess);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(log.mock.calls.map(([message]) => JSON.parse(String(message)))).toEqual([
      { event: 'identity_probe_entry', probe, ray: '0123456789abcdef', access: true },
      { event: 'identity_probe_result', probe, status: 200, ray: '0123456789abcdef' },
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-assertion');
  });

  it('rejects non-probe traffic and unconfigured modes without logging', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect((await ingress.fetch(new Request(`${origin}/api/auth/get-session`), environment)).status).toBe(404);
    expect((await ingress.fetch(new Request(`${origin}/healthz?probe=invalid`), environment)).status).toBe(404);
    expect((await ingress.fetch(new Request(`${origin}/healthz?probe=${probe}`), {
      ...environment, IDENTITY_PROBE_ONLY: '',
    })).status).toBe(404);
    expect((await ingress.fetch(new Request(`${origin}/healthz?probe=${probe}`), {
      ...environment, IDENTITY_PROBE_ONLY: 'false',
    })).status).toBe(404);
    expect(log).not.toHaveBeenCalled();
  });

  it('requires a real binding before forwarding activated requests', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const request = new Request(`${origin}/healthz?probe=${probe}`);
    const response = await ingress.fetch(request, { ...environment, IDENTITY_PROBE_ONLY: 'false', DB: env.DB });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('rejects invalid pilot configuration even for health probes', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const response = await ingress.fetch(new Request(`${origin}/healthz?probe=${probe}`), {
      ...environment, PILOT_INBOX_EXPIRES_AT: 'invalid',
    });
    expect(response.status).toBe(404);
  });
});
