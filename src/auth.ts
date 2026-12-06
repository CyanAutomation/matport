import { betterAuth } from 'better-auth';
import { jwt } from 'better-auth/plugins';
import type { AuthEmailAdapter } from './email';
import { isSafeAuthEmailUrl } from './email';

export type AuthEnvironment = Pick<Env, 'DB' | 'BETTER_AUTH_SECRET'> & {
  AUTH_PUBLIC_URL: string;
  AUTH_FRONTEND_ORIGIN: string;
  AUTH_ISSUER: string;
  AUTH_AUDIENCE: string;
  AUTH_SIGNUP_ENABLED: string;
  AUTH_EMAIL_MODE?: string;
  ENVIRONMENT: string;
};

export type AuthOriginConfiguration = {
  publicUrl: string;
  trustedOrigins: string[];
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
    'AUTH_PUBLIC_URL' | 'AUTH_FRONTEND_ORIGIN' | 'ENVIRONMENT'
  >,
): AuthOriginConfiguration {
  if (
    environment.ENVIRONMENT !== 'development' &&
    environment.ENVIRONMENT !== 'production'
  ) {
    throw new Error('ENVIRONMENT must be explicitly set to development or production');
  }
  const publicUrlValue = environment.AUTH_PUBLIC_URL?.trim();
  const frontendOriginValue = environment.AUTH_FRONTEND_ORIGIN?.trim();
  if (!publicUrlValue || !frontendOriginValue) {
    throw new Error('Auth public URL and frontend origin are required');
  }
  const publicUrl = parseExactOrigin(publicUrlValue, environment.ENVIRONMENT);
  const frontendOrigin = parseExactOrigin(
    frontendOriginValue,
    environment.ENVIRONMENT,
  );
  return {
    publicUrl: publicUrl.origin,
    trustedOrigins: [frontendOrigin.origin],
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
