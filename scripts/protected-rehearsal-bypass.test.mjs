import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { protectedPreviewRequest, runBypassOperation } from './protected-rehearsal-bypass.mjs';

const scope = {
  projectId: 'prj_fixture123',
  projectName: 'matmetrics-legacy-fixture-1227-2216',
  teamId: 'team_fixture123',
};
const fakeSecret = 'FakeSecretForOfflineTests1234567';
const token = 'fake-offline-api-token';

function domainResponse(url, options) {
  if (options.domainPageEntries) {
    const page = Number(new URL(url).searchParams.get('until') ?? 0);
    return Response.json({ domains: options.domainPageEntries[page], pagination: {
      next: page + 1 < options.domainPageEntries.length ? page + 1 : null,
    } });
  }
  if (options.domainPages) {
    const page = Number(new URL(url).searchParams.get('until') ?? 0);
    return Response.json({ domains: [], pagination: {
      next: page + 1 < options.domainPages ? page + 1 : null,
    } });
  }
  return Response.json({ domains: options.domains ?? [], pagination: { next: null } });
}

async function fixture(t, options = {}) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'matport-bypass-test-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'injection.json');
  const calls = [];
  const bypasses = { ExistingUnrelatedFakeSecret12345: { note: 'unrelated' } };
  const envVar = Object.hasOwn(options, 'envVar') ? options.envVar : false;
  const fetchImpl = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url: String(url), method: init.method, body });
    if (init.method === 'GET' && String(url).includes('/domains?')) {
      return domainResponse(url, options);
    }
    if (init.method === 'GET') {
      return Response.json({
        id: scope.projectId, name: scope.projectName, accountId: scope.teamId,
        ssoProtection: { enabled: true, deploymentType: 'all_except_custom_domains' },
        ...options.project,
      });
    }
    if (body?.generate) {
      if (options.uncertain) throw new Error(fakeSecret);
      bypasses[body.generate.secret] = { note: body.generate.note, isEnvVar: envVar };
    }
    if (body?.revoke) {
      assert.equal(body.revoke.regenerate, false);
      delete bypasses[body.revoke.secret];
    }
    return Response.json(options.badResponse ? { unexpected: fakeSecret } : { protectionBypass: bypasses });
  };
  return { dir, file, calls, bypasses, args: {
    scope, file, token, fetchImpl, confirmIsolated: true, makeSecret: () => fakeSecret,
  } };
}

test('stores the new bypass privately and revokes only that bypass without returning secrets', async (t) => {
  const f = await fixture(t, { envVar: false });
  const result = await runBypassOperation({ ...f.args, operation: 'generate' });
  assert.deepEqual(result, { status: 'stored' });
  assert.doesNotMatch(JSON.stringify(result), /FakeSecret|ExistingUnrelated/);
  assert.equal((await stat(f.file)).mode & 0o777, 0o600);
  const stored = JSON.parse(await readFile(f.file, 'utf8'));
  assert.equal(stored.secret, fakeSecret);
  assert.match(stored.note, /^matport-rehearsal-[0-9a-f-]{36}$/);
  assert.deepEqual(await runBypassOperation({ ...f.args, operation: 'revoke' }), { status: 'revoked' });
  await assert.rejects(stat(f.file), { code: 'ENOENT' });
  assert.ok(f.bypasses.ExistingUnrelatedFakeSecret12345);
});

test('accepts only the verified project-local generated domain across all pages', async (t) => {
  const generated = {
    name: scope.projectName + '.vercel.app', projectId: scope.projectId, verified: true,
  };
  const f = await fixture(t, { domainPageEntries: [[], [generated]] });
  assert.deepEqual(await runBypassOperation({ ...f.args, operation: 'generate' }), { status: 'stored' });
  assert.equal(f.calls.filter((call) => call.url.includes('/domains?')).length, 2);
});

test('rejects unexpected domain metadata and additional domains before mutation', async (t) => {
  const generated = {
    name: scope.projectName + '.vercel.app', projectId: scope.projectId, verified: true,
  };
  const invalid = [
    { ...generated, name: 'other.vercel.app' },
    { ...generated, name: scope.projectName + '-other.vercel.app' },
    { ...generated, name: 'example.com' },
    { ...generated, projectId: 'prj_other' },
    { ...generated, projectId: undefined },
    { ...generated, verified: false },
    { ...generated, redirect: 'example.com' },
    { ...generated, redirectStatusCode: 301 },
    { ...generated, gitBranch: 'main' },
    { ...generated, customEnvironmentId: 'env_other' },
    { ...generated, verification: [{ type: 'TXT' }] },
  ];
  for (const domain of invalid) {
    const f = await fixture(t, { domainPageEntries: [[domain]] });
    await assert.rejects(runBypassOperation({ ...f.args, operation: 'generate' }), /scope_mismatch/);
    assert.ok(f.calls.every((call) => call.method === 'GET'));
  }
  for (const extra of [generated, { ...generated, name: 'example.com' }]) {
    const f = await fixture(t, { domainPageEntries: [[generated], [extra]] });
    await assert.rejects(runBypassOperation({ ...f.args, operation: 'generate' }), /scope_mismatch/);
    assert.ok(f.calls.every((call) => call.method === 'GET'));
  }
});

