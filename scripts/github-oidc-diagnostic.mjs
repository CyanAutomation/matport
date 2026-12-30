import { pathToFileURL } from 'node:url';
import { createGitHubOidcTokenSupplier, OIDC_AUDIENCE, verifyOidcToken } from './github-oidc.mjs';

const REASONS = new Set([
  'oidc_request_unavailable', 'oidc_request_url_invalid', 'oidc_request_network_failed',
  'oidc_request_http_failed', 'oidc_response_invalid', 'oidc_token_missing', 'oidc_claims_rejected',
]);

export async function runOidcDiagnostic({
  env = process.env, fetchImpl = fetch, now = () => Math.floor(Date.now() / 1000),
} = {}) {
  const phase = 'oidc-only';
  if (!/^[a-f0-9]{40}$/.test(env.MATPORT_DISPATCH_SHA ?? '')) {
    return { phase, status: 'blocked', reason: 'invalid_dispatch_sha' };
  }
  try {
    const token = await createGitHubOidcTokenSupplier({ env, fetchImpl })(OIDC_AUDIENCE);
    verifyOidcToken(token, now(), env.MATPORT_DISPATCH_SHA);
    return { phase, status: 'verified' };
  } catch (error) {
    return { phase, status: 'blocked', reason: REASONS.has(error?.code) ? error.code : 'diagnostic_failed' };
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const result = await runOidcDiagnostic();
  process.stdout.write(JSON.stringify(result) + '\n');
  if (result.status !== 'verified') process.exitCode = 1;
}
