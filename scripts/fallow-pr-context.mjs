import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const exactSha = /^[0-9a-f]{40}$/;
const repositoryName = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function requireSha(value, name) {
  if (typeof value !== 'string' || !exactSha.test(value)) throw new Error('Invalid exact ' + name + ' SHA.');
}

function requireRef(value, name) {
  if (typeof value !== 'string' || !value || value.length > 255 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error('Invalid ' + name + ' ref.');
  }
}

function requireRepository(value, name) {
  if (typeof value !== 'string' || !repositoryName.test(value)) throw new Error('Invalid ' + name + ' repository.');
}

export function createPullRequestContext({
  headSha, baseSha, headRepository, headRef, baseRepository, baseRef, repository, currentHead, mergeBases,
}) {
  requireSha(headSha, 'PR head');
  requireSha(baseSha, 'PR base');
  requireSha(currentHead, 'checked-out head');
  requireRepository(headRepository, 'source');
  requireRepository(baseRepository, 'target');
  requireRepository(repository, 'workflow');
  requireRef(headRef, 'source');
  requireRef(baseRef, 'target');
  if (baseRepository !== repository) throw new Error('PR target repository does not match the workflow repository.');
  if (headSha !== currentHead) throw new Error('Checked-out HEAD does not match the exact PR source SHA.');
  if (!Array.isArray(mergeBases) || mergeBases.length !== 1) {
    throw new Error('PR source and target must have exactly one merge base.');
  }
  requireSha(mergeBases[0], 'merge base');
  return {
    kind: 'fallow-pr-context', schema_version: 1,
    source_repository: headRepository, source_ref: headRef, source_sha: headSha,
    target_repository: baseRepository, target_ref: baseRef, target_sha: baseSha,
    analyzed_head_sha: currentHead, merge_base_sha: mergeBases[0], merge_base_shas: mergeBases,
  };
}

export function validatePullRequestContext(context, { currentHead, repository }) {
  if (!record(context) || context.kind !== 'fallow-pr-context' || context.schema_version !== 1) {
    throw new Error('Invalid PR context schema.');
  }
  const expectedKeys = [
    'kind', 'schema_version', 'source_repository', 'source_ref', 'source_sha',
    'target_repository', 'target_ref', 'target_sha', 'analyzed_head_sha',
    'merge_base_sha', 'merge_base_shas',
  ].sort();
  if (Object.keys(context).sort().join('\n') !== expectedKeys.join('\n')) throw new Error('Incomplete PR context.');
  const rebuilt = createPullRequestContext({
    headSha: context.source_sha, baseSha: context.target_sha,
    headRepository: context.source_repository, headRef: context.source_ref,
    baseRepository: context.target_repository, baseRef: context.target_ref,
    repository, currentHead, mergeBases: context.merge_base_shas,
  });
  if (rebuilt.analyzed_head_sha !== context.analyzed_head_sha || rebuilt.merge_base_sha !== context.merge_base_sha) {
    throw new Error('PR context identities disagree.');
  }
  return context;
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function main() {
  const [headSha, baseSha, headRepository, headRef, baseRepository, baseRef, repository, output] = process.argv.slice(2);
  if (process.argv.length !== 10 || !output) throw new Error('Expected exact PR refs, repositories, and output path.');
  const currentHead = git(['rev-parse', 'HEAD']);
  git(['cat-file', '-e', baseSha + '^{commit}']);
  const mergeBases = git(['merge-base', '--all', headSha, baseSha]).split('\n').filter(Boolean);
  const context = createPullRequestContext({
    headSha, baseSha, headRepository, headRef, baseRepository, baseRef, repository, currentHead, mergeBases,
  });
  writeFileSync(output, JSON.stringify(context, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error('Cannot validate exact PR context: ' + (error instanceof Error ? error.message : 'unknown error'));
    process.exitCode = 2;
  }
}
