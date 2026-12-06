import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const path = resolve('.dev.vars');
let contents = existsSync(path) ? readFileSync(path, 'utf8') : '';
let changed = false;

const withoutLocalEmailMode = contents.replace(/^AUTH_EMAIL_MODE=.*(?:\r?\n|$)/gm, '');
changed ||= withoutLocalEmailMode !== contents;
contents = withoutLocalEmailMode;

if (!/^BETTER_AUTH_SECRET=/m.test(contents)) {
  contents += `${contents && !contents.endsWith('\n') ? '\n' : ''}BETTER_AUTH_SECRET=${randomBytes(32).toString('base64url')}\n`;
  changed = true;
}

if (changed) {
  writeFileSync(path, contents, { mode: 0o600 });
  chmodSync(path, 0o600);
  console.log('Prepared ignored .dev.vars with a local-only Better Auth secret');
} else {
  console.log('Using existing ignored .dev.vars with a local-only Better Auth secret');
}
