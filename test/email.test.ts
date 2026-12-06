import { describe, expect, it } from 'vitest';
import { isSafeAuthEmailUrl } from '../src/email';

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
});
