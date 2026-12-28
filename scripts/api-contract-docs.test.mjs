import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const contract = read('../docs/api-contract.md');
const exchangeSource = read('../src/keiko-token-exchange.ts');
const authSource = read('../src/auth.ts');
const workerSource = read('../src/index.ts');

function documentedExchangeErrors() {
  const heading = contract.indexOf('### Exchange error responses');
  assert.notEqual(heading, -1, 'the contract must include the exchange error table');
  const afterHeading = contract.slice(heading);
  const nextHeading = afterHeading.slice(4).search(/\n#{1,3} /);
  const section = nextHeading < 0 ? afterHeading : afterHeading.slice(0, nextHeading + 4);
  const table = section.split('\n').filter((line) => line.startsWith('|'));
  return new Set(table.slice(2).map((row) => {
    const cells = row.split('|').slice(1, -1).map((cell) => cell.trim());
    return `${cells[0]}|${cells[1]?.replaceAll('`', '')}|${cells[2] ?? ''}`;
  }));
}

function implementedExchangeErrors() {
  const mappings = new Set();
  const responsePattern = /code: '([A-Z_]+)', message: '([^']*)'\s*\},\s*\{\s*status:\s*(\d+)/g;
  for (const match of exchangeSource.matchAll(responsePattern)) {
    mappings.add(`${match[3]}|${match[1]}|${match[2]}`);
  }
  assert.ok(mappings.size > 0, 'the handler scan must find coded exchange responses');
  return mappings;
}

test('documents current auth and exchange entry points from implementation', () => {
  const tokenPath = exchangeSource.match(/export const KEIKO_TOKEN_PATH = '([^']+)'/)?.[1];
  assert.ok(tokenPath, 'the exchange route path must remain exported');
  assert.ok(contract.includes(`POST ${tokenPath}`));

  for (const route of [
    'GET /api/auth/token',
    'GET /api/auth/jwks',
    'GET /api/auth/get-session',
    'POST /api/auth/sign-in/email',
    'POST /api/auth/sign-out',
    'POST /api/auth/update-user',
    'GET /api/auth/passkey/generate-authenticate-options',
    'POST /api/auth/passkey/verify-authentication',
    'GET /api/auth/passkey/list-user-passkeys',
    'GET /api/auth/passkey/generate-register-options',
    'POST /api/auth/passkey/verify-registration',
    'POST /api/auth/passkey/update-passkey',
    'POST /api/auth/passkey/delete-passkey',
    'POST /api/auth/request-password-reset',
    'POST /api/auth/reset-password',
  ]) {
    assert.ok(contract.includes(route), `missing route ${route}`);
  }

  assert.ok(authSource.includes("expirationTime: '15m'"));
  assert.ok(authSource.includes('issuer: environment.AUTH_ISSUER'));
  assert.ok(authSource.includes('audience: environment.AUTH_AUDIENCE'));
  assert.ok(workerSource.includes("AUTH_SIGNUP_ENABLED !== 'true'"));
  assert.ok(contract.includes('AUTH_SIGNUP_ENABLED'));
  assert.ok(contract.includes('PILOT_PASSKEY_DISABLED'));
  assert.ok(contract.includes('/__pilot/mailbox'));
  assert.ok(exchangeSource.includes("const KEIKO_AUDIENCE = 'keiko-dojo-api'"));
  assert.ok(exchangeSource.includes("const KEIKO_READ_SCOPE = 'sessions:read'"));
  assert.ok(contract.includes('keiko-dojo-api'));
  assert.ok(contract.includes('sessions:read'));
});

test('keeps every documented exchange error response in sync with the handler', () => {
  assert.deepEqual(documentedExchangeErrors(), implementedExchangeErrors());
});
