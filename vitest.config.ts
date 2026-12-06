import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readD1Migrations } from '@cloudflare/vitest-plugin';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));
const testSecret = 'matport-only-vitest-secret-0123456789abcdef';

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: path.join(root, 'wrangler.jsonc') },
      miniflare: {
        bindings: {
          BETTER_AUTH_SECRET: testSecret,
          AUTH_EMAIL_MODE: 'local-fake',
          TEST_MIGRATIONS: await readD1Migrations(path.join(root, 'migrations')),
          TEST_IDENTITY_MIGRATIONS: await readD1Migrations(
            path.join(root, 'test/fixtures/migrations'),
          ),
        },
      },
    })),
  ],
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/setup.ts'],
  },
});
