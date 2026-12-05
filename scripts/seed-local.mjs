import { hashPassword } from 'better-auth/crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const userId = 'matport-local-synthetic-user';
const email = 'synthetic-existing-user@example.test';
const password = 'local-synthetic-password-123';
const now = Date.now();
const passwordHash = await hashPassword(password);
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const sql = [
  `INSERT OR IGNORE INTO user (id, name, email, emailVerified, image, createdAt, updatedAt) VALUES (${quote(userId)}, 'Synthetic Existing User', ${quote(email)}, 1, NULL, ${now}, ${now});`,
  `INSERT OR IGNORE INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (${quote(`account-${userId}`)}, ${quote(userId)}, 'credential', ${quote(userId)}, ${quote(passwordHash)}, ${now}, ${now});`,
].join('\n');

mkdirSync('.wrangler', { recursive: true });
const seedPath = resolve('.wrangler/local-seed.sql');
writeFileSync(seedPath, sql, { mode: 0o600 });
const wranglerPath = resolve('node_modules/.bin/wrangler');
const result = spawnSync(
  wranglerPath,
  ['d1', 'execute', 'matport-local', '--local', '--file', seedPath],
  { stdio: 'inherit' },
);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
console.log(`Seeded local synthetic account ${email}; password: ${password}`);
