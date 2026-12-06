import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const path = resolve('.dev.vars');
let contents = existsSync(path) ? readFileSync(path, 'utf8') : '';
let changed = false;

if (!/^BETTER_AUTH_SECRET=/m.test(contents)) {
  contents += `${contents && !contents.endsWith('\n') ? '\n' : ''}BETTER_AUTH_SECRET=${randomBytes(32).toString('base64url')}\n`;
  changed = true;
}

if (/^AUTH_EMAIL_MODE=/m.test(contents)) {
  const withLocalEmailMode = contents.replace(
    /^AUTH_EMAIL_MODE=.*$/m,
    'AUTH_EMAIL_MODE=local-fake',
  );
  changed ||= withLocalEmailMode !== contents;
  contents = withLocalEmailMode;
} else {
  contents += `${contents && !contents.endsWith('\n') ? '\n' : ''}AUTH_EMAIL_MODE=local-fake\n`;
  changed = true;
}

if (changed) {
  writeFileSync(path, contents, { mode: 0o600 });
  chmodSync(path, 0o600);
  console.log('Prepared ignored .dev.vars with local-only auth settings');
} else {
  console.log('Using existing ignored .dev.vars with local-only auth settings');
}
