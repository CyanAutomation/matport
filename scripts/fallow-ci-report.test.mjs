import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAudit, summarize } from './fallow-ci-report.mjs';
import { createPullRequestContext } from './fallow-pr-context.mjs';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const repository = 'CyanAutomation/matport';

function sampleV3(verdict = 'pass') {
  return {
    kind: 'audit', command: 'audit', schema_version: 15, version: '3.59.1', verdict,
    changed_files_count: 2, base_ref: base, head_sha: head.slice(0, 7),
    summary: { dead_code_issues: 0, complexity_findings: 0, duplication_clone_groups: 0 },
    attribution: {
      gate: 'new-only',
      dead_code_introduced: 0, dead_code_inherited: 12,
      complexity_introduced: 0, complexity_inherited: 3, complexity_worsened: 0,
      duplication_introduced: 0, duplication_inherited: 5, duplication_demoted: 0,
      styling_introduced: 0, styling_inherited: 0, diff_risk_introduced: 0,
    },
    gate_outcomes: { 'audit-verdict': { status: verdict, enforced: true } },
    dead_code: {
      schema_version: 13, version: '3.59.1', total_issues: 0,
      summary: { total_issues: 0 }, workspace_diagnostics: [], unused_files: [],
    },
    complexity: { schema_version: 13, findings: [], summary: { total_findings: 0 } },
    duplication: { schema_version: 10, clone_groups: [], stats: { clone_groups: 0 } },
  };
}

function sampleV4(verdict = 'pass') {
  return {
    kind: 'audit', command: 'audit', protocol_version: 1, schema_version: 1, version: '4.0.1',
    verdict, exit_code: verdict === 'fail' ? 1 : 0,
    changed_files_count: 2, base_ref: base, head_sha: head.slice(0, 7),
    attribution: {
      gate: 'new-only', worsened: 'warn',
      dead_code_introduced: 0, dead_code_inherited: 0,
      complexity_introduced: 0, complexity_inherited: 0, complexity_worsened: 0,
      duplication_introduced: 0, duplication_inherited: 0, duplication_demoted: 0,
      invalid_suppression_marker_introduced: 0, invalid_suppression_marker_inherited: 0,
      invalid_threshold_override_introduced: 0, invalid_threshold_override_inherited: 0,
      styling_introduced: 0, styling_inherited: 0, diff_risk_introduced: 0,
    },
    summary: {
      dead_code_findings: 0, dead_code_has_errors: false, complexity_findings: 0,
      max_cyclomatic: null, duplication_clone_groups: 0,
      invalid_suppression_marker_findings: 0, invalid_threshold_override_findings: 0,
      by_rule: {}, total_findings: 0,
    },
    type_aware: { enabled: false, version: null }, workspace_diagnostics: [],
    gate_outcomes: { 'audit-verdict': { status: verdict, enforced: true } },
    dead_code: { schema_version: 1, version: '4.0.1', total_findings: 0, summary: { total_findings: 0 }, findings: [] },
    duplication: { schema_version: 1, near_clone_groups: [], clone_families: [], stats: { clone_groups: 0 }, summary: { total_findings: 0 }, findings: [] },
    health: { schema_version: 1, summary: { total_findings: 0 }, sections: ['complexity', 'vital-signs', 'css'], findings: [] },
    architecture: { schema_version: 1, total_findings: 0, summary: { total_findings: 0 }, findings: [] },
    diff_risk: { findings: [] },
  };
}

test('v3 and v4 verdicts remain advisory while raw introduced, inherited and worsened counts stay visible', () => {
  const v3 = sampleV3();
  v3.attribution.complexity_worsened = 1;
  const legacy = classifyAudit(v3, 0, base, head, '3.59.1');
  assert.equal(legacy.report.version, '3.59.1');
  assert.equal(legacy.label, 'Warnings');
  assert.match(summarize(legacy), /Complexity \| 0 \| 3 \| 1/);
  assert.match(summarize(legacy), /Dead code \| 0 \| 12/);

  for (const [verdict, status, label] of [['pass', 0, 'Clean'], ['warn', 0, 'Warnings'], ['fail', 1, 'Introduced findings']]) {
    const report = sampleV4(verdict);
    const result = classifyAudit(report, status, base, head, '4.0.1');
    assert.equal(result.label, label);
    assert.equal(result.exit, 0);
    assert.ok(summarize(result).includes('Raw verdict: `' + verdict + '`'));
  }
});

