import assert from 'node:assert/strict';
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
