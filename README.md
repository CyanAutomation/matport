# MatPort

MatPort Phase 1A is a standalone local authentication foundation using TypeScript, Better Auth, a Cloudflare Worker, and local D1. This slice is for reproducible compatibility work only. It has no deployment workflow and must not be connected to production MatMetrics or Keiko Dojo.

## Requirements

- Node.js `24.22.3` (see `.node-version`)
- npm `11.19.1` (pinned in `package.json`)

No Cloudflare account, `wrangler login`, production secret, or production data is needed. Wrangler runs with `--local`, and the checked-in D1 ID is a local placeholder.

## Fresh checkout

```sh
git clone https://github.com/CyanAutomation/matport.git
cd matport
npm install --global npm@11.19.1
npm ci
npm run setup:local
npm run db:migrate:local
npm run seed:local
npm run dev
```

The Worker listens at `http://localhost:9002`. `setup:local` creates an ignored `.dev.vars` containing a new random local Better Auth secret. The `dev` command supplies the fake email adapter mode only to local Wrangler dev; that marker is not part of `wrangler.jsonc` or deployment configuration. The default Worker refuses to start unless it receives that local-only marker in development. `seed:local` inserts one synthetic verified user:

- Email: `synthetic-existing-user@example.test`
- Password: `local-synthetic-password-123`
- Canonical ID: `matport-local-synthetic-user`

Registration stays disabled in the default local configuration. Tests enable it explicitly to exercise verification and the current identity-mapping invariant. The local email adapter never sends email. Integration tests capture fake verification and recovery links in memory.

In a second terminal, run the same checks CI runs:

```sh
npm run build
npm run typecheck
npm run db:migrate:local
npm test
```

`build` is a Wrangler dry run (`--dry-run`) and does not deploy. Local Worker state and secrets live in ignored `.wrangler/` and `.dev.vars` paths.

## What this slice proves

- A seeded synthetic account can sign in, resolve its Better Auth session, recover through verified-email password reset, and sign in again with the same canonical user ID. Recovery revokes the prior session.
- Browser/PWA write requests require the exact configured `Origin` and `Sec-Fetch-Site: same-origin`. Authentication origins are exact HTTPS origins, with localhost HTTP allowed only in development. Cookies are host-only; the session cookie has no `Domain` attribute. This slice does not define a separate native or server-to-server authentication contract.
- New accounts remain closed by default. Under explicit test configuration, email verification is required before sign-in.
- MatMetrics' existing standard JWT contract is pinned with test keys and local issuer `http://localhost:9002`: EdDSA, audience `matmetrics-api`, `sub` equal to the Better Auth user ID and `appUserId`, and a 15-minute lifetime. The Worker retains the current Better Auth `/token` and `/jwks` contract.
- Keiko's consumer contract is tested separately with test-generated tokens: audience `keiko-dojo-api`, same subject and `appUserId`, a maximum five-minute lifetime, and required scopes. Tests reject bad signatures, issuer/audience mismatches, expired tokens, and identity or scope mismatches. No Keiko token endpoint or browser-visible service token is implemented.
- A test-only D1 fixture models the current MatMetrics mapping trigger: `app_user_id` and Better Auth `user.id` match, mapping creation rolls back atomically with a failed user insert, retries succeed, and conflicting links are rejected.

The mapping fixture is deliberately under `test/fixtures/migrations`, outside the production `migrations/` directory. It is evidence of the existing same-D1 transaction invariant, not a working cross-database provisioning mechanism. MatPort's production schema contains only Better Auth tables; it does not include MatMetrics application data.

## Compatibility notes and remaining work

Source snapshots used for this slice:

- MatPort default branch: `faf5982117122c1e119a8e779c04fdb60209cc02` (README planning context, PR #1).
- MatMetrics default branch: `35736b231bb49a5062b781d1fc306a210b900e5f` (`workers/matmetrics-auth`, its tests and configuration, token verifier, and `workers/matmetrics-data/migrations/0005_better_auth_identity_trigger.sql`).
- Keiko Dojo default branch: `feb37abd63472d09630501fa3b9ce0b56397fe8b` (`docs/decisions/0002-identity-and-revocation.md` and consumer verifier).

Compatibility checklist extracted from those sources:

- Preserve verified-email password recovery, existing Better Auth IDs, the host-only `better-auth.session_token` cookie, and session revocation after password reset.
- Keep MatMetrics tokens at `matmetrics-api` with `sub == appUserId`, EdDSA/JWKS, and the current 15-minute lifetime. The source's current production issuer is `https://matmetrics-teal.vercel.app`; this local slice uses `http://localhost:9002` and does not configure or change the production issuer.
- Keep Keiko's `keiko-dojo-api` audience, `sub == appUserId == expected user`, allowlisted scope, and maximum five-minute lifetime. The Keiko exchange remains server-side and forwards only the MatMetrics session cookie to the fixed Keiko Worker URL; its service token must never reach a browser.
- The current MatMetrics trigger writes `app_users` and `auth_identities` atomically with Better Auth user creation. MatMetrics must own the later design for those application-specific records, legacy backfill, and any cross-database bridge. A test fixture cannot solve that production ownership problem.
- MatMetrics currently contains signup-related application side effects and MatMetrics-only helpers (including its email provider, passkey policy, origin/config code, and internal Keiko exchange). They remain MatMetrics-owned until separately designed and compatibility-tested; this Worker does not copy their application data or downstream exchange.
- Current source scope lists differ: MatMetrics' internal exchange allowlist includes `backups:restore`, while Keiko's verifier does not accept that as a substitute for `backups:write`. The existing Keiko backup routes require read/write scopes. Resolve this with the two consumer owners before any exchange connection.

Before either consumer is connected, add compatibility tests for passkeys using existing credentials and the unchanged RP ID/origin, including account recovery and credential coexistence. Also test the complete server-side Keiko exchange across MatMetrics and Keiko: origin and fetch metadata checks, single allowlisted cookie handling, fixed destination with redirect behavior, session/bearer identity equality, scope and lifetime enforcement, and proof that the resulting service token is never returned to browser code. Neither compatibility path is implemented here.

## Ownership and rollout boundary

This branch does not deploy, change public origins, RP IDs or issuers, import real credentials/keys/sessions, add OIDC, migrate identity databases, or modify MatMetrics or MatTrakker. MatTrakker remains independent of the MatMetrics app and able to capture sessions offline. The smallest next PR should add the **consumer-side passkey compatibility test harness** against the unchanged MatMetrics RP ID/origin while keeping production routing untouched; the Keiko exchange compatibility PR should follow separately with both service owners.

## References

- [Current MatMetrics Auth Worker](https://github.com/CyanAutomation/matmetrics/tree/main/workers/matmetrics-auth)
- [D1 identity-mapping migration](https://github.com/CyanAutomation/matmetrics/blob/main/workers/matmetrics-data/migrations/0005_better_auth_identity_trigger.sql)
- [Keiko Dojo identity and revocation contract](https://github.com/CyanAutomation/keiko-dojo/blob/main/docs/decisions/0002-identity-and-revocation.md)
