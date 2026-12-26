import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildCurlConfig, summarizeResponse } from './identity-access-probe.mjs';

test('probe config fixes the origin and rejects header injection', () => {
  const id = 'a'.repeat(32);
  const config = buildCurlConfig(id, { client_id: 'a'.repeat(32), client_secret: 'b'.repeat(32) });
  assert.match(config, /matport-gate-identity-20261224\.scheimann\.workers\.dev/);
  assert.throws(() => buildCurlConfig(id, { client_id: 'a'.repeat(32), client_secret: 'x\nInjected: yes' }));
  assert.throws(() => buildCurlConfig('../invalid'));
});

test('response summary retains correlation metadata without headers or body', () => {
  const raw = 'HTTP/2 200\r\ncontent-type: application/json\r\ncf-ray: 0123456789abcdef-MAD\r\nset-cookie: secret\r\n\r\n{"ok":true,"secret":"private"}';
  assert.deepEqual(summarizeResponse(raw), {
    status: 200, kind: 'json', ray: '0123456789abcdef', healthy: true,
  });
  assert.equal(summarizeResponse('HTTP/2 403\r\ncontent-type: text/html\r\n\r\nprivate').kind, 'html');
});

test('the CLI uses a redirect-disabled transport and stops without retrying', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'matport-probe-test-'));
  const trace = path.join(dir, 'calls.jsonl');
  const credential = path.join(dir, 'credential.json');
  const cli = fileURLToPath(new URL('./identity-access-probe.mjs', import.meta.url));
  const secret = 'b'.repeat(32);
  try {
    await writeFile(credential, JSON.stringify({ client_id: 'a'.repeat(32), client_secret: secret }), { mode: 0o600 });
    await writeFile(path.join(dir, 'curl'), `#!${process.execPath}
const fs = require('node:fs');
const config = fs.readFileSync(0, 'utf8');
const authenticated = config.includes('CF-Access-Client-Id');
fs.appendFileSync(process.env.PROBE_TRACE, JSON.stringify({ args: process.argv.slice(2), authenticated }) + '\\n');
const denied = authenticated ? process.env.PROBE_MODE === 'deny' : process.env.PROBE_MODE !== 'open';
process.stdout.write(denied
  ? 'HTTP/2 403\\r\\ncontent-type: text/html\\r\\ncf-ray: 0123456789abcdef-MAD\\r\\n\\r\\nprivate'
  : 'HTTP/2 200\\r\\ncontent-type: application/json\\r\\ncf-ray: 0123456789abcdef-MAD\\r\\n\\r\\n{"ok":true}');
`, { mode: 0o700 });
    for (const [mode, status, calls] of [['pass', 0, 2], ['deny', 1, 2], ['open', 1, 1]]) {
      await writeFile(trace, '');
      const result = spawnSync(process.execPath, [cli, credential], {
        encoding: 'utf8', env: { ...process.env, PATH: dir, PROBE_TRACE: trace, PROBE_MODE: mode },
      });
      assert.equal(result.status, status);
      assert.equal((result.stdout + result.stderr).includes(secret), false);
      const recorded = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      assert.equal(recorded.length, calls);
      for (const call of recorded) {
        assert.equal(call.args[0], '-q');
        assert.ok(call.args.includes('--no-location'));
        assert.equal(JSON.stringify(call.args).includes(secret), false);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
