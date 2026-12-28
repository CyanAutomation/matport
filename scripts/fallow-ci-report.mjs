import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { validatePullRequestContext } from './fallow-pr-context.mjs';

const exactSha = /^[0-9a-f]{40}$/;
const count = value => Number.isSafeInteger(value) && value >= 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
const v3Counts = [
  'dead_code_introduced', 'dead_code_inherited',
  'complexity_introduced', 'complexity_inherited', 'complexity_worsened',
  'duplication_introduced', 'duplication_inherited', 'duplication_demoted',
  'styling_introduced', 'styling_inherited', 'diff_risk_introduced',
];
const v4Counts = [
  ...v3Counts,
  'invalid_suppression_marker_introduced', 'invalid_suppression_marker_inherited',
  'invalid_threshold_override_introduced', 'invalid_threshold_override_inherited',
];
const v3SummaryCounts = ['dead_code_issues', 'complexity_findings', 'duplication_clone_groups'];
const v4SummaryCounts = [
  'dead_code_findings', 'complexity_findings', 'duplication_clone_groups',
  'invalid_suppression_marker_findings', 'invalid_threshold_override_findings', 'total_findings',
];

function matchesHead(value, head) {
  return typeof value === 'string' && /^[0-9a-f]{7,40}$/.test(value) && head.startsWith(value);
}

function hasValidAttribution(attribution, required) {
  return record(attribution) && attribution.gate === 'new-only'
    && required.every(key => count(attribution[key]));
}

function isGateOutcome(outcome) {
  return record(outcome) && ['pass', 'warn', 'fail', 'skipped'].includes(outcome.status)
    && typeof outcome.enforced === 'boolean';
}

function hasValidGateOutcomes(report, status) {
  const gates = report.gate_outcomes;
  if (!record(gates) || !Object.values(gates).every(isGateOutcome)) return false;
  const verdictGate = gates['audit-verdict'];
  const enforcedFailure = Object.entries(gates).some(([key, outcome]) =>
    key !== 'audit-verdict' && outcome.enforced && ['fail', 'skipped'].includes(outcome.status));
  return verdictGate?.status === report.verdict && verdictGate?.enforced === true && !enforcedFailure
    && status === (report.verdict === 'fail' ? 1 : 0);
}

function reviewGateStatuses(report) {
  return Object.entries(report.gate_outcomes)
    .filter(([name, outcome]) => name !== 'audit-verdict' && outcome.status !== 'pass')
    .map(([name, outcome]) => name + '=' + outcome.status);
}

function hasV3DeadCode(report) {
  const item = report.dead_code;
  return record(item) && Number.isSafeInteger(item.schema_version) && item.version === '3.59.1'
    && count(item.total_issues) && record(item.summary) && item.summary.total_issues === item.total_issues
    && count(item.summary.total_issues) && Array.isArray(item.workspace_diagnostics)
    && report.summary.dead_code_issues === item.total_issues;
}

function hasV3Complexity(report) {
  const item = report.complexity;
  return record(item) && Number.isSafeInteger(item.schema_version)
    && record(item.summary) && Array.isArray(item.findings);
}

function hasV3Duplication(report) {
  const item = report.duplication;
  return record(item) && Number.isSafeInteger(item.schema_version)
    && Array.isArray(item.clone_groups) && record(item.stats) && count(item.stats.clone_groups)
    && report.summary.duplication_clone_groups === item.stats.clone_groups;
}

function hasV3Summary(report) {
  return record(report.summary) && v3SummaryCounts.every(key => count(report.summary[key]));
}

function hasV3ZeroDelta(report) {
  return v3Counts.every(key => report.attribution[key] === 0)
    && v3SummaryCounts.every(key => report.summary[key] === 0);
}

function hasV3Shape(report) {
  if (!hasV3Summary(report)) return false;
  if (report.changed_files_count === 0) return hasV3ZeroDelta(report);
  return hasV3DeadCode(report) && hasV3Complexity(report) && hasV3Duplication(report);
}

