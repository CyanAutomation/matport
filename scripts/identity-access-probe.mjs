import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ORIGIN = 'https://matport-gate-identity-20261224.scheimann.workers.dev';

export function buildCurlConfig(probe, token) {
  if (!/^[a-f0-9]{32}$/.test(probe)) throw new Error('Invalid probe identifier');
  const lines = [`url = "${ORIGIN}/healthz?probe=${probe}"`];
  if (token) {
    if (![token.client_id, token.client_secret].every(value =>
      typeof value === 'string' && /^[A-Za-z0-9_.-]{16,256}$/.test(value))) {
      throw new Error('Invalid operator credential');
    }
    lines.push(`header = "CF-Access-Client-Id: ${token.client_id}"`,
      `header = "CF-Access-Client-Secret: ${token.client_secret}"`);
  }
  return lines.join('\n') + '\n';
}

export function summarizeResponse(raw) {
  // curl includes headers in the captured output. Never return their values
  // except the Cloudflare Ray ID, which is needed for log correlation.
  const match = /^HTTP\/[\d.]+\s+(\d{3})[^\r\n]*\r?\n([\s\S]*?)\r?\n\r?\n([\s\S]*)$/.exec(raw);
  if (!match) return { status: null, kind: 'unclassified', ray: null, healthy: false };
  const headers = match[2];
  const ray = /^cf-ray:\s*([a-f0-9]{16})(?:-[A-Z]+)?\s*$/im.exec(headers)?.[1] ?? null;
  const kind = /^content-type:\s*application\/json\b/im.test(headers) ? 'json'
    : /^content-type:\s*text\/html\b/im.test(headers) ? 'html' : 'other';
  const healthy = kind === 'json' && isHealthyJson(match[3]);
  return { status: Number(match[1]), kind, ray, healthy };
}

function isHealthyJson(body) {
  try { return JSON.parse(body).ok === true; } catch { return false; }
}

function probe(token) {
  const id = randomBytes(16).toString('hex');
  const result = spawnSync('curl', [
    '-q', '--silent', '--show-error', '--max-time', '15', '--no-location',
    '--suppress-connect-headers', '--include', '--config', '-',
  ], { input: buildCurlConfig(id, token), encoding: 'utf8', maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error('Probe transport failed');
  return { probe: id, ...summarizeResponse(result.stdout) };
}

async function main() {
  if (process.argv.length !== 3) throw new Error('Expected a private operator credential file');
  const token = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const anonymous = probe();
  if (anonymous.status !== 403) {
    console.log(JSON.stringify({ anonymous, passed: false }));
    process.exitCode = 1;
    return;
  }
  const authenticated = probe(token);
  const passed = authenticated.status === 200 && authenticated.healthy && !!authenticated.ray;
  console.log(JSON.stringify({ anonymous, authenticated, passed }));
  if (!passed) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(() => { console.error('Identity probe failed safely.'); process.exitCode = 1; });
}
