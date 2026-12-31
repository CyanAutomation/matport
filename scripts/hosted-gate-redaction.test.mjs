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