function hasV4DeadCode(item) {
  return record(item) && item.schema_version === 1 && item.version === '4.0.1'
    && count(item.total_findings) && record(item.summary)
    && item.summary.total_findings === item.total_findings && count(item.summary.total_findings)
    && Array.isArray(item.findings);
}

function hasV4Health(item) {
  return record(item) && item.schema_version === 1 && record(item.summary)
    && count(item.summary.total_findings) && Array.isArray(item.sections) && Array.isArray(item.findings);
}

function hasV4Duplication(item) {
  return record(item) && item.schema_version === 1 && record(item.stats)
    && count(item.stats.clone_groups) && record(item.summary) && count(item.summary.total_findings)
    && Array.isArray(item.near_clone_groups) && Array.isArray(item.clone_families) && Array.isArray(item.findings);
}

function hasV4Architecture(item) {
  return record(item) && item.schema_version === 1 && count(item.total_findings)
    && record(item.summary) && item.summary.total_findings === item.total_findings
    && Array.isArray(item.findings);
}

function hasV4DiffRisk(item) {
  return item === undefined || record(item) && Array.isArray(item.findings);
}

function hasV4Sections(report) {
  const deadCode = report.dead_code;
  const duplication = report.duplication;
  const diffRisk = report.diff_risk;
  if (!hasV4SectionShapes(report)) return false;
  return hasV4SectionTotals(report, deadCode, duplication) && hasV4DiffRiskCount(report, diffRisk);
}

function hasV4SectionShapes(report) {
  return [
    hasV4DeadCode(report.dead_code), hasV4Health(report.health), hasV4Duplication(report.duplication),
    hasV4Architecture(report.architecture), hasV4DiffRisk(report.diff_risk),
  ].every(Boolean);
}

function hasV4SectionTotals(report, deadCode, duplication) {
  return report.summary.dead_code_findings === deadCode.total_findings
    && report.summary.duplication_clone_groups === duplication.stats.clone_groups;
}

function hasV4DiffRiskCount(report, diffRisk) {
  if (!record(report.attribution)) return false;
  const introduced = (diffRisk?.findings ?? []).filter(finding => finding?.introduced === true).length;
  return report.attribution.diff_risk_introduced === introduced;
}

function hasV4Summary(report) {
  const summary = report.summary;
  return record(summary) && v4SummaryCounts.every(key => count(summary[key]))
    && typeof summary.dead_code_has_errors === 'boolean'
    && (summary.max_cyclomatic === null || count(summary.max_cyclomatic)) && record(summary.by_rule);
}

function hasV4TypeAware(report) {
  const typeAware = report.type_aware;
  const validVersion = typeAware?.enabled
    ? typeof typeAware.version === 'string' && Boolean(typeAware.version)
    : typeAware?.version === null;
  return record(typeAware) && typeof typeAware.enabled === 'boolean' && validVersion
    && (report.workspace_diagnostics === undefined || Array.isArray(report.workspace_diagnostics));
}

function hasV4ZeroDelta(report) {
  return [
    hasZeroCounts(report.attribution, v4Counts), hasZeroCounts(report.summary, v4SummaryCounts),
    hasOptionalZero(report.dead_code, item => item.total_findings),
    hasOptionalZero(report.health, item => item.summary?.total_findings),
    hasOptionalZero(report.duplication, item => item.stats?.clone_groups),
    hasOptionalZero(report.diff_risk, item => item.findings?.length),
  ].every(Boolean);
}

function hasZeroCounts(source, keys) {
  return record(source) && keys.every(key => source[key] === 0);
}

function hasOptionalZero(section, readCount) {
  return section === undefined || record(section) && readCount(section) === 0;
}