test('v4 reports identify boundary and rule-pack work that was not measured', () => {
  const report = sampleV4();
  report.workspace_diagnostics.push({ kind: 'boundaries-not-configured' }, { kind: 'rule-packs-not-configured' });
  const result = classifyAudit(report, 0, base, head, '4.0.1');
  assert.equal(result.label, 'Warnings');
  assert.match(summarize(result), /Not measured: boundaries-not-configured, rule-packs-not-configured/);

  report.gate_outcomes.optional = { status: 'skipped', enforced: false };
  const skipped = classifyAudit(report, 0, base, head, '4.0.1');
  assert.equal(skipped.label, 'Warnings');
  assert.match(summarize(skipped), /Non-pass checks: optional\\u\{3d\}skipped/);
  assert.match(summarize(skipped), /Skipped checks: optional/);

  report.gate_outcomes.optional = { status: 'fail', enforced: false };
  const optionalFailure = classifyAudit(report, 0, base, head, '4.0.1');
  assert.equal(optionalFailure.label, 'Warnings');
  assert.match(summarize(optionalFailure), /Non-pass checks: optional\\u\{3d\}fail/);
});

test('both versions reject malformed, partial, mismatched or degraded audit data without throwing', () => {
  const invalid = [
    [null, 0, base, head, '3.59.1'],
    [sampleV3(), 2, base, head, '3.59.1'],
    [{ ...sampleV3(), version: '4.0.1' }, 0, base, head, '3.59.1'],
    [{ ...sampleV3(), head_sha: 'not-a-sha' }, 0, base, head, '3.59.1'],
    [{ ...sampleV3(), base_ref: base.slice(0, 7) }, 0, base, head, '3.59.1'],
    [{ ...sampleV3(), dead_code: null }, 0, base, head, '3.59.1'],
    [{ ...sampleV3(), dead_code: { schema_version: 13, version: '3.59.1', total_issues: 0, summary: { total_issues: 0 }, workspace_diagnostics: null } }, 0, base, head, '3.59.1'],
    [{ ...sampleV3(), gate_outcomes: null }, 0, base, head, '3.59.1'],
    [{ ...sampleV4(), version: '4.0.0' }, 0, base, head, '4.0.1'],
    [{ ...sampleV4(), protocol_version: 2 }, 0, base, head, '4.0.1'],
    [{ ...sampleV4(), schema_version: 15 }, 0, base, head, '4.0.1'],
    [{ ...sampleV4(), exit_code: 1 }, 0, base, head, '4.0.1'],
    [{ ...sampleV4(), type_aware: null }, 0, base, head, '4.0.1'],
    [{ ...sampleV4(), workspace_diagnostics: null }, 0, base, head, '4.0.1'],
    [{ ...sampleV4(), summary: null }, 0, base, head, '4.0.1'],
    [{ ...sampleV4(), attribution: null }, 0, base, head, '4.0.1'],
    [{ ...sampleV4(), dead_code: null }, 0, base, head, '4.0.1'],
    [{ ...sampleV4(), health: { schema_version: 1, summary: null, sections: [], findings: [] } }, 0, base, head, '4.0.1'],
    [{ ...sampleV4(), changed_files_count: 0, attribution: { ...sampleV4().attribution, dead_code_introduced: 1 } }, 0, base, head, '4.0.1'],
    [sampleV4('fail'), 0, base, head, '4.0.1'],
    [sampleV4(), 1, base, head, '4.0.1'],
    [sampleV4(), 0, 'A'.repeat(40), head, '4.0.1'],
    [sampleV4(), 0, 'a'.repeat(39), head, '4.0.1'],
    [sampleV4(), 0, base, 'b'.repeat(41), '4.0.1'],
  ];
  for (const [report, status, actualBase, actualHead, version] of invalid) {
    assert.doesNotThrow(() => classifyAudit(report, status, actualBase, actualHead, version));
    const result = classifyAudit(report, status, actualBase, actualHead, version);
    assert.equal(result.exit, 2);
    assert.equal(result.label, 'Audit execution error');
  }
});

test('v4 section totals agree with required summary counts and diff-risk attribution', () => {
  const report = sampleV4();
  report.summary.dead_code_findings = 1;
  assert.equal(classifyAudit(report, 0, base, head, '4.0.1').exit, 2);
  const risk = sampleV4('warn');
  risk.attribution.diff_risk_introduced = 1;
  risk.diff_risk.findings = [{ introduced: true, rule: 'weakened-test', path: 'src/test.js' }];
  const result = classifyAudit(risk, 0, base, head, '4.0.1');
  assert.equal(result.exit, 0);
  assert.match(summarize(result), /Diff risks introduced: 1/);
  assert.match(summarize(result), /Introduced diff risk \(weakened-test\)/);
  risk.attribution.diff_risk_introduced = 0;
  assert.equal(classifyAudit(risk, 0, base, head, '4.0.1').exit, 2);
});

