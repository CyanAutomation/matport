import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { readPrivateJson } from './identity-credential-file.mjs';
import { buildReadinessConfig } from './identity-readiness-request.mjs';

const workerPattern = /^matport-gate-identity-\d{8}-\d{4}$/;
const probePattern = /^[a-f0-9]{32}$/;
const stages = new Set(['tail-ready', 'access-unverified', 'diagnostic-failed']);

export function buildIngressConfig(worker, probe, token) {
  if (!workerPattern.test(worker ?? '') || !probePattern.test(probe ?? '')) throw new Error('Invalid ingress configuration');
  if (token !== undefined) return buildReadinessConfig(worker, probe, token);
  return 'url = "https://' + worker + '.scheimann.workers.dev/__identity_probe_ready?probe=' + probe + '"\n';
}

function parseHeaders(raw) {
  const match = /^HTTP\/[\d.]+\s+(\d{3})[^\r\n]*\r?\n([\s\S]*?)\r?\n\r?\n([\s\S]*)$/.exec(raw);
  if (!match) return null;
  const headers = new Map();
  for (const line of match[2].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i < 1) continue;
    const key = line.slice(0, i).toLowerCase();
    headers.set(key, headers.has(key) ? '' : line.slice(i + 1).trim());
  }
  return { status: Number(match[1]), headers, body: match[3] };
}

function readyBody(response, probe) {
  if (!/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) return false;
  try {
    const body = JSON.parse(response.body);
    return body?.ready === true && body?.probe === probe;
  } catch { return false; }
}

function markedOutcome(status, stage) {
  if (status === 403 && stage === 'access-unverified') return 'access_unverified';
  if (status === 500 && stage === 'diagnostic-failed') return 'diagnostic_failed';
  return null;
}

function ingressOutcome(response, probe, ray, stage) {
  const { status, headers } = response;
  if (!stage && [401, 403].includes(status)) return 'unmarked_denial';
  if (headers.get('x-matport-probe-id') !== probe) return 'unexpected_response';
  const failure = markedOutcome(status, stage);
  if (failure) return failure;
  if (status === 200 && stage === 'tail-ready' && ray && readyBody(response, probe)) return 'ready';
  return 'unexpected_response';
}

export function summarizeIngress(raw, probe) {
  const empty = { status: null, ray: null, stage: null, outcome: 'invalid_response' };
  if (typeof raw !== 'string' || raw.length > 65536 || !probePattern.test(probe ?? '')) return empty;
  const response = parseHeaders(raw);
  if (!response) return empty;
  const ray = /^([a-f0-9]{16})(?:-[A-Z]+)?$/i.exec(response.headers.get('cf-ray') ?? '')?.[1]?.toLowerCase() ?? null;
  const marker = response.headers.get('x-matport-probe-stage');
  const stage = stages.has(marker) ? marker : null;
  return { status: response.status, ray, stage, outcome: ingressOutcome(response, probe, ray, stage) };
}

function validArguments(worker, credential, extra) {
  return workerPattern.test(worker ?? '') && Boolean(credential) && extra.length === 0;
}

async function main() {
  const [worker, credential, ...extra] = process.argv.slice(2);
  if (!validArguments(worker, credential, extra)) throw new Error('Invalid arguments');
  const token = credential === '--anonymous' ? undefined : await readPrivateJson(credential);
  const probe = randomBytes(16).toString('hex');
  const result = spawnSync('curl', ['-q', '--silent', '--show-error', '--max-time', '15', '--max-filesize', '65536',
    '--proto', '=https', '--no-location', '--suppress-connect-headers', '--include', '--config', '-'], {
    input: buildIngressConfig(worker, probe, token), encoding: 'utf8', maxBuffer: 131072,
  });
  const summary = result.error || result.status !== 0
    ? { status: null, ray: null, stage: null, outcome: 'transport_error' }
    : summarizeIngress(result.stdout, probe);
  console.log(JSON.stringify({ probe, ...summary }));
  if (summary.outcome !== (token === undefined ? 'unmarked_denial' : 'ready')) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(() => { console.error('Ingress diagnostic failed safely.'); process.exitCode = 1; });
}