function hasV4Shape(report) {
  if (!hasV4Summary(report) || !hasV4TypeAware(report)) return false;
  if (report.exit_code !== (report.verdict === 'fail' ? 1 : 0)) return false;
  if (report.changed_files_count === 0) return hasV4ZeroDelta(report);
  return Array.isArray(report.workspace_diagnostics) && hasV4Sections(report);
}

function hasDegradedAnalysis(report, version) {
  const diagnostics = version === '3.59.1'
    ? list(report.dead_code?.workspace_diagnostics)
    : list(report.workspace_diagnostics);
  return diagnostics.some(diagnostic => diagnostic?.degrades_analysis === true);
}

function unmeasuredChecks(report, version) {
  const diagnostics = version === '3.59.1'
    ? list(report.dead_code?.workspace_diagnostics)
    : list(report.workspace_diagnostics);
  return [...new Set(diagnostics
    .filter(diagnostic => ['boundaries-not-configured', 'rule-packs-not-configured'].includes(diagnostic?.kind))
    .map(diagnostic => diagnostic.kind))];
}

function hasReviewCounts(report, version) {
  const keys = [
    'dead_code_introduced', 'complexity_introduced', 'complexity_worsened',
    'duplication_introduced', 'styling_introduced', 'diff_risk_introduced',
  ];
  if (version === '4.0.1') keys.push('invalid_suppression_marker_introduced', 'invalid_threshold_override_introduced');
  return keys.some(key => report.attribution[key] > 0);
}

function auditEnvelope(report, base, head, version) {
  return [
    hasAuditIdentity(report), hasAuditProtocol(report, version), hasAuditVerdict(report),
    hasAuditComparison(report, base, head), hasAuditAttribution(report, version), hasAuditShape(report, version),
  ].every(Boolean);
}

function hasAuditIdentity(report) {
  return report.kind === 'audit' && report.command === 'audit';
}

function hasAuditProtocol(report, version) {
  if (version === '3.59.1') return report.schema_version === 15;
  return report.protocol_version === 1 && report.schema_version === 1;
}

function hasAuditVerdict(report) {
  return ['pass', 'warn', 'fail'].includes(report.verdict) && count(report.changed_files_count);
}

function hasAuditComparison(report, base, head) {
  return report.base_ref === base && matchesHead(report.head_sha, head);
}

function hasAuditAttribution(report, version) {
  const keys = version === '3.59.1' ? v3Counts : v4Counts;
  return hasValidAttribution(report.attribution, keys);
}

function hasAuditShape(report, version) {
  return version === '3.59.1' ? hasV3Shape(report) : hasV4Shape(report);
}

function auditLabel(report, unmeasured, skipped, reviewGates, version) {
  if (report.verdict === 'fail') return 'Introduced findings';
  if (report.verdict === 'warn' || unmeasured.length || skipped.length || reviewGates.length || hasReviewCounts(report, version)) return 'Warnings';
  return 'Clean';
}

function auditReason(report, unmeasured, skipped, reviewGates) {
  if (report.verdict === 'fail') return 'The raw Fallow verdict is fail; the changed-code audit remains advisory.';
  if (unmeasured.length || skipped.length || reviewGates.length) return 'Some checks were not measured, skipped or non-pass; review those statuses.';
  if (report.verdict === 'warn') return 'The raw Fallow verdict is warn; review the reported findings.';
  return 'The raw Fallow verdict is pass.';
}