test('v4 reporter renders introduced dead-code and duplication examples from non-zero findings', () => {
  const report = sampleV4('warn');
  report.attribution.dead_code_introduced = 1;
  report.attribution.duplication_introduced = 1;
  report.summary.dead_code_findings = 1;
  report.summary.duplication_clone_groups = 1;
  report.summary.total_findings = 2;
  report.dead_code.total_findings = 1;
  report.dead_code.summary.total_findings = 1;
  report.dead_code.findings = [{
    rule: 'unused-file', details: { introduced: true, path: 'src/unused.ts' },
    location: { path: 'src/unused.ts', line: 1 },
  }];
  report.duplication.stats.clone_groups = 1;
  report.duplication.summary.total_findings = 1;
  report.duplication.findings = [{
    rule: 'introduced-clone-group', details: { introduced: true, path: 'src/duplicate.ts' },
    location: { path: 'src/duplicate.ts', line: 4 },
  }];
  const result = classifyAudit(report, 0, base, head, '4.0.1');
  assert.equal(result.exit, 0);
  assert.match(summarize(result), /Introduced dead code \(unused-file\): `src\/unused.ts:1`/);
  assert.match(summarize(result), /Introduced duplication \(introduced-clone-group\): `src\/duplicate.ts:4`/);
});

