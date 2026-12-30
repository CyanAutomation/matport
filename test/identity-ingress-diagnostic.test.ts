import { afterEach, describe, expect, it, vi } from 'vitest';
import diagnostic, { createIdentityIngressDiagnostic } from '../rehearsal/identity-ingress-diagnostic';

const origin = 'https://matport-gate-identity-20261230-1540.scheimann.workers.dev';
const probe = 'a'.repeat(32);
const ray = '0123456789abcdef';
const env = { IDENTITY_PROBE_ONLY: 'true', ACCESS_AUD: 'synthetic-audience' };
const context = { access: { aud: 'synthetic-audience' } };
function request() {
  return new Request(`${origin}/__identity_probe_ready?probe=${probe}`, {
    headers: { 'cf-ray': `${ray}-MAD`, 'cf-access-jwt-assertion': 'sensitive-assertion' },
  });
}
afterEach(() => vi.restoreAllMocks());

describe('isolated readiness diagnostics', () => {
  it('returns a correlated readiness result only for verified Access context', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const worker = diagnostic;
    const response = await worker.fetch(request(), env, context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ready: true, probe });
    expect((await worker.fetch(request(), env, {})).status).toBe(403);
    expect(log.mock.calls.map(([s]) => JSON.parse(String(s)))).toContainEqual({
      event: 'identity_probe_result', probe, ray, stage: 'ready', status: 200, access: true, assertion: true,
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive-assertion');
  });

  it('returns and logs only fixed fields for thrown errors, including message and stack secrets', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const worker = createIdentityIngressDiagnostic({ ready: () => { throw new TypeError('secret-token-and-url'); } });
    const response = await worker.fetch(request(), env, context);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'diagnostic_failed' });
    const events = log.mock.calls.map(([s]) => JSON.parse(String(s)));
    expect(events).toContainEqual({ event: 'identity_probe_exception', probe, ray, stage: 'ready', kind: 'type_error' });
    expect(JSON.stringify(events)).not.toContain('secret-token-and-url');
    expect(JSON.stringify(events)).not.toContain('sensitive-assertion');
  });

  it('does not call the handler for unverified or non-readiness requests', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const ready = vi.fn(() => Response.json({ ready: true, probe }));
    const worker = createIdentityIngressDiagnostic({ ready });
    expect((await worker.fetch(request(), env, {})).status).toBe(403);
    expect((await worker.fetch(new Request(`${origin}/healthz?probe=${probe}`), env, context)).status).toBe(404);
    expect((await worker.fetch(request(), { ...env, IDENTITY_PROBE_ONLY: 'false' }, context)).status).toBe(404);
    expect(ready).not.toHaveBeenCalled();
  });
});
