import test from 'node:test';
import assert from 'node:assert/strict';
import { safeCorrelation, formatCliFailure } from './vercel-preview-rehearsal.mjs';

test('only emits provider-shaped correlation IDs', () => {
  const valid = 'pdx1::iad1::jfnnk-1798672033674-38fa13ff3a08';
  assert.deepEqual(safeCorrelation(new Response(null, { headers: {
    'x-vercel-id': valid, 'cf-ray': '0123456789abcdef-LHR',
  } })), { vercelRequestId: valid, cloudflareRayId: '0123456789abcdef-LHR' });
  const bad = safeCorrelation(new Response(null, { headers: {
    'x-vercel-id': 'private-secret-token', 'cf-ray': 'private-secret-token',
  } }));
  assert.deepEqual(bad, { vercelRequestId: null, cloudflareRayId: null });
});
test('failure formatting rejects arbitrary evidence even for known error codes', () => {
  const error = { code: 'history_unattributed', cleanupFailed: true, evidence: {
    phase: 'history', status: 503, message: 'private-secret',
    correlation: { vercelRequestId: 'private-secret', cloudflareRayId: 'private-secret' },
  } };
  const result = formatCliFailure(error);
  assert.equal(result.reason, 'unattributed');
  assert.equal(result.status, 'blocked');
  assert.equal(result.cleanupFailed, true);
  assert.doesNotMatch(JSON.stringify(result), /private-secret/);
});

test('readiness failures have fixed categories and never expose response data', async () => {
  const { checkReady, formatGateFailure } = await import('./hosted-identity-gate.mjs');
  const origin = 'https://example.test';
  const token = 'a'.repeat(43);
  const id = 'sfo1::7vqk7-1798744476567-00cb1d73d4e1';
  for (const [status, body, expected] of [
    [404, 'private-secret', 'history_not_ready'],
    [503, 'private-secret', 'history_unavailable'],
    [401, 'private-secret', 'history_http_failed'],
    [200, 'private-secret', 'history_response_invalid'],
    [200, '{"ready":false}', 'history_response_invalid'],
    [200, '{"ready":true,"extra":"private-secret"}', 'history_response_invalid'],
  ]) {
    let failure;
    try {
      await checkReady(origin, 'private-oidc', token, async (url, options) => {
        assert.equal(url, origin + '/api/internal/legacy-history-rehearsal/ready');
        assert.equal(options.redirect, 'error');
        assert.equal(options.headers.authorization, 'Bearer ' + token);
        return new Response(body, { status, headers: { 'x-vercel-id': id, 'set-cookie': 'private-secret' } });
      });
    } catch (error) { failure = error; }
    const result = formatGateFailure(failure);
    assert.equal(result.reason, expected);
    assert.equal(result.httpStatus, status);
    assert.equal(result.correlation.vercelRequestId, id);
    assert.doesNotMatch(JSON.stringify(result), /private-secret|private-oidc|set-cookie/);
  }
  let failure;
  try { await checkReady(origin, 'private-oidc', token, async () => { throw Error('private-secret'); }); }
  catch (error) { failure = error; }
  assert.deepEqual(formatGateFailure(failure), { status: 'blocked', reason: 'history_transport_failed' });
  await checkReady(origin, 'private-oidc', token, async () => Response.json({ ready: true }));
});
