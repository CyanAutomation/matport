import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runMappingPreflight } from './identity-pilot-preflight.mjs';

const expectedQuery = `SELECT
  (SELECT COUNT(*) FROM auth_identities WHERE provider='better-auth' AND provider_subject='synthetic-test') AS subject_mapping_count,
  (SELECT COUNT(*) FROM auth_identities WHERE provider='better-auth' AND app_user_id='synthetic-test') AS canonical_app_mapping_count,
  (SELECT COUNT(*) FROM auth_identities WHERE provider='better-auth' AND provider_subject='synthetic-test' AND app_user_id='synthetic-test') AS exact_mapping_count,
  (SELECT COUNT(*) FROM app_users WHERE id='synthetic-test') AS canonical_app_user_count;`;

async function runWithMockWrangler(counts) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mapping-preflight-test-'));
  try {
    const wrangler = path.join(dir, 'wrangler');
    writeFileSync(path.join(dir, 'result.json'), JSON.stringify([{ results: [counts], success: true }]));
    writeFileSync(wrangler, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
fs.writeFileSync(path.join(__dirname, 'args.json'), JSON.stringify(process.argv.slice(2)));
process.stdout.write(fs.readFileSync(path.join(__dirname, 'result.json')));
`, { mode: 0o700 });
    const result = await runMappingPreflight({
      canonicalId: 'synthetic-test', mode: 'remote', database: 'isolated-test',
      cwd: dir, config: path.join(dir, 'config.json'), wrangler,
    });
    const args = JSON.parse(readFileSync(path.join(dir, 'args.json'), 'utf8'));
    return { result, args };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('remote preflight forwards the complete SELECT instead of importing a SQL file', async () => {
  const { result, args } = await runWithMockWrangler({
    subject_mapping_count: 1, canonical_app_mapping_count: 1,
    exact_mapping_count: 1, canonical_app_user_count: 1,
  });
  assert.equal(result.ready, true);
  assert.deepEqual(args.slice(0, 4), ['d1', 'execute', 'isolated-test', '--remote']);
  assert.equal(args.includes('--file'), false);
  assert.equal(args.filter((arg) => arg === '--command').length, 1);
  assert.equal(args[args.indexOf('--command') + 1], expectedQuery);
  assert.equal(args.includes('--json'), true);
});

test('remote preflight rejects a missing identity mapping', async () => {
  const { result } = await runWithMockWrangler({
    subject_mapping_count: 0, canonical_app_mapping_count: 0,
    exact_mapping_count: 0, canonical_app_user_count: 0,
  });
  assert.equal(result.ready, false);
});
