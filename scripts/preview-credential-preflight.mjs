import { Buffer } from 'node:buffer';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// These credentials belong to the isolated MatMetrics Preview server. Never
// include their values in the result, including on validation failure.
const credentials = [
  ['MATPORT_REHEARSAL_ACCESS_CLIENT_ID', (value) => !/\s|[\u0000-\u001f\u007f]/u.test(value)],
  ['MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET', (value) => !/\s|[\u0000-\u001f\u007f]/u.test(value)],
  ['MATMETRICS_INTERNAL_API_SECRET', (value) => !/[\u0000-\u001f\u007f]/u.test(value)],
  ['MATMETRICS_AUTH_HANDOFF_SECRET', (value) => !/[\u0000-\u001f\u007f]/u.test(value) && Buffer.byteLength(value.trim(), 'utf8') >= 32],
  ['MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN', (value) => /^[A-Za-z0-9_-]{43,128}$/.test(value)],
];

export function evaluatePreviewCredentials(env) {
  const missing = [];
  const invalid = [];
  for (const [name, validate] of credentials) {
    const value = env?.[name];
    if (typeof value !== 'string' || !value.trim()) missing.push(name);
    else if (!validate(value)) invalid.push(name);
  }
  return { ready: missing.length === 0 && invalid.length === 0, missing, invalid };
}

function main() {
  if (process.argv.length !== 2) {
    process.stderr.write('Usage: node scripts/preview-credential-preflight.mjs\n');
    process.exitCode = 2;
    return;
  }
  const result = evaluatePreviewCredentials(process.env);
  if (result.ready) {
    process.stdout.write('READY: required preview credential formats are present. No network calls made.\n');
    return;
  }
  process.stderr.write('BLOCKED: preview credential preflight failed. ' +
    JSON.stringify({ missing: result.missing, invalid: result.invalid }) + '\n');
  process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) main();
