import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REHEARSAL_EMAIL = 'passkey-rehearsal@example.test';
export const MATMETRICS_DATABASE = 'matmetrics-auth-rehearsal';
export const MATPORT_DATABASE = 'matport-auth-rehearsal';

const userColumns = ['id', 'name', 'email', 'emailVerified', 'image', 'createdAt', 'updatedAt'];
const passkeyColumns = ['id', 'name', 'publicKey', 'userId', 'credentialID', 'counter', 'deviceType', 'backedUp', 'transports', 'createdAt', 'aaguid'];

function sqlValue(value) {
  if (value === null) return 'NULL';
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
  throw new Error('A rehearsal row contained an unsupported value');
}

function selectOne(query, sql, description) {
  const rows = query(sql);
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error(`Expected one ${description}`);
  return rows[0];
}

function accountIdIsSafe(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export async function transferSyntheticPasskeyRecord({ source, target, accountId }) {
  if (!accountIdIsSafe(accountId)) throw new Error('MATPORT_REHEARSAL_ACCOUNT_ID is invalid');

  const user = selectOne(
    source.query,
    `SELECT id,name,email,emailVerified,image,createdAt,updatedAt FROM user WHERE id=${sqlValue(accountId)} AND email=${sqlValue(REHEARSAL_EMAIL)}`,
    'verified synthetic user',
  );
  if (user.id !== accountId || user.email !== REHEARSAL_EMAIL || user.emailVerified !== 1) {
    throw new Error('The source does not contain the expected verified synthetic account');
  }

  const identity = selectOne(
    source.query,
    `SELECT app_user_id,provider,provider_subject FROM auth_identities WHERE provider='better-auth' AND provider_subject=${sqlValue(accountId)}`,
    'canonical identity mapping',
  );
  if (identity.app_user_id !== accountId || identity.provider_subject !== accountId) {
    throw new Error('The source canonical identity does not match the synthetic account');
  }

  const passkey = selectOne(
    source.query,
    `SELECT id,name,publicKey,userId,credentialID,counter,deviceType,backedUp,transports,createdAt,aaguid FROM passkey WHERE userId=${sqlValue(accountId)}`,
    'public passkey record',
  );
  if (
    passkey.userId !== accountId ||
    typeof passkey.id !== 'string' || !passkey.id ||
    typeof passkey.publicKey !== 'string' || !passkey.publicKey ||
    typeof passkey.credentialID !== 'string' || !passkey.credentialID
  ) throw new Error('The source public passkey record is invalid');

  const targetState = selectOne(
    target.query,
    'SELECT (SELECT count(*) FROM user) AS users,(SELECT count(*) FROM passkey) AS passkeys,(SELECT count(*) FROM session) AS sessions,(SELECT count(*) FROM account) AS accounts',
    'empty target state',
  );
  if (Object.values(targetState).some((count) => count !== 0)) {
    throw new Error('The MatPort rehearsal D1 is not empty');
  }

  const userSql = `INSERT INTO user (${userColumns.join(',')}) VALUES (${userColumns.map((column) => sqlValue(user[column])).join(',')})`;
  const passkeySql = `INSERT INTO passkey (${passkeyColumns.join(',')}) VALUES (${passkeyColumns.map((column) => sqlValue(passkey[column])).join(',')})`;
  await target.execute(`${userSql};\n${passkeySql};`);

  const transferred = selectOne(
    target.query,
    `SELECT count(*) AS records FROM user JOIN passkey ON passkey.userId=user.id WHERE user.id=${sqlValue(accountId)} AND user.email=${sqlValue(REHEARSAL_EMAIL)} AND passkey.id=${sqlValue(passkey.id)} AND passkey.publicKey=${sqlValue(passkey.publicKey)} AND passkey.credentialID=${sqlValue(passkey.credentialID)}`,
    'transferred account and passkey check',
  );
  const targetAuth = selectOne(
    target.query,
    `SELECT (SELECT count(*) FROM session WHERE userId=${sqlValue(accountId)}) AS sessions,(SELECT count(*) FROM account WHERE userId=${sqlValue(accountId)}) AS accounts`,
    'target auth-data check',
  );
  if (transferred.records !== 1 || targetAuth.sessions !== 0 || targetAuth.accounts !== 0) {
    throw new Error('The transfer did not preserve the isolated identity contract');
  }

  return { identities: 1, passkeyRecords: 1 };
}

function parseWranglerRows(output) {
  let parsed;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error('Wrangler did not return machine-readable D1 output');
  }
  const candidates = [];
  const visit = (value) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (value && typeof value === 'object') {
      if (Array.isArray(value.results)) candidates.push(value.results);
      Object.values(value).forEach(visit);
    }
  };
  visit(parsed);
  if (candidates.length !== 1) throw new Error('Wrangler returned an unexpected D1 result shape');
  return candidates[0];
}

function makeRemoteDatabase(databaseName, wranglerPath) {
  return {
    query(sql) {
      const result = spawnSync(process.execPath, [wranglerPath, 'd1', 'execute', databaseName, '--remote', '--json', '--command', sql], {
        cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
        encoding: 'utf8',
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
        maxBuffer: 1024 * 1024,
      });
      if (result.error || result.status !== 0) throw new Error('Remote D1 query failed; output was suppressed');
      return parseWranglerRows(result.stdout);
    },
    async execute(sql) {
      const directory = await mkdtemp(path.join(os.tmpdir(), 'matport-passkey-transfer-'));
      const file = path.join(directory, 'transfer.sql');
      try {
        await writeFile(file, sql, { mode: 0o600 });
        const result = spawnSync(process.execPath, [wranglerPath, 'd1', 'execute', databaseName, '--remote', '--file', file], {
          cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
          encoding: 'utf8',
          env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
          maxBuffer: 1024 * 1024,
        });
        if (result.error || result.status !== 0) throw new Error('Remote D1 transfer failed; output was suppressed');
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}

async function main() {
  if (!process.argv.includes('--execute')) {
    process.stdout.write('Prepared remote transfer. Re-run with --execute after both disposable D1s pass preflight.\n');
    return;
  }
  const accountId = process.env.MATPORT_REHEARSAL_ACCOUNT_ID;
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const wrangler = path.join(root, 'node_modules/wrangler/bin/wrangler.js');
  const result = await transferSyntheticPasskeyRecord({
    source: makeRemoteDatabase(MATMETRICS_DATABASE, wrangler),
    target: makeRemoteDatabase(MATPORT_DATABASE, wrangler),
    accountId,
  });
  process.stdout.write(`Manual transfer passed: ${result.identities} synthetic identity and ${result.passkeyRecords} public passkey record.\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : 'Unknown transfer error';
    process.stderr.write(`Manual transfer stopped: ${message}\n`);
    process.exitCode = 1;
  });
}