export function classifyAudit(report, status, base, head, expectedVersion = report?.version) {
  const error = reason => ({ label: 'Audit execution error', reason, exit: 2 });
  if (status !== 0 && status !== 1) {
    return error('Fallow exited with status ' + (Number.isSafeInteger(status) ? status : 'unknown') + '.');
  }
  if (!exactSha.test(base) || !exactSha.test(head)) return error('Invalid exact comparison SHA.');
  if (!record(report)) return error('Invalid or incomplete changed-code audit JSON.');
  if (!['3.59.1', '4.0.1'].includes(expectedVersion) || report.version !== expectedVersion) {
    return error('Fallow CLI version does not match the locked version.');
  }
  if (!auditEnvelope(report, base, head, expectedVersion)) return error('Invalid or incomplete changed-code audit JSON.');
  if (hasDegradedAnalysis(report, expectedVersion)) return error('Fallow reported degraded analysis; the audit is unverified.');
  if (!hasValidGateOutcomes(report, status)) return error('Fallow exit status or analysis gates disagree with the audit verdict.');
  const unmeasured = unmeasuredChecks(report, expectedVersion);
  const skipped = Object.entries(report.gate_outcomes).filter(([, outcome]) => outcome.status === 'skipped').map(([name]) => name);
  const reviewGates = reviewGateStatuses(report);
  return {
    label: auditLabel(report, unmeasured, skipped, reviewGates, expectedVersion),
    reason: auditReason(report, unmeasured, skipped, reviewGates),
    exit: 0, report, version: expectedVersion, processStatus: status, unmeasured, skipped, reviewGates,
  };
}

function displayIdentifier(value) {
  if (typeof value !== 'string' || !value) return 'unknown';
  return value.slice(0, 160).replace(/[^A-Za-z0-9_./ -]/gu,
    character => '\\u{' + character.codePointAt(0).toString(16) + '}');
}

function reportLocation(path, line) {
  const safePath = displayIdentifier(path);
  return '`' + safePath + (count(line) ? ':' + line : '') + '`';
}

function addExample(examples, value) {
  if (examples.length < 10) examples.push('- ' + value);
}

function v3DeadCodeExamples(report, examples) {
  for (const [rule, issues] of Object.entries(report.dead_code)) {
    if (!Array.isArray(issues)) continue;
    for (const issue of issues) {
      if (issue?.introduced === true) {
        addExample(examples, 'Introduced dead code (' + displayIdentifier(rule) + '): '
          + reportLocation(issue.path ?? issue.file, issue.line));
      }
    }
  }
}

function v3ComplexityExamples(report, examples) {
  for (const finding of list(report.complexity?.findings)) {
    if (finding?.introduced !== true && finding?.attribution !== 'worsened') continue;
    const label = finding.attribution === 'worsened' ? 'Worsened' : 'Introduced';
    addExample(examples, label + ' complexity: ' + reportLocation(finding.path, finding.line)
      + ' (' + displayIdentifier(finding.name) + ')');
  }
}

function v3DuplicationExamples(report, examples) {
  for (const group of list(report.duplication?.clone_groups)) {
    if (group?.introduced !== true) continue;
    const instances = list(group.instances).slice(0, 2);
    if (instances.length) {
      addExample(examples, 'Introduced duplication: '
        + instances.map(instance => reportLocation(instance?.file, instance?.start_line)).join(' and '));
    }
  }
}

function v4DeadCodeExample(finding) {
  const path = finding.location?.path ?? finding.details?.path;
  return 'Introduced dead code (' + displayIdentifier(finding.rule) + '): '
    + reportLocation(path, finding.location?.line);
}

function v4DeadCodeExamples(report, examples) {
  for (const finding of list(report.dead_code?.findings)) {
    if (finding?.details?.introduced === true) addExample(examples, v4DeadCodeExample(finding));
  }
}

function isWorsened(finding) {
  return finding?.attribution === 'worsened';
}

function isIntroducedOrWorsened(finding) {
  return finding?.introduced === true || isWorsened(finding);
}

function healthExample(finding) {
  const attribution = isWorsened(finding) ? 'Worsened' : 'Introduced';
  const path = finding.location?.path ?? finding.path;
  const line = finding.location?.line ?? finding.line;
  return attribution + ' health finding (' + displayIdentifier(finding.rule) + '): ' + reportLocation(path, line);
}

function v4HealthExamples(report, examples) {
  for (const finding of list(report.health?.findings)) {
    if (isIntroducedOrWorsened(finding)) addExample(examples, healthExample(finding));
  }
}

