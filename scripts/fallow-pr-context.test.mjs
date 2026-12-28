import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPullRequestContext, validatePullRequestContext } from './fallow-pr-context.mjs';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const repository = 'CyanAutomation/matport';
const input = overrides => ({
  headSha: head, baseSha: base, headRepository: repository, headRef: 'codex/fallow-rollout',
  baseRepository: repository, baseRef: 'main', repository, currentHead: head, mergeBases: [base],
  ...overrides,
});

test('PR context records exact source, target, analyzed head and unique merge base', () => {
  const context = createPullRequestContext(input());
  assert.equal(context.kind, 'fallow-pr-context');
  assert.equal(context.schema_version, 1);
  assert.equal(context.source_sha, head);
  assert.equal(context.target_sha, base);
  assert.equal(context.analyzed_head_sha, head);
  assert.equal(context.merge_base_sha, base);
  assert.deepEqual(context.merge_base_shas, [base]);
  assert.equal(validatePullRequestContext(context, { currentHead: head, repository }), context);
});

test('PR context rejects abbreviated or malformed SHAs, mismatched repos, refs and non-unique merge bases', () => {
  for (const overrides of [
    { headSha: head.slice(0, 7) },
    { baseSha: base.toUpperCase() },
    { currentHead: 'c'.repeat(40) },
    { baseRepository: 'attacker/fork' },
    { repository: 'attacker/fork' },
    { headRepository: '' },
    { headRef: '' },
    { baseRef: '' },
    { mergeBases: [] },
    { mergeBases: [base, 'c'.repeat(40)] },
  ]) {
    assert.throws(() => createPullRequestContext(input(overrides)));
  }
});

test('context CLI computes the exact merge base from git and refuses to overwrite artifacts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-pr-context-'));
  const script = fileURLToPath(new URL('./fallow-pr-context.mjs', import.meta.url));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const output = join(dir, 'context.json');
  const runContext = (headSha, baseSha, targetRepo = repository) => spawnSync(process.execPath, [
    script, headSha, baseSha, repository, 'codex/fallow-rollout', targetRepo, 'main', repository, output,
  ], { cwd: dir, encoding: 'utf8' });

  try {
    git('init', '-q');
    git('config', 'user.email', 'test@example.test');
    git('config', 'user.name', 'Fallow context fixture');
    writeFileSync(join(dir, 'tracked.txt'), 'base\n');
    git('add', 'tracked.txt');
    git('commit', '-m', 'base');
    const baseSha = git('rev-parse', 'HEAD');
    writeFileSync(join(dir, 'tracked.txt'), 'head\n');
    git('commit', '-am', 'head');
    const headSha = git('rev-parse', 'HEAD');

    const run = runContext(headSha, baseSha);
    assert.equal(run.status, 0, run.stderr);
    const context = JSON.parse(readFileSync(output, 'utf8'));
    assert.equal(context.analyzed_head_sha, headSha);
    assert.equal(context.target_sha, baseSha);
    assert.equal(context.merge_base_sha, baseSha);
    assert.equal(runContext(headSha.slice(0, 7), baseSha).status, 2);
    assert.equal(runContext(headSha, baseSha, 'attacker/fork').status, 2);
    assert.equal(existsSync(output), true);
    assert.match(runContext(headSha, baseSha).stderr, /already exists|overwrite/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
