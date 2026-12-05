import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const path = resolve('.dev.vars');
if (existsSync(path)) {
  console.log('Using existing ignored .dev.vars');
} else {
  const secret = randomBytes(32).toString('base64url');
  writeFileSync(path, `BETTER_AUTH_SECRET=${secret}\n`, {
    flag: 'wx',
    mode: 0o600,
  });
  console.log('Created ignored .dev.vars with a new local-only secret');
}
