import pilot from './pilot-worker';
import type { AuthEnvironment } from '../src/auth';

type ProbeEnvironment = Omit<AuthEnvironment, 'DB'> & {
  DB?: AuthEnvironment['DB'];
  IDENTITY_PROBE_ONLY: string;
};

function probeRay(request: Request): string | null {
  const ray = request.headers.get('cf-ray');
  return ray && /^[a-f0-9]{16}(?:-[A-Z]+)?$/i.test(ray) ? ray.split('-')[0]! : null;
}

function isProbeRequest(request: Request): boolean {
  const url = new URL(request.url);
  const probe = url.searchParams.get('probe') ?? '';
  return request.method === 'GET' && url.pathname === '/healthz' &&
    url.searchParams.size === 1 && /^[a-f0-9]{32}$/.test(probe);
}

function permitsRequest(environment: ProbeEnvironment, diagnostic: boolean): boolean {
  if (environment.IDENTITY_PROBE_ONLY === 'true') return diagnostic;
  if (environment.IDENTITY_PROBE_ONLY === 'false') return Boolean(environment.DB);
  return false;
}

// Use only on the isolated identity Worker, behind its exact Access application.
// The initial version has no D1 binding and permits only a synthetic health probe.
export default {
  async fetch(request: Request, environment: ProbeEnvironment) {
    const diagnostic = isProbeRequest(request);
    if (!permitsRequest(environment, diagnostic)) {
      return new Response(null, { status: 404 });
    }
    const probe = diagnostic ? new URL(request.url).searchParams.get('probe') : null;
    if (diagnostic) {
      console.log(JSON.stringify({
        event: 'identity_probe_entry', probe, ray: probeRay(request),
        access: request.headers.has('cf-access-jwt-assertion'),
      }));
    }
    // The health-only path never queries D1. Activation requires the binding.
    const response = await pilot.fetch(request, environment as AuthEnvironment);
    if (diagnostic) {
      console.log(JSON.stringify({ event: 'identity_probe_result', probe, status: response.status, ray: probeRay(request) }));
    }
    return response;
  },
};
