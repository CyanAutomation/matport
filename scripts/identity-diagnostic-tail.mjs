import { createInterface } from 'node:readline';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const workerPattern = /^matport-gate-identity-\d{8}-\d{4}$/;
const probePattern = /^[a-f0-9]{32}$/;
const rayPattern = /^[a-f0-9]{16}$/;
const kinds = new Set(['type_error', 'range_error', 'error', 'unknown']);
const ingressReasons = new Set(['verified', 'missing_context', 'audience_mismatch', 'missing_assertion']);
const outcomes = new Map([['Ok', 'ok'], ['Exception Thrown', 'exception'], ['Canceled', 'canceled'],
  ['Exceeded CPU Limit', 'cpu_limit'], ['Exceeded Memory Limit', 'memory_limit'], ['Unknown', 'unknown']]);

// Wrangler pretty output includes URLs, exception messages and stacks. Project
// only fixed fields from recognized lines. Never forward the raw line.
export function summarizeTailLine(line, worker) {
  if (!workerPattern.test(worker ?? '') || typeof line !== 'string' || line.length > 65536) return null;
  if (line === `Connected to ${worker}, waiting for logs...`) return { event: 'tail_connected' };
  if (line.startsWith(`Reconnected to ${worker}.`)) return { event: 'tail_reconnected' };
  return invocationOutcome(line, worker) ?? structuredEvent(line);
}

function invocationOutcome(line, worker) {
  const invocation = /^GET (\S+) - (.+?) @ /.exec(line);
  if (invocation && outcomes.has(invocation[2])) {
    try {
      const url = new URL(invocation[1]);
      const probe = url.searchParams.get('probe') ?? '';
      if (url.origin === `https://${worker}.scheimann.workers.dev` && url.pathname === '/__identity_probe_ready' &&
          !url.hash && url.searchParams.size === 1 && probePattern.test(probe)) {
        return { event: 'invocation_outcome', probe, outcome: outcomes.get(invocation[2]) };
      }
    } catch { /* discard malformed URLs */ }
  }
  return null;
}

function structuredEvent(line) {
  const match = /^\s*\(log\) (\{.*\})$/.exec(line);
  if (!match) return null;
  let value;
  try { value = JSON.parse(match[1]); } catch { return null; }
  if (!value || typeof value.probe !== 'string' || typeof value.ray !== 'string' ||
      !probePattern.test(value.probe) || !rayPattern.test(value.ray) ||
      !['ready', 'health'].includes(value.stage)) return null;
  const common = { event: value.event, probe: value.probe, ray: value.ray, stage: value.stage };
  return ingressEvent(value, common) ?? probeEvent(value, common);
}

function ingressEvent(value, common) {
  if (value.stage !== 'ready') return null;
  if (value.event === 'identity_ingress_exception') return kinds.has(value.reason) ? { ...common, reason: value.reason } : null;
  if (!ingressReasons.has(value.reason)) return null;
  if (value.event === 'identity_ingress_entry') return { ...common, reason: value.reason };
  if (value.event === 'identity_ingress_result') return ingressResult(value, common);
  return null;
}

function ingressResult(value, common) {
  if (Number.isInteger(value.status) && value.status >= 100 && value.status <= 599) {
    return { ...common, status: value.status, reason: value.reason };
  }
  return null;
}

function probeEvent(value, common) {
  if (value.event === 'identity_probe_exception' && kinds.has(value.kind)) return { ...common, kind: value.kind };
  return accessEvent(value, common);
}

function accessEvent(value, common) {
  if (typeof value.access !== 'boolean' || typeof value.assertion !== 'boolean') return null;
  if (value.event === 'identity_probe_entry') return { ...common, access: value.access, assertion: value.assertion };
  if (value.event === 'identity_probe_result' && Number.isInteger(value.status) && value.status >= 100 && value.status <= 599) {
    return { ...common, status: value.status, access: value.access, assertion: value.assertion };
  }
  return null;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const worker = process.argv[2];
  if (!workerPattern.test(worker ?? '') || process.argv.length !== 3) process.exit(1);
  for await (const line of createInterface({ input: process.stdin })) {
    const safe = summarizeTailLine(line, worker);
    if (safe) console.log(JSON.stringify(safe));
    if (safe?.event === 'tail_reconnected') { process.exitCode = 1; break; }
  }
}