test('fails closed before mutation for scope, protection, domain, or approval mismatch', async (t) => {
  for (const options of [
    { project: { id: 'prj_other' } },
    { project: { accountId: 'team_other' } },
    { project: { ssoProtection: { enabled: false } } },
    { domains: [{ name: 'example.com' }] },
  ]) {
    const f = await fixture(t, options);
    await assert.rejects(runBypassOperation({ ...f.args, operation: 'generate' }));
    assert.ok(f.calls.every((c) => c.method === 'GET'));
  }
  const f = await fixture(t);
  await assert.rejects(runBypassOperation({ ...f.args, operation: 'generate', confirmIsolated: false }));
  assert.equal(f.calls.length, 0);
});

test('uncertain generation retains a private reconciliation record without exposing errors', async (t) => {
  const f = await fixture(t, { uncertain: true });
  await assert.rejects(runBypassOperation({ ...f.args, operation: 'generate' }), (error) => {
    assert.equal(error.message, 'reconcile_required');
    assert.doesNotMatch(String(error), /FakeSecret/);
    return true;
  });
  const record = JSON.parse(await readFile(f.file, 'utf8'));
  assert.match(record.note, /^matport-rehearsal-/);
  assert.equal(record.secret, fakeSecret);
  assert.equal(f.calls.filter((c) => c.method === 'PATCH').length, 1);
});

test('rejects unexpected response shapes without exposing keys or retrying generation', async (t) => {
  const f = await fixture(t, { badResponse: true });
  await assert.rejects(runBypassOperation({ ...f.args, operation: 'generate' }), /reconcile_required/);
  assert.equal(f.calls.filter((c) => c.method === 'PATCH').length, 1);
});

test('fails closed with an API error when domain pagination exceeds the limit', async (t) => {
  const complete = await fixture(t, { domainPages: 100 });
  assert.deepEqual(await runBypassOperation({ ...complete.args, operation: 'generate' }), { status: 'stored' });
  const incomplete = await fixture(t, { domainPages: 101 });
  await assert.rejects(runBypassOperation({ ...incomplete.args, operation: 'generate' }), /api_unavailable/);
  assert.ok(incomplete.calls.every((call) => call.method === 'GET'));
});