test('real reporter validates exact context, isolates workflow commands and retains byte-identical raw reports', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-report-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.mjs', import.meta.url));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const path = name => join(dir, name);
  const env = { ...process.env, GITHUB_REPOSITORY: repository, GITHUB_STEP_SUMMARY: path('summary.md') };
  try {
    git('init', '-q'); git('config', 'user.email', 'report@example.test'); git('config', 'user.name', 'Fallow reporter fixture');
    writeFileSync(path('tracked.txt'), 'base\n'); git('add', 'tracked.txt'); git('commit', '-m', 'base');
    const baseRef = git('rev-parse', 'HEAD');
    writeFileSync(path('tracked.txt'), 'head\n'); git('commit', '-am', 'head');
    const headRef = git('rev-parse', 'HEAD');
    const context = createPullRequestContext({
      headSha: headRef, baseSha: baseRef, headRepository: repository, headRef: 'codex/fallow',
      baseRepository: repository, baseRef: 'main', repository, currentHead: headRef, mergeBases: [baseRef],
    });
    writeFileSync(path('context.json'), JSON.stringify(context));
    writeFileSync(path('diagnostics.txt'), '::error::untrusted diagnostic\n');
    for (const [version, report] of [
      ['3.59.1', { ...sampleV3(), base_ref: baseRef, head_sha: headRef.slice(0, 7) }],
      ['4.0.1', { ...sampleV4(), base_ref: baseRef, head_sha: headRef.slice(0, 7) }],
    ]) {
      const input = path('report-' + version + '.json');
      const output = path('raw-' + version + '.json');
      const raw = JSON.stringify({ ...report, details: '##[error]untrusted report data\n::error::untrusted report data' }, null, 2) + '\n';
      writeFileSync(input, raw);
      const run = spawnSync(process.execPath, [script, input, '0', path('context.json'), output, path('diagnostics.txt'), version], { encoding: 'utf8', env, cwd: dir });
      assert.equal(run.status, 0, run.stderr + run.stdout);
      assert.equal(readFileSync(output, 'utf8'), raw);
      const stop = run.stdout.match(/::stop-commands::([0-9a-f-]+)\n/);
      assert.ok(stop);
      const diagnosticsStart = stop.index + stop[0].length;
      const diagnosticsEnd = run.stdout.indexOf('\n::' + stop[1] + '::', diagnosticsStart);
      assert.ok(diagnosticsEnd > diagnosticsStart);
      assert.match(run.stdout.slice(diagnosticsStart, diagnosticsEnd), /::error::untrusted diagnostic/);
      assert.match(run.stdout, /Raw verdict: `pass`/);
      assert.doesNotMatch(run.stdout.slice(0, stop.index), /::error::untrusted diagnostic/);
    }

    const malformed = path('malformed.json');
    const rejectedArtifact = path('rejected.json');
    writeFileSync(malformed, '{broken');
    const rejected = spawnSync(process.execPath, [script, malformed, '0', path('context.json'), rejectedArtifact, path('diagnostics.txt'), '4.0.1'], { encoding: 'utf8', env, cwd: dir });
    assert.equal(rejected.status, 2);
    assert.equal(existsSync(rejectedArtifact), true);
    assert.equal(readFileSync(rejectedArtifact, 'utf8'), '{broken');

    const missingDiagnosticsArtifact = path('missing-diagnostics-raw.json');
    const missingDiagnostics = spawnSync(process.execPath, [script, malformed, '0', path('context.json'), missingDiagnosticsArtifact, path('missing-diagnostics.txt'), '4.0.1'], { encoding: 'utf8', env, cwd: dir });
    assert.equal(missingDiagnostics.status, 2);
    assert.equal(readFileSync(missingDiagnosticsArtifact, 'utf8'), '{broken');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('actual locked v3 and v4 CLIs preserve zero-delta and non-zero report counts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-real-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.mjs', import.meta.url));
  const v3 = fileURLToPath(new URL('../node_modules/fallow-legacy/bin/fallow', import.meta.url));
  const v4 = fileURLToPath(new URL('../node_modules/fallow/bin/fallow', import.meta.url));
  const path = name => join(dir, name);
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const env = { ...process.env, GITHUB_REPOSITORY: repository };
  const runAudit = (bin, version, baseRef) => spawnSync(bin, [
    'audit', ...(version === '4.0.1' ? ['--config', '.fallowrc.v4.json'] : []),
    '--base', baseRef, '--gate', 'new-only', '--format', 'json',
  ], { cwd: dir, encoding: 'utf8', env });
  try {
    git('init', '-q'); git('config', 'user.email', 'real@example.test'); git('config', 'user.name', 'Fallow real fixture');
    mkdirSync(path('src')); mkdirSync(path('node_modules'));
    writeFileSync(path('package.json'), JSON.stringify({ name: 'audit-fixture', private: true, type: 'module', main: 'src/index.js' }));
    writeFileSync(path('.fallowrc.json'), JSON.stringify({ entry: ['src/index.js'], health: { maxCognitive: 3, maxCyclomatic: 3 } }));
    writeFileSync(path('.fallowrc.v4.json'), JSON.stringify({
      entry: ['src/index.js'], rules: { 'unused-file': 'error', 'high-cognitive-complexity': 'error', 'high-cyclomatic-complexity': 'error' },
      duplication: { tests: { ignore: false } },
    }));
    writeFileSync(path('src/index.js'), 'export function live() { return 1; }\nconsole.log(live());\n');
    git('add', '.'); git('commit', '-m', 'base');
    const baseRef = git('rev-parse', 'HEAD');

    for (const version of ['3.59.1', '4.0.1']) {
      const bin = version === '3.59.1' ? v3 : v4;
      const zero = runAudit(bin, version, baseRef);
      assert.equal(zero.status, 0, zero.stderr);
      const zeroReport = JSON.parse(zero.stdout);
      assert.equal(zeroReport.changed_files_count, 0);
      assert.equal(zeroReport.attribution.dead_code_introduced, 0);
      const zeroResult = classifyAudit(zeroReport, 0, baseRef, baseRef, version);
      assert.equal(zeroResult.exit, 0, version + ': ' + zeroResult.reason + ' report=' + JSON.stringify(zeroReport));
    }

    writeFileSync(path('src/unused.js'), 'export const unused = 1;\n');
    git('add', 'src/unused.js'); git('commit', '-m', 'introduce unused file');
    const headRef = git('rev-parse', 'HEAD');
    const context = createPullRequestContext({
      headSha: headRef, baseSha: baseRef, headRepository: repository, headRef: 'fixture',
      baseRepository: repository, baseRef: 'main', repository, currentHead: headRef, mergeBases: [baseRef],
    });
    writeFileSync(path('context.json'), JSON.stringify(context));
    writeFileSync(path('diagnostics.txt'), '');

    for (const version of ['3.59.1', '4.0.1']) {
      const bin = version === '3.59.1' ? v3 : v4;
      const run = runAudit(bin, version, baseRef);
      assert.equal(run.status, 1, run.stderr);
      const report = JSON.parse(run.stdout);
      assert.equal(report.version, version);
      assert.equal(report.verdict, 'fail');
      assert.ok(report.changed_files_count > 0, version + ': changed-files count is missing');
      assert.equal(report.attribution.dead_code_introduced, 1);
      assert.equal(report.attribution.dead_code_inherited, 0);
      const classified = classifyAudit(report, run.status, baseRef, headRef, version);
      assert.equal(classified.label, 'Introduced findings', version + ': ' + classified.reason + ' report=' + JSON.stringify({ summary: report.summary, attribution: report.attribution, dead_code: report.dead_code, health: report.health, duplication: report.duplication, diff_risk: report.diff_risk }));
      const input = path('report-' + version + '.json');
      const output = path('raw-' + version + '.json');
      writeFileSync(input, run.stdout);
      const retained = spawnSync(process.execPath, [script, input, String(run.status), path('context.json'), output, path('diagnostics.txt'), version], { encoding: 'utf8', env, cwd: dir });
      assert.equal(retained.status, 0, retained.stderr + retained.stdout);
      assert.equal(readFileSync(output, 'utf8'), run.stdout);
      assert.match(retained.stdout, /Dead code \| 1 \| 0/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
