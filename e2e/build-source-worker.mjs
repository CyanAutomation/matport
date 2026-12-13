// Adapt the pinned upstream test bundle only to count blocked outbound fetches.
import { build } from 'esbuild';
import path from 'node:path';
const source = path.resolve(process.env.MATMETRICS_CHECKOUT);
const output = process.env.MATMETRICS_AUTH_BROWSER_BUNDLE_PATH;
if (!process.env.MATMETRICS_CHECKOUT || !output || !path.isAbsolute(output)) throw new Error('Fixture paths are required');
const entry = `
import { env } from 'cloudflare:workers';
import sourceWorker from './workers/matmetrics-auth/src/index.ts';
const realFetch = globalThis.fetch.bind(globalThis);
let rejectedOutbound = 0;
globalThis.fetch = (input, init = {}) => {
  const url = input instanceof Request ? input.url : String(input);
  const method = init.method ?? (input instanceof Request ? input.method : 'GET');
  if (url !== env.MATMETRICS_TEST_INBOX_URL || method.toUpperCase() !== 'POST') {
    rejectedOutbound++;
    return Promise.reject(new Error('Unexpected outbound request blocked'));
  }
  return realFetch(input, init);
};
export default { fetch(request, env, ctx) {
  if (new URL(request.url).pathname === '/__test/outbound') return Response.json({ rejectedOutbound });
  return sourceWorker.fetch(request, env, ctx);
} };
`;
await build({ stdin: { contents: entry, resolveDir: source, sourcefile: 'fixture-entry.mjs' }, bundle: true,
  platform: 'browser', format: 'esm', target: 'es2022', conditions: ['workerd', 'worker', 'browser'],
  external: ['cloudflare:workers', 'node:*'], alias: { resend: path.join(source, 'e2e/fake-resend.mjs') },
  outfile: output, logLevel: 'silent' });