function v4DuplicationExample(finding) {
  const path = finding.location?.path ?? finding.details?.path;
  return 'Introduced duplication (' + displayIdentifier(finding.rule) + '): '
    + reportLocation(path, finding.location?.line);
}

function v4DuplicationExamples(report, examples) {
  for (const finding of list(report.duplication?.findings)) {
    if (finding?.details?.introduced === true) addExample(examples, v4DuplicationExample(finding));
  }
}

function v4DiffRiskExamples(report, examples) {
  for (const finding of list(report.diff_risk?.findings)) {
    if (finding?.introduced !== true) continue;
    addExample(examples, 'Introduced diff risk (' + displayIdentifier(finding.rule) + '): '
      + reportLocation(finding.path, finding.line));
  }
}

function findingExamples(report, version) {
  const examples = [];
  if (version === '3.59.1') {
    v3DeadCodeExamples(report, examples);
    v3ComplexityExamples(report, examples);
    v3DuplicationExamples(report, examples);
  } else {
    v4DeadCodeExamples(report, examples);
    v4HealthExamples(report, examples);
    v4DuplicationExamples(report, examples);
    v4DiffRiskExamples(report, examples);
  }
  return examples;
}

function summaryCount(attribution, key) {
  return count(attribution[key]) ? String(attribution[key]) : 'Not reported';
}

