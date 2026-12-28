import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const root = new URL('../', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, root), 'utf8'));
const nativePackages = [
  '@fallow-cli/darwin-arm64', '@fallow-cli/darwin-x64',
  '@fallow-cli/linux-arm64-gnu', '@fallow-cli/linux-arm64-musl',
  '@fallow-cli/linux-x64-gnu', '@fallow-cli/linux-x64-musl',
  '@fallow-cli/win32-arm64-msvc', '@fallow-cli/win32-x64-msvc',
];

test('Fallow v4 and retained v3 CLIs stay exactly pinned with integrity-locked platform binaries', () => {
  const packageJson = read('package.json');
  const lock = read('package-lock.json');
  assert.equal(packageJson.devDependencies.fallow, '4.0.1');
  assert.equal(packageJson.devDependencies['fallow-legacy'], 'npm:fallow@3.59.1');
  assert.equal(lock.packages['node_modules/fallow'].version, '4.0.1');
  assert.match(lock.packages['node_modules/fallow'].integrity, /^sha512-/);
  assert.equal(lock.packages['node_modules/fallow-legacy'].version, '3.59.1');
  assert.match(lock.packages['node_modules/fallow-legacy'].integrity, /^sha512-/);
  for (const name of nativePackages) {
    const modern = lock.packages['node_modules/' + name];
    const legacy = lock.packages['node_modules/fallow-legacy/node_modules/' + name];
    assert.equal(modern.version, '4.0.1', name + ' v4');
    assert.match(modern.integrity, /^sha512-/);
    assert.equal(legacy.version, '3.59.1', name + ' v3');
    assert.match(legacy.integrity, /^sha512-/);
  }
});

test('the v4 audit uses a preserve-v3-defaults config and the legacy entry points keep v3 unchanged', () => {
  const packageJson = read('package.json');
  const v3 = read('.fallowrc.json');
  const v4 = read('.fallowrc.v4.json');
  assert.equal(packageJson.scripts['fallow:legacy:audit'].startsWith('node node_modules/fallow-legacy/bin/fallow audit '), true);
  assert.equal(packageJson.scripts['fallow:staged'].startsWith('node node_modules/fallow-legacy/bin/fallow audit --staged '), true);
  assert.match(packageJson.scripts['fallow:audit'], /^fallow audit --config \.fallowrc\.v4\.json /);
  assert.deepEqual(v4.entry, v3.entry);
  assert.deepEqual(v4.ignorePatterns, v3.ignorePatterns);
  assert.equal(v4.rules['high-cognitive-complexity'], 'error');
  assert.equal(v4.rules['high-cyclomatic-complexity'], 'error');
  assert.equal(v4.duplication.tests.ignore, false);
  assert.deepEqual(v4.duplication.ignore, ['**/*.test.*', '**/*.spec.*', '**/__tests__/**', '**/__mocks__/**']);
});
