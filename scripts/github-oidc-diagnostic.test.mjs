import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runOidcDiagnostic } from './github-oidc-diagnostic.mjs';

const sha = 'a'.repeat(40);
const now = 1_800_000_000;
const env = {
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://another.actions.githubusercontent.com/oidc?api-version=2.0',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'private-runner-capability',
  MATPORT_DISPATCH_SHA: sha,
};

function token(overrides = {}) {
  const claims = {
    iss: 'https://token.actions.githubusercontent.com', aud: 'https://github.com/CyanAutomation',
    repository: 'CyanAutomation/matport', repository_id: '1468708278',
    repository_owner: 'CyanAutomation', repository_owner_id: '68898852',
    workflow: 'MatPort Vercel Preview rehearsal',
    workflow_ref: 'CyanAutomation/matport/.github/workflows/vercel-preview-rehearsal.yml@refs/heads/main',
    ref: 'refs/heads/main', event_name: 'workflow_dispatch', environment: 'matport-vercel-preview-rehearsal',
    sub: 'repo:CyanAutomation@68898852/matport@1468708278:environment:matport-vercel-preview-rehearsal',
    sha, workflow_sha: sha, iat: now - 10, nbf: now - 10, exp: now + 240, ...overrides,
  };
  return `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
}

test('requests the documented runner URL with the exact audience and verifies claims without exposing credentials', async () => {
  let calls = 0;
  const result = await runOidcDiagnostic({ env, now: () => now, fetchImpl: async (url, init) => {
    calls++;
    assert.equal(url.origin, 'https://another.actions.githubusercontent.com');
    assert.equal(url.searchParams.get('api-version'), '2.0');
    assert.equal(url.searchParams.get('audience'), 'https://github.com/CyanAutomation');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.authorization, 'Bearer private-runner-capability');
    return Response.json({ value: token() });
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result, { phase: 'oidc-only', status: 'verified' });
  assert.doesNotMatch(JSON.stringify(result), /private|https|signature|header/);
});

test('reports fixed redacted failure categories for acquisition and claim failures', async () => {
  const cases = [
    [{ ...env, ACTIONS_ID_TOKEN_REQUEST_URL: '' }, async () => assert.fail(), 'oidc_request_unavailable'],
    [{ ...env, ACTIONS_ID_TOKEN_REQUEST_TOKEN: '' }, async () => assert.fail(), 'oidc_request_unavailable'],
    [{ ...env, ACTIONS_ID_TOKEN_REQUEST_URL: 'http://runner.example.test/' }, async () => assert.fail(), 'oidc_request_url_invalid'],
    ...[
      'https://runner.example.test/',
      'https://pipelines.actions.githubusercontent.com.evil.test/',
      'https://evilactions.githubusercontent.com/',
      'https://pipelines.actions.githubusercontent.com@evil.test/',
      'https://pipelines.actions.githubusercontent.com:8443/',
    ].map((url) => [{ ...env, ACTIONS_ID_TOKEN_REQUEST_URL: url }, async () => assert.fail(), 'oidc_request_url_invalid']),
    [env, async () => { throw Error('private URL and header'); }, 'oidc_request_network_failed'],
    [env, async () => new Response('private body', { status: 403 }), 'oidc_request_http_failed'],
    [env, async () => new Response('private invalid json'), 'oidc_response_invalid'],
    [env, async () => Response.json({ value: '' }), 'oidc_response_invalid'],
    [env, async () => Response.json({ value: token({ aud: 'wrong' }) }), 'oidc_claims_rejected'],
    [env, async () => Response.json({ value: token({ sub: 'repo:CyanAutomation/matport:environment:matport-vercel-preview-rehearsal' }) }), 'oidc_claims_rejected'],
    [env, async () => Response.json({ value: token({ sub: 'repo:CyanAutomation@68898852/matport@1:environment:matport-vercel-preview-rehearsal' }) }), 'oidc_claims_rejected'],
    [env, async () => Response.json({ value: token({ workflow_sha: 'b'.repeat(40) }) }), 'oidc_claims_rejected'],
  ];
  for (const [runnerEnv, fetchImpl, reason] of cases) {
    assert.deepEqual(await runOidcDiagnostic({ env: runnerEnv, fetchImpl, now: () => now }),
      { phase: 'oidc-only', status: 'blocked', reason });
  }
});

test('workflow keeps the diagnostic in the same main-only protected job without hosted credentials', async () => {
  const workflow = await readFile(new URL('../.github/workflows/vercel-preview-rehearsal.yml', import.meta.url), 'utf8');
  assert.match(workflow, /options: \[oidc-only, marker, history, gate-pilot, gate-rollback, gate-legacy-write\]/);
  assert.match(workflow, /if: inputs\.phase == 'oidc-only'[\s\S]*?run: node scripts\/github-oidc-diagnostic\.mjs/);
  assert.equal((workflow.match(/id-token: write/g) ?? []).length, 2);
  assert.match(workflow, /environment: matport-vercel-preview-rehearsal/);
});

test('the future Preview trust rule uses the exact immutable subject', async () => {
  const docs = await readFile(new URL('../docs/vercel-preview-rehearsal.md', import.meta.url), 'utf8');
  const subject = 'repo:CyanAutomation@68898852/matport@1468708278:environment:matport-vercel-preview-rehearsal';
  assert.ok(docs.includes(`| \`sub\` | \`${subject}\` |`));
  const rule = JSON.parse(docs.match(/```json\n([\s\S]*?)\n```/)[1]);
  const [provider] = rule['https://token.actions.githubusercontent.com'];
  assert.deepEqual(provider.claims.sub, [subject]);
  assert.deepEqual(provider.to.slugs, ['preview']);
});
