import { describe, expect, it, vi } from 'vitest';
import { createFakeEmailAdapter, isSafeAuthEmailUrl } from '../src/email';

describe('local fake auth email adapter URL checks', () => {
  it('accepts only links on the configured auth origin and trusted callbacks', () => {
    const publicUrl = 'http://localhost:9002';
    const trustedOrigins = ['http://localhost:9002'];
    const safe = new URL('/api/auth/verify-email?token=synthetic', publicUrl);
    const evilRedirect = new URL(safe);
    evilRedirect.searchParams.set('callbackURL', 'https://attacker.example/steal');

    expect(isSafeAuthEmailUrl(safe.toString(), publicUrl, trustedOrigins)).toBe(true);
    expect(isSafeAuthEmailUrl('https://attacker.example/reset', publicUrl, trustedOrigins)).toBe(false);
    expect(isSafeAuthEmailUrl(evilRedirect.toString(), publicUrl, trustedOrigins)).toBe(false);
    expect(isSafeAuthEmailUrl('not a URL', publicUrl, trustedOrigins)).toBe(false);
  });

  it('does not log the recipient, link, or token', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      await createFakeEmailAdapter().send({
        kind: 'verification',
        to: 'synthetic-pilot@example.test',
        url: 'https://auth.example.test/verify?token=synthetic-token',
        token: 'synthetic-token',
      });
      const output = info.mock.calls.flat().map(String).join(' ');
      const includesSensitiveValue = [
        'synthetic-pilot@example.test',
        'https://auth.example.test/verify?token=synthetic-token',
        'synthetic-token',
      ].some((value) => output.includes(value));

      expect(includesSensitiveValue).toBe(false);
      expect(info).toHaveBeenCalledTimes(1);
    } finally {
      info.mockRestore();
    }
  });
});
