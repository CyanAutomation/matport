import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CANARY_ID = 'synthetic-isolation-canary';
const PILOT_EMAIL = 'synthetic-pilot@example.test';
const CANARY_EMAIL = 'synthetic-canary@example.test';

function quote(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

// The same statements are used by the hosted operator and the disposable D1 test.
// Password hashes and the canonical ID must be supplied privately for each run.
export function buildHostedRehearsalSeed({ canonicalId, pilotPasswordHash, canaryPasswordHash, now }) {
  if (typeof canonicalId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(canonicalId) ||
      !Number.isSafeInteger(now) || now <= 0 ||
      ![pilotPasswordHash, canaryPasswordHash].every((hash) => typeof hash === 'string' && hash.length >= 32 && hash.length <= 1024)) {
    throw new Error('A synthetic canonical UUID, timestamp and password hashes are required');
  }
  const id = quote(canonicalId);
  const canary = quote(CANARY_ID);
  function userStatements(userId, email, name, hash) {
    return [
      `INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (${quote(userId)},${quote(name)},${quote(email)},1,${now},${now}) ON CONFLICT(id) DO NOTHING;`,
      `INSERT INTO account (id,accountId,providerId,userId,password,createdAt,updatedAt) VALUES (${quote(`credential:${userId}`)},${quote(userId)},'credential',${quote(userId)},${quote(hash)},${now},${now}) ON CONFLICT(id) DO NOTHING;`,
    ];
  }
  const app = [
    ...userStatements(CANARY_ID, CANARY_EMAIL, 'Synthetic Canary', canaryPasswordHash),
    // Migration 0005 creates the canary's app_users and auth_identities rows.
    `INSERT INTO rehearsal_protected_identity (id,email) VALUES (${id},${quote(PILOT_EMAIL)}) ON CONFLICT(id) DO NOTHING;`,
    // The pilot has no legacy user row, so its mapping is seeded explicitly.
    `INSERT INTO app_users (id,created_at,updated_at) VALUES (${id},${now},${now}) ON CONFLICT(id) DO NOTHING;`,
    `INSERT INTO auth_identities (id,app_user_id,provider,provider_subject,created_at) VALUES (${quote(`better-auth:${canonicalId}`)},${id},'better-auth',${id},${now}) ON CONFLICT(provider,provider_subject) DO NOTHING;`,
    ...[[id, { theme: 'light', rehearsalLabel: 'account-a-original' }], [canary, { theme: 'dark', privateCanary: 'account-b-secret', gitHub: { config: { owner: 'synthetic-rehearsal', repo: 'legacy-history-fixture', branch: 'main' } } }]]
      .map(([userId, preferences]) => `INSERT INTO user_preferences (user_id,preferences_json,revision,updated_at) VALUES (${userId},${quote(JSON.stringify(preferences))},1,${now}) ON CONFLICT(user_id) DO NOTHING;`),
    `INSERT INTO plugin_enabled_overrides (user_id,plugin_id,enabled,updated_at) VALUES (${id},'synthetic-plugin',1,${now}) ON CONFLICT(user_id,plugin_id) DO NOTHING;`,
  ];
  const session = { id: 'synthetic-keiko-session-existing', date: '2025-11-30', category: 'Technical', effort: 3,
    techniques: ['O-soto-gari'], description: 'Synthetic existing Keiko session' };
  return {
    identity: userStatements(canonicalId, PILOT_EMAIL, 'Synthetic Pilot', pilotPasswordHash).join('\n'),
    app: app.join('\n'),
    keiko: `INSERT INTO sessions (user_id,id,session_date,category,effort,payload,revision,created_at,updated_at) VALUES (${id},${quote(session.id)},'2025-11-30','Technical',3,${quote(JSON.stringify(session))},2,'2025-11-30T12:00:00.000Z','2025-11-30T12:00:00.000Z') ON CONFLICT(user_id,id) DO NOTHING;`,
  };
}

// Write SQL only into a new private directory. Input is a private JSON file.
async function main() {
  const [input, directory, ...extra] = process.argv.slice(2);
  if (!input || !directory || extra.length) throw new Error('Expected private JSON input and a new output directory');
  const seed = buildHostedRehearsalSeed(JSON.parse(await readFile(input, 'utf8')));
  await mkdir(directory, { mode: 0o700 });
  for (const [name, sql] of Object.entries(seed)) {
    await writeFile(path.join(directory, `${name}.sql`), sql, { mode: 0o600, flag: 'wx' });
  }
  process.stdout.write('Synthetic seed files created in the private output directory.\n');
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(() => { process.stderr.write('Synthetic seed generation failed.\n'); process.exitCode = 1; });
}
