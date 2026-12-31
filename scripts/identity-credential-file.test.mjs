import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, symlink, link, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readPrivateJson } from './identity-credential-file.mjs';

test('reads only an owned private regular file without links or oversized data', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'matport-credential-test-'));
  try {
    const file = path.join(dir, 'token');
    await writeFile(file, '{"client_id":"synthetic"}', { mode: 0o600 });
    assert.deepEqual(await readPrivateJson(file), { client_id: 'synthetic' });
    await symlink(file, path.join(dir, 'symlink'));
    await assert.rejects(readPrivateJson(path.join(dir, 'symlink')));
    await link(file, path.join(dir, 'hardlink'));
    await assert.rejects(readPrivateJson(file));
    await rm(path.join(dir, 'hardlink'));
    await chmod(file, 0o644);
    await assert.rejects(readPrivateJson(file));
    await chmod(file, 0o600);
    await writeFile(file, 'x'.repeat(4097));
    await assert.rejects(readPrivateJson(file));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
