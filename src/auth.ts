import { betterAuth } from 'better-auth';
import { passkey } from '@better-auth/passkey';
import { jwt } from 'better-auth/plugins';
import type { AuthEmailAdapter } from './email';
import { isSafeAuthEmailUrl } from './email';

export type AuthEnvironment = Pick<Env, 'DB' | 'BETTER_AUTH_SECRET'> & {
  AUTH_PUBLIC_URL: string;
  AUTH_FRONTEND_ORIGIN: string;
  AUTH_RP_ID: string;
  AUTH_ISSUER: string;
  AUTH_AUDIENCE: string;
  AUTH_SIGNUP_ENABLED: string;
  AUTH_PASSKEY_ENROLMENT_ENABLED?: string;
  AUTH_KEIKO_TOKEN_EXCHANGE_ENABLED?: string;
  AUTH_PILOT_EXPIRES_AT?: string;
  AUTH_PILOT_CANONICAL_ID?: string;
  AUTH_COOKIE_PREFIX?: string;
  AUTH_EMAIL_MODE?: string;
  ENVIRONMENT: string;
};

type AuthOriginConfiguration = {
  publicUrl: string;
  trustedOrigins: string[];
  rpId: string;
};

function isLocalHttp(url: URL): boolean {
  return (
    url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  );
}

function parseExactOrigin(value: string, environment: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Authentication origins must be valid absolute origins');
  }

  const localDevelopmentOrigin =
    environment === 'development' && isLocalHttp(url);
  if (
    url.origin !== value ||
    url.username ||
    url.password ||
    (url.protocol !== 'https:' && !localDevelopmentOrigin) ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      'Authentication origins must be exact HTTPS origins (localhost HTTP is development-only)',
    );
  }
  return url;
}

export function getAuthOriginConfiguration(
  environment: Pick<
    AuthEnvironment,
    'AUTH_PUBLIC_URL' | 'AUTH_FRONTEND_ORIGIN' | 'AUTH_RP_ID' | 'ENVIRONMENT'
  >,
): AuthOriginConfiguration {
  if (
    environment.ENVIRONMENT !== 'development' &&
    environment.ENVIRONMENT !== 'production' &&
    environment.ENVIRONMENT !== 'pilot'
  ) {
    throw new Error('ENVIRONMENT must be explicitly set to development, production or pilot');
  }
  const publicUrlValue = environment.AUTH_PUBLIC_URL?.trim();
  const frontendOriginValue = environment.AUTH_FRONTEND_ORIGIN?.trim();
  const rpId = environment.AUTH_RP_ID?.trim().toLowerCase();
  if (!publicUrlValue || !frontendOriginValue || !rpId) {
    throw new Error('Auth public URL, frontend origin and RP ID are required');
  }
  const publicUrl = parseExactOrigin(publicUrlValue, environment.ENVIRONMENT);
  const frontendOrigin = parseExactOrigin(
    frontendOriginValue,
    environment.ENVIRONMENT,
  );
  if (!/^(?:localhost|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,})$/.test(rpId)) {
    throw new Error('Passkey RP ID must be a valid exact domain name');
  }
  if (frontendOrigin.hostname !== rpId && !frontendOrigin.hostname.endsWith(`.${rpId}`)) {
    throw new Error('Frontend origin is outside the configured passkey RP ID');
  }
  return {
    publicUrl: publicUrl.origin,
    trustedOrigins: [frontendOrigin.origin],
    rpId,
  };
}

export function createAuth(
  environment: AuthEnvironment,
  emailAdapter: AuthEmailAdapter,
) {
  const origins = getAuthOriginConfiguration(environment);

  return betterAuth({
    appName: 'MatPort',
    baseURL: origins.publicUrl,
    secret: environment.BETTER_AUTH_SECRET,
    trustedOrigins: origins.trustedOrigins,
    database: environment.DB,
    // D1's SQLite adapter does not report tables through Better Auth's generic
    // schema introspection; the checked-in migration and D1 tests validate it.
    advanced: {
      database: { validateSchema: false },
      ...(environment.AUTH_COOKIE_PREFIX?.trim()
        ? { cookiePrefix: environment.AUTH_COOKIE_PREFIX.trim() }
        : {}),
    },
    emailAndPassword: {
      enabled: true,
      // Keep Better Auth's own gate aligned with the Worker's per-request guard.
      disableSignUp: environment.AUTH_SIGNUP_ENABLED !== 'true',
      requireEmailVerification: true,
      autoSignIn: false,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url, token }) => {
        if (!isSafeAuthEmailUrl(url, origins.publicUrl, origins.trustedOrigins)) {
          throw new Error('Password reset URL is not trusted');
        }
        await emailAdapter.send({ kind: 'password-reset', to: user.email, url, token });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: false,
      expiresIn: 60 * 60,
      sendVerificationEmail: async ({ user, url, token }) => {
        if (!isSafeAuthEmailUrl(url, origins.publicUrl, origins.trustedOrigins)) {
          throw new Error('Verification URL is not trusted');
        }
        await emailAdapter.send({ kind: 'verification', to: user.email, url, token });
      },
    },
    plugins: [
      passkey({ rpName: 'MatPort', rpID: origins.rpId, origin: origins.trustedOrigins }),
      jwt({
        jwt: {
          issuer: environment.AUTH_ISSUER,
          audience: environment.AUTH_AUDIENCE,
          expirationTime: '15m',
          definePayload: ({ user }) => ({ appUserId: user.id }),
        },
      }),
    ],
  });
}