test('rejects unsafe process settings through both exported operations', async (t) => {
  const f = await fixture(t);
  await runBypassOperation({ ...f.args, operation: 'generate' });
  f.calls.length = 0;
  const host = scope.projectName + '-abc123.vercel.app';
  const fetchImpl = async (url, init) => {
    if (String(url).includes('/v13/deployments/')) {
      return Response.json({ id: 'dpl_fixture123', projectId: scope.projectId,
        url: host, target: null, readyState: 'READY', alias: [] });
    }
    if (String(url).startsWith('https://' + host)) return Response.json({ ready: true });
    return f.args.fetchImpl(url, init);
  };
  const keys = ['NODE_DEBUG', 'NODE_OPTIONS', 'DEBUG', 'SSLKEYLOGFILE', 'NODE_TLS_REJECT_UNAUTHORIZED'];
  for (const key of keys) {
    const previous = process.env[key];
    try {
      process.env[key] = 'unsafe-fixture';
      await assert.rejects(runBypassOperation({ ...f.args, operation: 'revoke' }), /invalid_scope/);
      await assert.rejects(protectedPreviewRequest({ ...f.args, fetchImpl, deploymentId: 'dpl_fixture123',
        url: 'https://' + host + '/' }), /preview_unavailable/);
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  }
  assert.equal(f.calls.length, 0);
  assert.equal((await stat(f.file)).mode & 0o777, 0o600);
});

test('refuses existing files and symlinks before creating a bypass', async (t) => {
  const f = await fixture(t);
  const target = path.join(f.dir, 'target');
  await writeFile(target, 'untouched', { mode: 0o600 });
  await symlink(target, f.file);
  await assert.rejects(runBypassOperation({ ...f.args, operation: 'generate' }));
  assert.equal(await readFile(target, 'utf8'), 'untouched');
  assert.ok(f.calls.every((c) => c.method === 'GET'));
});

test('immediately revokes a generated bypass if it is exposed as a deployment environment variable', async (t) => {
  const f = await fixture(t, { envVar: true });
  await assert.rejects(runBypassOperation({ ...f.args, operation: 'generate' }), /unsafe_configuration/);
  assert.equal(f.bypasses[fakeSecret], undefined);
  assert.ok(f.bypasses.ExistingUnrelatedFakeSecret12345);
  await assert.rejects(stat(f.file), { code: 'ENOENT' });
  assert.equal(f.calls.filter((c) => c.method === 'PATCH').length, 2);
});

test('distinguishes missing or invalid bypass metadata and revokes before reporting it', async (t) => {
  for (const envVar of [undefined, null, 'false']) {
    const f = await fixture(t, { envVar });
    await assert.rejects(runBypassOperation({ ...f.args, operation: 'generate' }),
      /bypass_metadata_unavailable/);
    assert.equal(f.bypasses[fakeSecret], undefined);
    assert.ok(f.bypasses.ExistingUnrelatedFakeSecret12345);
    await assert.rejects(stat(f.file), { code: 'ENOENT' });
    assert.equal(f.calls.filter((c) => c.method === 'PATCH').length, 2);
  }
});

test('accepts the documented all-deployments SSO shape without an enabled field', async (t) => {
  const f = await fixture(t, { project: { ssoProtection: { deploymentType: 'all' } }, envVar: false });
  assert.deepEqual(await runBypassOperation({ ...f.args, operation: 'generate' }), { status: 'stored' });
  await runBypassOperation({ ...f.args, operation: 'revoke' });
});

test('rejects contradictory or weaker SSO settings before mutation', async (t) => {
  for (const ssoProtection of [
    { deploymentType: 'all', enabled: false }, { deploymentType: 'preview' },
    { deploymentType: 'all_except_custom_domains' }, null,
  ]) {
    const f = await fixture(t, { project: { ssoProtection } });
    await assert.rejects(runBypassOperation({ ...f.args, operation: 'generate' }), /scope_mismatch/);
    assert.ok(f.calls.every((call) => call.method === 'GET'));
  }
});

test('injects the bypass only for the verified ready Preview and refuses redirects or other origins', async (t) => {
  const f = await fixture(t);
  await runBypassOperation({ ...f.args, operation: 'generate' });
  const host = scope.projectName + '-abc123.vercel.app';
  let requests = 0;
  const fetchImpl = async (url, init) => {
    if (String(url).includes('/v13/deployments/')) {
      return Response.json({ id: 'dpl_fixture123', projectId: scope.projectId,
        url: host, target: null, readyState: 'READY', alias: [] });
    }
    if (String(url).startsWith('https://' + host)) {
      requests++;
      assert.equal(new Headers(init.headers).get('x-vercel-protection-bypass') === fakeSecret, true);
      assert.equal(init.redirect, 'error');
      if (init.method === 'POST') assert.equal(init.body, '{"synthetic":true}');
      return Response.json({ ready: true });
    }
    return f.args.fetchImpl(url, init);
  };
  const args = { ...f.args, fetchImpl, deploymentId: 'dpl_fixture123',
    url: 'https://' + host + '/api/internal/legacy-history-rehearsal/ready' };
  assert.equal((await protectedPreviewRequest(args)).status, 200);
  await assert.rejects(protectedPreviewRequest({ ...args, init: { method: 'GET', body: 'unexpected' } }));
  await assert.rejects(protectedPreviewRequest({ ...args, init: { method: 'HEAD', body: 'unexpected' } }));
  await assert.rejects(protectedPreviewRequest({ ...args, url: 'https://example.com/' }));
  await assert.rejects(protectedPreviewRequest({ ...args, url: args.url + '?x-vercel-protection-bypass=x' }));
  await assert.rejects(protectedPreviewRequest({ ...args, init: { headers: { 'x-vercel-protection-bypass': 'x' } } }));
  await assert.rejects(protectedPreviewRequest({ ...args, url: 'https://' + host + '/api/github/health' }));
  await assert.rejects(protectedPreviewRequest({ ...args, fetchImpl: async (url, init) =>
    String(url).includes('/v13/deployments/')
      ? Response.json({ id: 'dpl_fixture123', projectId: scope.projectId, url: host,
        target: 'production', readyState: 'READY', alias: [] })
      : fetchImpl(url, init) }));
  assert.equal(requests, 1);
  assert.equal((await protectedPreviewRequest({ ...args, url: 'https://' + host + '/api/auth/sign-in/email',
    init: { method: 'post', body: '{"synthetic":true}' } })).status, 200);
  assert.equal(requests, 2);
});
