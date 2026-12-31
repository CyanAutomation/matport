import { readFile, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';

const names = ['AUTH_SIGNIN_LIMITER', 'AUTH_REGISTRATION_LIMITER'];
const configKeys = new Set([
  'name', 'main', 'compatibility_date', 'compatibility_flags', 'workers_dev',
  'preview_urls', 'observability', 'vars', 'd1_databases', 'ratelimits',
]);
const check = (...conditions) => {
  if (!conditions.every(Boolean)) throw new Error('invalid_legacy_rate_limit_scope');
};
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const namespace = value => typeof value === 'string' && /^[1-9]\d*$/.test(value) &&
  Number.isSafeInteger(Number(value));
const label = value => typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value);
const iso = value => Number.isFinite(value) && new Date(value).toISOString().replace('.000Z', 'Z');

function checkWindow(vars) {
  const run = vars.MATPORT_REHEARSAL_RUN_ID;
  check(typeof run === 'string', /^\d{8}-\d{4}$/.test(run));
  const startText = `${run.slice(0, 4)}-${run.slice(4, 6)}-${run.slice(6, 8)}T${run.slice(9, 11)}:${run.slice(11, 13)}:00Z`;
  const start = Date.parse(startText);
  const endText = vars.MATPORT_REHEARSAL_EXPIRES_AT;
  const end = Date.parse(endText ?? '');
  check(iso(start) === startText, typeof endText === 'string', iso(end) === endText);
  check(end > start, end - start <= 30 * 60_000);
}

function checkHost(config) {
  const vars = config.vars;
  const run = vars.MATPORT_REHEARSAL_RUN_ID;
  const subdomain = vars.MATPORT_REHEARSAL_WORKERS_SUBDOMAIN;
  const team = vars.MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG;
  check(label(subdomain), label(team));
  check(vars.MATMETRICS_AUTH_PUBLIC_URL === `https://${config.name}.${subdomain}.workers.dev`);
  check(vars.MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME === `matport-gate-${run}`);
  const host = vars.MATMETRICS_AUTH_RP_ID;
  const prefix = `matport-gate-${run}-`;
  const suffix = `-${team}.vercel.app`;
  check(typeof host === 'string');
  check(host.startsWith(prefix), host.endsWith(suffix), /^[a-z0-9]+$/.test(host.slice(prefix.length, -suffix.length)));
  check(vars.MATMETRICS_AUTH_FRONTEND_ORIGIN === `https://${host}`);
}

function checkDatabase(databases, run) {
  check(Array.isArray(databases));
  check(databases.length === 1);
  const db = databases[0];
  check(record(db));
  check(db.binding === 'DB', db.database_name === `matport-gate-app-db-${run}`);
  check(/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(db.database_id));
}

function checkScope(config) {
  check(record(config));
  check(Object.keys(config).every(key => configKeys.has(key)), record(config.vars));
  const vars = config.vars;
  check(!Object.keys(vars).some(key => /(?:_SECRET|_PASSWORD|_TOKEN|_API_KEY|_CANONICAL_ID)$/i.test(key)));
  checkWindow(vars);
  check(config.name === `matport-gate-legacy-${vars.MATPORT_REHEARSAL_RUN_ID}`);
  check(typeof config.main === 'string', config.main.length > 0);
  check(config.workers_dev === true, config.preview_urls === false);
  check(vars.ENVIRONMENT === 'pilot', vars.VERCEL_ENV === 'preview');
  check(vars.MATMETRICS_REHEARSAL_FAKE_EMAILS === 'true');
  check(['pilot', 'rollback'].includes(vars.MATPORT_ONE_ACCOUNT_GATE_MODE));
  checkHost(config);
  checkDatabase(config.d1_databases, vars.MATPORT_REHEARSAL_RUN_ID);
}

export function configureLegacyRateLimits(config, ids) {
  checkScope(config);
  check(namespace(ids?.signIn), namespace(ids?.registration), ids.signIn !== ids.registration);
  const ratelimits = [
    { name: names[0], namespace_id: ids.signIn, simple: { limit: 30, period: 60 } },
    { name: names[1], namespace_id: ids.registration, simple: { limit: 10, period: 60 } },
  ];
  check(config.ratelimits === undefined || isDeepStrictEqual(config.ratelimits, ratelimits));
  return { ...config, ratelimits };
}

function checkBinding(limit, bindings) {
  const matches = bindings.filter(binding => binding?.name === limit.name);
  check(matches.length === 1);
  const binding = matches[0];
  check(binding.type === 'ratelimit', binding.namespace_id === limit.namespace_id);
  check(binding.simple?.limit === limit.simple.limit, binding.simple?.period === limit.simple.period);
}

function expectedLimits(config) {
  check(Array.isArray(config.ratelimits));
  check(config.ratelimits.length === 2);
  const [signIn, registration] = config.ratelimits;
  return configureLegacyRateLimits(config, {
    signIn: signIn?.namespace_id, registration: registration?.namespace_id,
  }).ratelimits;
}

function settingsBindings(settings) {
  check(record(settings));
  check(settings.success === undefined || settings.success === true);
  const bindings = (settings.result ?? settings).bindings;
  check(Array.isArray(bindings));
  return bindings;
}

export function verifyLegacyRateLimits(config, settings) {
  checkScope(config);
  const expected = expectedLimits(config);
  const bindings = settingsBindings(settings);
  for (const limit of expected) checkBinding(limit, bindings);
  return true;
}

async function configureFile(input, output, signIn, registration) {
  const config = JSON.parse(await readFile(input, 'utf8'));
  const result = configureLegacyRateLimits(config, { signIn, registration });
  await writeFile(output, JSON.stringify(result, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
}

async function verifyFiles(input, settingsFile) {
  const config = JSON.parse(await readFile(input, 'utf8'));
  const settings = JSON.parse(await readFile(settingsFile, 'utf8'));
  verifyLegacyRateLimits(config, settings);
}

async function main(args) {
  const [mode, ...parameters] = args;
  const commands = {
    configure: { count: 4, execute: configureFile },
    verify: { count: 2, execute: verifyFiles },
  };
  const command = commands[mode];
  check(command?.count === parameters.length);
  await command.execute(...parameters);
  console.log('Legacy rate limit configuration verified.');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(() => {
    console.error('Legacy rate limit configuration rejected.');
    process.exitCode = 1;
  });
}