export function summarize(result) {
  const lines = ['## Fallow ' + result.version + ': ' + result.label, '', result.reason];
  if (!result.report) return lines.join('\n') + '\n';
  const { report } = result;
  lines.push('', 'Raw verdict: `' + report.verdict + '`; process exit: `' + result.processStatus + '`; changed files: `' + report.changed_files_count + '`.', '',
    '| Analysis | Introduced | Inherited | Worsened / demoted |', '| --- | ---: | ---: | ---: |');
  for (const [label, introduced, inherited, changed] of [
    ['Dead code', 'dead_code_introduced', 'dead_code_inherited', null],
    ['Complexity', 'complexity_introduced', 'complexity_inherited', 'complexity_worsened'],
    ['Duplication', 'duplication_introduced', 'duplication_inherited', 'duplication_demoted'],
    ['Styling', 'styling_introduced', 'styling_inherited', null],
  ]) {
    lines.push('| ' + label + ' | ' + summaryCount(report.attribution, introduced) + ' | '
      + summaryCount(report.attribution, inherited) + ' | '
      + (changed ? summaryCount(report.attribution, changed) : 'Not reported') + ' |');
  }
  for (const [label, key] of [
    ['Invalid suppression markers introduced', 'invalid_suppression_marker_introduced'],
    ['Invalid threshold overrides introduced', 'invalid_threshold_override_introduced'],
    ['Diff risks introduced', 'diff_risk_introduced'],
  ]) lines.push('', label + ': ' + summaryCount(report.attribution, key));
  if (result.unmeasured.length) lines.push('', 'Not measured: ' + result.unmeasured.map(displayIdentifier).join(', '));
  if (result.reviewGates?.length) lines.push('', 'Non-pass checks: ' + result.reviewGates.map(displayIdentifier).join(', '));
  if (result.skipped.length) lines.push('', 'Skipped checks: ' + result.skipped.map(displayIdentifier).join(', '));
  const examples = findingExamples(report, result.version);
  if (examples.length) lines.push('', 'Introduced or worsened examples:', '', ...examples);
  lines.push('', 'The raw Fallow JSON is retained in the seven-day CI artifact; the displayed counts were validated before use.');
  return lines.join('\n') + '\n';
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function readContext(file) {
  const context = JSON.parse(readFileSync(file, 'utf8'));
  const currentHead = git(['rev-parse', 'HEAD']);
  const repository = process.env.GITHUB_REPOSITORY || context?.target_repository;
  validatePullRequestContext(context, { currentHead, repository });
  git(['cat-file', '-e', context.target_sha + '^{commit}']);
  const mergeBases = git(['merge-base', '--all', currentHead, context.target_sha]).split('\n').filter(Boolean);
  if (mergeBases.length !== 1 || mergeBases[0] !== context.merge_base_sha) {
    throw new Error('PR context no longer has the same unique merge base.');
  }
  return context;
}

function hasUniqueHead(prefix, expected) {
  try {
    const matches = git(['rev-parse', '--disambiguate=' + prefix]).split('\n').filter(Boolean);
    return matches.length === 1 && matches[0] === expected;
  } catch {
    return false;
  }
}

function loadResult(reportFile, status, contextFile, expectedVersion) {
  try {
    const context = readContext(contextFile);
    const report = JSON.parse(readFileSync(reportFile, 'utf8'));
    const result = classifyAudit(report, /^\d+$/.test(status ?? '') ? Number(status) : 2,
      context.merge_base_sha, context.analyzed_head_sha, expectedVersion);
    if (result.report && !hasUniqueHead(result.report.head_sha, context.analyzed_head_sha)) {
      return { label: 'Audit execution error', reason: 'Reported head SHA does not uniquely resolve to the expected commit.', exit: 2 };
    }
    return result;
  } catch {
    return { label: 'Audit execution error', reason: 'Cannot read or validate the exact PR context and audit report.', exit: 2 };
  }
}

function retainRawReport(result, reportFile, artifact) {
  if (!artifact) return result;
  try {
    const raw = readFileSync(reportFile);
    writeFileSync(artifact, raw, { mode: 0o600, flag: 'wx' });
    return result;
  } catch {
    return { label: 'Audit execution error', reason: 'Cannot retain the complete raw Fallow report.', exit: 2 };
  }
}

function logProtected(value) {
  const token = randomUUID();
  console.log('::stop-commands::' + token);
  try { console.log(value); } finally { console.log('::' + token + '::'); }
}

function logDiagnostics(file) {
  try {
    const diagnostics = readFileSync(file, 'utf8');
    if (diagnostics) logProtected(diagnostics);
    return true;
  } catch {
    return false;
  }
}

function reporterArguments() {
  const [reportFile, status, contextFile, artifact, diagnostics, expectedVersion] = process.argv.slice(2);
  if (process.argv.length !== 8 || !['3.59.1', '4.0.1'].includes(expectedVersion)) {
    console.log('## Fallow: Audit execution error\n\nExpected report, status, context, raw-artifact, diagnostics and locked-version arguments.');
    process.exitCode = 2;
    return null;
  }
  return { reportFile, status, contextFile, artifact, diagnostics, expectedVersion };
}

function runReporter(args) {
  const retention = retainRawReport({}, args.reportFile, args.artifact);
  const diagnosticsRead = logDiagnostics(args.diagnostics);
  const result = retention.exit ? retention : diagnosticsRead
    ? loadResult(args.reportFile, args.status, args.contextFile, args.expectedVersion)
    : { label: 'Audit execution error', reason: 'Cannot read audit diagnostics.', exit: 2 };
  return { result, summary: summarize({ ...result, version: args.expectedVersion }) };
}

function writeStepSummary(summary) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary); }
  catch { console.log('::warning::Could not write Fallow job summary; verdict preserved in the audit log.'); }
}

function logResult(result, summary, version) {
  console.log(summary);
  writeStepSummary(summary);
  if (result.report) logProtected(JSON.stringify(result.report, null, 2));
  if (result.exit) console.log('::error::' + result.reason);
  else if (result.label !== 'Clean') console.log('::warning::Fallow ' + version + ' ' + result.label + '. Review the raw audit report.');
  process.exitCode = result.exit;
}

function main() {
  const args = reporterArguments();
  if (!args) return;
  const { result, summary } = runReporter(args);
  logResult(result, summary, args.expectedVersion);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
