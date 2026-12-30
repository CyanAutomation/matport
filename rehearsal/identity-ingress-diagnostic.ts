import { pilotHealthResponse, type PilotConfiguration } from './pilot-worker';

type DiagnosticEnvironment = Partial<PilotConfiguration> & {
  IDENTITY_PROBE_ONLY: string;
  ACCESS_AUD: string;
  IDENTITY_PROBE_HEALTH_ENABLED?: string;
  DB?: unknown;
};
type AccessContext = { access?: { aud: string } };
type Stage = 'ready' | 'health';
type ErrorKind = 'type_error' | 'range_error' | 'error' | 'unknown';

function errorKind(error: unknown): ErrorKind {
  if (error instanceof TypeError) return 'type_error';
  if (error instanceof RangeError) return 'range_error';
  if (error instanceof Error) return 'error';
  return 'unknown';
}

function rayId(request: Request): string | null {
  const ray = request.headers.get('cf-ray');
  return ray && /^[a-f0-9]{16}(?:-[A-Z]+)?$/i.test(ray) ? ray.split('-')[0]!.toLowerCase() : null;
}

function withMarkers(response: Response, stage: string, probe: string): Response {
  const headers = new Headers(response.headers);
  headers.set('cache-control', 'no-store');
  headers.set('x-matport-probe-stage', stage);
  headers.set('x-matport-probe-id', probe);
  return new Response(response.body, { status: response.status, headers });
}

function parseProbe(request: Request, environment: DiagnosticEnvironment): { stage: Stage; probe: string } | null {
  const url = new URL(request.url);
  const probe = url.searchParams.get('probe') ?? '';
  const stage: Stage | null = url.pathname === '/__identity_probe_ready' ? 'ready'
    : url.pathname === '/healthz' && environment.IDENTITY_PROBE_HEALTH_ENABLED === 'true' ? 'health' : null;
  if (request.method !== 'GET' || !stage || url.searchParams.size !== 1 || !/^[a-f0-9]{32}$/.test(probe)) return null;
  if (environment.IDENTITY_PROBE_ONLY !== 'true' || environment.DB !== undefined) return null;
  return { stage, probe };
}

function accessEvidence(request: Request, environment: DiagnosticEnvironment, context?: AccessContext) {
  return {
    assertion: request.headers.has('cf-access-jwt-assertion'),
    access: Boolean(environment.ACCESS_AUD && context?.access?.aud === environment.ACCESS_AUD),
  };
}

// This entry point is for an isolated Access-protected Worker only. The health
// branch retains the previous probe's dependency bundle for offline comparison.
export function createIdentityIngressDiagnostic(handlers: {
  ready?: (probe: string) => Response | Promise<Response>;
  health?: typeof pilotHealthResponse;
} = {}) {
  return {
    async fetch(request: Request, environment: DiagnosticEnvironment, context?: AccessContext): Promise<Response> {
      const parsed = parseProbe(request, environment);
      if (!parsed) return new Response(null, { status: 404 });
      const { stage, probe } = parsed;
      const ray = rayId(request);
      try {
        const { access, assertion } = accessEvidence(request, environment, context);
        console.log(JSON.stringify({ event: 'identity_probe_entry', probe, ray, stage, access, assertion }));
        if (!access || !assertion) return withMarkers(new Response(null, { status: 403 }), 'access-unverified', probe);
        const response = stage === 'ready'
          ? await (handlers.ready ?? ((id) => Response.json({ ready: true, probe: id })))(probe)
          : (handlers.health ?? pilotHealthResponse)(request, environment as PilotConfiguration);
        console.log(JSON.stringify({ event: 'identity_probe_result', probe, ray, stage, status: response.status, access, assertion }));
        return withMarkers(response, stage === 'ready' ? 'tail-ready' : 'health-result', probe);
      } catch (error) {
        // Never log the exception, message, stack, request, environment or headers.
        console.log(JSON.stringify({ event: 'identity_probe_exception', probe, ray, stage, kind: errorKind(error) }));
        return withMarkers(Response.json({ error: 'diagnostic_failed' }, { status: 500 }), 'diagnostic-failed', probe);
      }
    },
  };
}

export default createIdentityIngressDiagnostic();
