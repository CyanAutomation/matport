import { describe, expect, it } from 'vitest';
import { getAuthOriginConfiguration } from '../src/auth';

const config = {
  ENVIRONMENT: 'production',
  AUTH_PUBLIC_URL: 'https://auth.example.test',
  AUTH_FRONTEND_ORIGIN: 'https://app.example.test',
  AUTH_RP_ID: 'example.test',
};

describe('passkey origin configuration', () => {
  it('uses the exact trusted origin and configured RP ID', () => {
    expect(getAuthOriginConfiguration(config)).toMatchObject({
      trustedOrigins: ['https://app.example.test'],
      rpId: 'example.test',
    });
  });

  it.each([
    { AUTH_FRONTEND_ORIGIN: 'https://app.example.test/path' },
    { AUTH_FRONTEND_ORIGIN: 'https://app.example.test.evil.test' },
    { AUTH_FRONTEND_ORIGIN: 'http://app.example.test' },
    { AUTH_RP_ID: '*.example.test' },
    { AUTH_RP_ID: 'other.test' },
    { AUTH_RP_ID: '' },
  ])('rejects invalid origin or RP settings: %o', (override) => {
    expect(() => getAuthOriginConfiguration({ ...config, ...override })).toThrow();
  });

  it('accepts exact HTTPS origins for an isolated pilot hostname', () => {
    expect(getAuthOriginConfiguration({
      ENVIRONMENT: 'pilot',
      AUTH_PUBLIC_URL: 'https://matport-pilot.scheimann.workers.dev',
      AUTH_FRONTEND_ORIGIN: 'https://matport-pilot.scheimann.workers.dev',
      AUTH_RP_ID: 'scheimann.workers.dev',
    })).toMatchObject({
      publicUrl: 'https://matport-pilot.scheimann.workers.dev',
      trustedOrigins: ['https://matport-pilot.scheimann.workers.dev'],
      rpId: 'scheimann.workers.dev',
    });
  });
});
