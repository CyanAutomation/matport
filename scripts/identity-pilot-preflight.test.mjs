import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runMappingPreflight } from './identity-pilot-preflight.mjs';

test('remote preflight requests result rows rather than importing a SQL file', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mapping-preflight-test-'));
  try {
    const wrangler = path.join(dir, 'wrangler');
    writeFileSync(wrangler, `#!/usr/bin/env node
const args = process.argv.slice(2);
const query = args[args.indexOf('--command') + 1];
if (!args.includes('--command') || args.includes('--file') || !/^SELECT\\b/.test(query)) {
  console.log(JSON.stringify([{ results: [{ 'Rows written': 0 }] }]));
} else {
  console.log(JSON.stringify([{ results: [{ subject_mapping_count: 1, canonical_app_mapping_count: 1, exact_mapping_count: 1, canonical_app_user_count: 1 }], success: true }]));
}
`, { mode: 0o700 });
    const result = await runMappingPreflight({
      canonicalId: 'synthetic-test', mode: 'remote', database: 'isolated-test',
      cwd: dir, config: path.join(dir, 'config.json'), wrangler,
    });
    assert.equal(result.ready, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
