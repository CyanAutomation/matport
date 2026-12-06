export type AuthEmailKind = 'verification' | 'password-reset';

export type AuthEmailMessage = {
  kind: AuthEmailKind;
  to: string;
  url: string;
  token: string;
};

export type AuthEmailAdapter = {
  send(message: AuthEmailMessage): Promise<void>;
};

function isLocalHttp(url: URL): boolean {
  return (
    url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  );
}

export function isSafeAuthEmailUrl(
  value: string,
  publicUrl: string,
  trustedOrigins: string[],
): boolean {
  let link: URL;
  let configuredOrigin: URL;
  try {
    link = new URL(value);
    configuredOrigin = new URL(publicUrl);
  } catch {
    return false;
  }

  if (
    configuredOrigin.origin !== publicUrl ||
    link.origin !== configuredOrigin.origin ||
    link.username ||
    link.password ||
    (link.protocol !== 'https:' && !isLocalHttp(link))
  ) {
    return false;
  }

  const redirectValue =
    link.searchParams.get('callbackURL') ?? link.searchParams.get('redirectTo');
  if (!redirectValue) return true;

  try {
    const redirect = new URL(redirectValue, configuredOrigin);
    return (
      trustedOrigins.includes(redirect.origin) &&
      !redirect.username &&
      !redirect.password &&
      (redirect.protocol === 'https:' || isLocalHttp(redirect))
    );
  } catch {
    return false;
  }
}

/** A local sink that never sends email or exposes recovery tokens in logs. */
export function createFakeEmailAdapter(): AuthEmailAdapter {
  return {
    async send({ kind, to }) {
      console.info(JSON.stringify({ event: 'local_fake_auth_email', kind, to }));
    },
  };
}
