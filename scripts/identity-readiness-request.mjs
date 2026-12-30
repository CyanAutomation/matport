import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';

const workerPattern = /^matport-gate-identity-\d{8}-\d{4}$/;
const probePattern = /^[a-f0-9]{32}$/;
const stages = new Set(['tail-ready', 'access-unverified', 'diagnostic-failed']);

export function buildReadinessConfig(worker, probe, token) {
  if (!workerPattern.test(worker ?? '') || !probePattern.test(probe ?? '') ||
      ![token?.client_id, token?.client_secret].every(v => typeof v === 'string' && /^[A-Za-z0-9_.-]{16,256}$/.test(v))) {
    throw new Error('Invalid readiness configuration');
  }
  return [`url = "https://${worker}.scheimann.workers.dev/__identity_probe_ready?probe=${probe}"`,
    `header = "CF-Access-Client-Id: ${token.client_id}"`,
    `header = "CF-Access-Client-Secret: ${token.client_secret}"`].join('\n') + '\n';
}

function responseHeaders(raw) {
  const match = /^HTTP\/[\d.]+\s+(\d{3})[^\r\n]*\r?\n([\s\S]*?)\r?\n\r?\n([\s\S]*)$/.exec(raw);
  if (!match) return null;
  const headers = new Map();
  for (const line of match[2].split(/\r?\n/)) {
    const index = line.indexOf(':');
    if (index < 1) continue;
    const key = line.slice(0, index).toLowerCase();
    headers.set(key, headers.has(key) ? '' : line.slice(index + 1).trim());
  }
  return { status: Number(match[1]), headers, body: match[3] };
}

export function summarizeReadiness(raw, probe) {
  const response = responseHeaders(raw);
  if (!response || !probePattern.test(probe ?? '')) return { status: null, ray: null, stage: null, verified: false };
  const { headers, status } = response;
  const ray = /^([a-f0-9]{16})(?:-[A-Z]+)?$/i.exec(headers.get('cf-ray') ?? '')?.[1]?.toLowerCase() ?? null;
  const marker = headers.get('x-matport-probe-stage');
  const stage = stages.has(marker) ? marker : null;
  const verified = status === 200 && !!ray && stage === 'tail-ready' && matchesReadyBody(response, probe);
  return { status, ray, stage, verified };
}

function matchesReadyBody({ headers, body }, probe) {
  if (headers.get('x-matport-probe-id') !== probe || !/^application\/json\b/i.test(headers.get('content-type') ?? '')) return false;
  try {
    const parsed = JSON.parse(body);
    return parsed?.ready === true && parsed?.probe === probe;
  } catch { return false; }
}

async function readOperatorToken(file) {
  const stat = await lstat(file);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()) throw new Error('Unsafe credential file');
  return JSON.parse(await readFile(file, 'utf8'));
}

async function main() {
  const [worker, file, ...extra] = process.argv.slice(2);
  if (!workerPattern.test(worker ?? '') || !file || extra.length) throw new Error('Invalid arguments');
  const token = await readOperatorToken(file);
  const probe = randomBytes(16).toString('hex');
  // Exactly one request, no redirects or retries. Credentials never enter argv.
  const result = spawnSync('curl', ['-q', '--silent', '--show-error', '--max-time', '15', '--no-location',
    '--suppress-connect-headers', '--include', '--config', '-'], {
    input: buildReadinessConfig(worker, probe, token), encoding: 'utf8', maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error('Transport failed');
  const summary = summarizeReadiness(result.stdout, probe);
  console.log(JSON.stringify({ probe, ...summary }));
  if (!summary.verified) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch(() => { console.error('Readiness diagnostic failed safely.'); process.exitCode = 1; });
}
