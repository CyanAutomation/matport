// Isolated, synthetic ingress check. No database or application routes are available.
const hostPattern = /^matport-gate-identity-\d{8}-\d{4}\.scheimann\.workers\.dev$/;
const probePattern = /^[a-f0-9]{32}$/;
const audiencePattern = /^[a-f0-9]{64}$/;

function safeRay(request) {
  return /^([a-f0-9]{16})(?:-[A-Z]+)?$/i.exec(request.headers.get('cf-ray') ?? '')?.[1]?.toLowerCase() ?? null;
}

function allowedEnvironment(env, now) {
  const remaining = Date.parse(env.PROBE_EXPIRES_AT) - now;
  return env.ENVIRONMENT === 'pilot' && env.IDENTITY_PROBE_ONLY === 'true' && env.DB === undefined &&
    hostPattern.test(env.PROBE_HOST ?? '') && audiencePattern.test(env.ACCESS_AUD ?? '') &&
    remaining > 0 && remaining <= 30 * 60 * 1000;
}

function allowedRequest(request, env, now) {
  const url = new URL(request.url);
  const probe = url.searchParams.get('probe') ?? '';
  if (!allowedEnvironment(env, now) || request.method !== 'GET' || url.protocol !== 'https:' ||
      url.host !== env.PROBE_HOST || url.pathname !== '/__identity_probe_ready' ||
      url.searchParams.size !== 1 || !probePattern.test(probe)) return null;
  return probe;
}

function accessReason(request, env, context) {
  if (!context?.access) return 'missing_context';
  if (context.access.aud !== env.ACCESS_AUD) return 'audience_mismatch';
  if (!request.headers.has('cf-access-jwt-assertion')) return 'missing_assertion';
  return 'verified';
}

function errorCategory(error) {
  if (error instanceof TypeError) return 'type_error';
  if (error instanceof RangeError) return 'range_error';
  if (error instanceof Error) return 'error';
  return 'unknown';
}

function marked(response, stage, probe) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries({
    'cache-control': 'no-store', 'x-matport-probe-stage': stage, 'x-matport-probe-id': probe,
  })) headers.set(name, value);
  return new Response(response.body, { status: response.status, headers });
}

export function createIngressOnlyWorker({ now = Date.now, log = value => console.log(JSON.stringify(value)),
  respond = probe => Response.json({ ready: true, probe }) } = {}) {
  return {
    async fetch(request, env, context) {
      const probe = allowedRequest(request, env, now());
      if (!probe) return new Response(null, { status: 404 });
      const common = { probe, ray: safeRay(request), stage: 'ready' };
      const reason = accessReason(request, env, context);
      log({ event: 'identity_ingress_entry', ...common, reason });
      if (reason !== 'verified') {
        log({ event: 'identity_ingress_result', ...common, status: 403, reason });
        return marked(new Response(null, { status: 403 }), 'access-unverified', probe);
      }
      try {
        const response = await respond(probe);
        log({ event: 'identity_ingress_result', ...common, status: response.status, reason });
        return marked(response, 'tail-ready', probe);
      } catch (error) {
        log({ event: 'identity_ingress_exception', ...common, reason: errorCategory(error) });
        return marked(Response.json({ error: 'diagnostic_failed' }, { status: 500 }), 'diagnostic-failed', probe);
      }
    },
  };
}

export default createIngressOnlyWorker();
