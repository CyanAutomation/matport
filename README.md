# MatPort

MatPort Phase 1A is a standalone local authentication foundation using TypeScript, Better Auth, a Cloudflare Worker, and local D1. This slice is for reproducible compatibility work only. It has no deployment workflow and must not be connected to production MatMetrics or Keiko Dojo.

For the verified auth, issuer/JWKS, account recovery, and internal Keiko exchange surface, see the [current API contract](docs/api-contract.md). It documents tested behavior without replacing Better Auth's native endpoint schemas.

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

Email/password account creation stays disabled in the default local configuration. Tests enable it explicitly to exercise verification and the current identity-mapping invariant. Passkey sign-in remains available for existing credentials, but passkey enrolment is off by default with `AUTH_PASSKEY_ENROLMENT_ENABLED=false`. To opt in for a local run, pass `--var AUTH_PASSKEY_ENROLMENT_ENABLED:true` to `wrangler dev`; never enable it as part of a production rollout without a separate review. The local email adapter never sends email. Integration tests capture fake verification and recovery links in memory.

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
- A local browser fixture exercises the same-origin MatMetrics-to-MatPort handoff at the unchanged browser origin and RP ID. With explicit local enrolment opt-in, the migrated account adds a second passkey, signs in independently with either credential under the same canonical ID, removes the spare credential, and cannot remove the last one.
- Passkey deletion checks credential ownership and uses one conditional D1 delete to preserve at least one credential even when two removal requests race. Registration stays disabled by default.
- Browser/PWA write requests require the exact configured `Origin` and `Sec-Fetch-Site: same-origin`. Authentication origins are exact HTTPS origins, with localhost HTTP allowed only in development. Cookies are host-only; the session cookie has no `Domain` attribute. Other native and server-to-server authentication contracts remain out of scope.
- New accounts remain closed by default. Under explicit test configuration, email verification is required before sign-in.
- MatPort's existing application JWT stays EdDSA with audience `matmetrics-api`, `sub == appUserId`, and a 15-minute lifetime. The Worker retains the Better Auth `/api/auth/token` and `/api/auth/jwks` contract.
- The default `POST /__internal/keiko-token` route remains loopback-only. A separate `rehearsal/pilot-worker.ts` entry point reuses its validation and token issuance for one synthetic account on an isolated Workers.dev origin, with a staging-only issuer/key and an explicit expiry of at most 24 hours. The MatMetrics server gateway forwards the host-only session cookie and MatPort bearer; direct requests without that session context fail. The exchange issues only `sessions:read` for `keiko-dojo-api` with a five-minute lifetime, and the gateway keeps the token server-side. The pilot test inbox is an authenticated table in the same identity D1 and expires messages after ten minutes; no real mail provider is configured.
- A cross-Worker local test signs in through the actual MatPort Worker, calls the current MatMetrics server-side gateway, and reads from the actual Keiko Worker. It checks issuer/audience/identity/scope/lifetime rejection, the token and cookie boundaries, and the `backups:restore` versus `backups:write` regression remains in the MatMetrics baseline.
- A test-only D1 fixture models the current MatMetrics mapping trigger: `app_user_id` and Better Auth `user.id` match, mapping creation rolls back atomically with a failed user insert, retries succeed, and conflicting links are rejected.
- The local identity split rehearsal uses three disposable D1s and synthetic users to preserve canonical IDs during backfill, recover an interrupted mapping update without duplicates, and resolve a post-switch account change on application-route rollback while MatPort remains the identity writer. Its read-only pilot preflight blocks missing or conflicting MatMetrics app-user mappings without creating or repairing rows; preparation does not switch live routing.

The legacy mapping fixture remains under `test/fixtures/migrations`, outside the production `migrations/` directory. It records the existing same-D1 transaction invariant. The split rehearsal is a separate local D1 proof, not a production provisioning mechanism. MatPort's production schema contains only Better Auth tables; it does not include MatMetrics application data.

## Compatibility notes and remaining work

Source snapshots used for this slice:

- MatPort reviewed main and issuer handoff: `d4145706fe39e6c0463d27555842c6b598a91287` (#34 merged).
- MatMetrics reviewed main and issuer handoff: `45f6df019b3441a4bfb0a237a0fe4e868ccca73d` (#1054 merged; named Preview guard, redacted readiness diagnostics, and scoped legacy origin).
- MatMetrics passkey-policy compatibility reference: `023efd33d107c572bc7d932a22c201d76e8e381d` (pinned PR #6 browser source and auth Worker). It gates registration on `MATMETRICS_PASSKEY_ENROLMENT_ENABLED === "true"` and rejects removal of an owner's final passkey with `409 LAST_PASSKEY_REQUIRED`.
- Keiko Dojo reviewed main: `060e94fc677ae00a1b1edc1f324f6dda0394a038` (#104 merged).

Compatibility checklist extracted from those sources:

- Preserve verified-email password recovery, existing Better Auth IDs, the host-only `better-auth.session_token` cookie, and session revocation after password reset.
- Keep MatMetrics tokens at `matmetrics-api` with `sub == appUserId`, EdDSA/JWKS, and the current 15-minute lifetime. This local slice uses `http://localhost:9002` and does not configure or change the production issuer.
- Keep Keiko's `keiko-dojo-api` audience, `sub == appUserId == expected user`, allowlisted scope, and maximum five-minute lifetime. The local MatPort exchange forwards only the MatPort session cookie to MatPort for validation; the gateway forwards only the scoped service token to the fixed Keiko Worker URL and never returns it to a browser.
- The current MatMetrics trigger writes `app_users` and `auth_identities` atomically with Better Auth user creation. The split boundary leaves those app-user mappings and application data in MatMetrics while MatPort owns Better Auth identity rows. The local rehearsal now covers synthetic backfill, mapping retry, and route rollback; it does not change the production schema or provide a live cross-database bridge.
- MatMetrics retains its signup side effects and service-specific email, origin/configuration, and internal Keiko-exchange code. MatPort mirrors the pinned passkey registration and minimum-one-credential policies with its own `AUTH_PASSKEY_ENROLMENT_ENABLED` setting and Worker code; it does not copy MatMetrics application data. Its Keiko exchange is a separate, opt-in local capability.
- MatPort deliberately prefixes the local flag with `AUTH_` instead of reusing MatMetrics' `MATMETRICS_` name. The last-passkey response matches the pinned source, while a conditional D1 delete makes the credential-count check atomic against concurrent deletions.
- Current source scope lists differ: MatMetrics' internal exchange allowlist includes `backups:restore`, while Keiko's verifier does not accept that as a substitute for `backups:write`. The local MatPort exchange issues only `sessions:read`; do not connect backup operations until the consumer owners resolve the scope difference.

The isolated iPhone fixture preparation is in progress in [the operator checklist](docs/real-device-passkey-rehearsal.md). Local fixture and transfer checks are prepared; the hosted rehearsal and hardware result remain pending. The live MatMetrics alias currently serves #1003 (`6d09783`), which keeps the route within Vercel's function budget. A previous hosted pilot staged isolated Workers, three D1 databases and a preview Vercel project. The resources must be verified deleted and the D1 free-slot count checked before provisioning again. This PR does not deploy or change a live hostname or route. The hosted rehearsal follows review of this PR and confirmed cleanup. The Playwright proof below does not establish hardware compatibility. MatTrakker integration, hosted auth routing and production Keiko cutover remain separate work.

## Local Keiko exchange proof

The issuer rehearsal needs local MatPort, MatMetrics and Keiko Dojo checkouts, installed Wrangler dependencies, and Node 26 for MatMetrics' Next.js gateway. Set `NODE24_BIN` and `NODE26_BIN` to the bin directories containing Node 24 and Node 26; the switch harness checks both versions. Run the MatMetrics baseline, the isolated MatPort switch, then the MatMetrics baseline again. With sibling checkouts named `matport`, `matmetrics` and `keiko-dojo`:

```sh
cd ../matmetrics
KEIKO_DOJO_LOCAL_ROOT="../keiko-dojo" node --import tsx --test scripts/keiko-local-exchange.test.mjs
MATMETRICS_CHECKOUT="$PWD" \
KEIKO_DOJO_LOCAL_ROOT="../keiko-dojo" \
NODE24_BIN="/path/to/node24/bin" \
NODE26_BIN="/path/to/node26/bin" \
node --import tsx --test ../matport/scripts/keiko-local-exchange.test.mjs
KEIKO_DOJO_LOCAL_ROOT="../keiko-dojo" node --import tsx --test scripts/keiko-local-exchange.test.mjs
```

Each test creates and removes disposable local D1s and test-only keys. During the switch phase, the actual MatPort Worker signs in the synthetic account and issues a token accepted by the actual local Keiko Worker through MatMetrics' existing server-side gateway. Keiko trusts only MatPort for that request. The test also mints a correctly scoped, five-minute token from the actual old MatMetrics issuer and proves Keiko rejects it, checks the MatPort app audience and identity mismatch, and verifies the session cookie and downstream token stay on their respective sides of the boundary. Keiko's API tests continue to reject expired and insufficiently scoped tokens; the MatMetrics baseline retains the `backups:restore` versus `backups:write` regression. The rehearsal does not deploy Workers or change hosted auth routing.

The separate `issuer-switch-rehearsal` CI job runs the MatMetrics baseline, the MatPort issuer switch, then the MatMetrics baseline again as rollback proof. It checks out MatMetrics at `45f6df019b3441a4bfb0a237a0fe4e868ccca73d` (#1054) and Keiko Dojo at `060e94fc677ae00a1b1edc1f324f6dda0394a038` (#104). It uses synthetic accounts, three disposable local D1 databases, generated test keys and the fake email path. No application or Cloudflare production credentials are configured. The job is deliberately non-blocking with `continue-on-error: true` while its CI history is established. This documents the configured workflow; a successful GitHub Actions run is still required before calling the CI proof passed.

## Local identity database split proof

The focused rehearsal is documented in [the identity database split runbook](docs/identity-database-split-rehearsal.md). The runbook records an earlier rehearsal. The current exact MatMetrics pin is `45f6df019b3441a4bfb0a237a0fe4e868ccca73d` (#1054) and uses three temporary local D1 databases: legacy MatMetrics, MatPort identity, and post-split MatMetrics app data. Run it after `npm ci`:

```sh
MATMETRICS_CHECKOUT="../matmetrics" npm run test:identity-split
```

It preserves each synthetic canonical ID across backfill, replays an interrupted mapping update twice without duplicate app users or mappings, rejects conflicting links, and changes a synthetic profile after switch. Route-only rollback is the default: freeze MatPort briefly, reconcile and verify MatMetrics mappings, return the app route to MatMetrics, then resume MatPort writes. It keeps the writer in place instead of switching it twice. Rehearse a separate writer handback only if MatMetrics needs to take over because MatPort is unavailable. The local test does not claim production migration or a MatMetrics writer handoff.

## Local passkey handoff proof

The reviewed starting points are MatPort `4eae1aba78454cbb65e6f2d0ed96bbeaafd00257` and MatMetrics `023efd33d107c572bc7d932a22c201d76e8e381d`. The pinned MatMetrics revision includes PRs #960 and #966. MatMetrics uses Better Auth and its passkey plugin at `1.7.30`; this MatPort candidate uses both at `1.7.29`. The proof exercises compatibility across those versions, not byte-identical implementations.

From fresh checkouts, use Node 26 and npm 11 for the browser proof (the normal MatPort checks above use its pinned Node 24):

```sh
git clone https://github.com/CyanAutomation/matport.git
git clone https://github.com/CyanAutomation/matmetrics.git
git -C matmetrics checkout 023efd33d107c572bc7d932a22c201d76e8e381d
cd matmetrics
npm ci
npm --prefix workers/matmetrics-auth ci
npx playwright install chromium
npm run test:auth:browser
cd ../matport
npm ci
MATMETRICS_CHECKOUT="$(cd ../matmetrics && pwd)" npm run test:passkey-handoff
```

The first command runs the unchanged upstream baseline, including second-credential enrolment and use. That upstream test exports its synthetic virtual authenticator credentials through CDP when recreating contexts. The candidate test does not call CDP to extract credentials: it retains the original virtual authenticator, hands off only the synthetic verified `user` row and one public `passkey` row from the disposable MatMetrics D1, and inserts those rows into a different disposable MatPort D1. It checks the existing canonical identity mapping and transfers no password hash, session, token or signing key. A second isolated virtual authenticator then enrols a MatPort credential after the local flag is explicitly enabled; both credentials are exercised independently. Password recovery creates a new credential account in MatPort; continuity of the old password is not tested.

The fixture adapts the pinned upstream routing and teardown guards: Chromium DNS is disabled, browser requests are intercepted, service workers are blocked, frontend fetches and Worker outbound fetches are restricted to local endpoints, and rejected Worker outbound requests are counted. Playwright does not expose `Sec-Fetch-Site` at its interception point, so the local proxy reconstructs `same-origin` for candidate POSTs and the passkey-list GET only after checking the initiating frame and any supplied Origin against the exact fixture origin. The real MatPort guard is unchanged; separate direct local requests check missing, cross-site and incorrect-origin rejection. A browser canary checks an incorrect RP ID. This does not prove the deployed proxy forwards Fetch Metadata.

The CI handoff job runs the pinned MatMetrics checkout on an ephemeral GitHub-hosted runner with only `contents: read`; neither checkout persists GitHub credentials into Git config. The upstream npm scripts remain part of the trusted test input and run as the unprivileged runner user. Playwright's system dependency installer uses the runner's package manager privileges to install Chromium libraries.

The candidate checks the same ID, host-only Secure/HttpOnly/SameSite cookie, independent sign-in with both credentials, owner deletion of the spare key, rejection of the final-key deletion, server-side sign-out, verified-email recovery through the fake inbox, revocation of the prior session, and reuse of the remaining key after recovery. Integration tests also reject foreign-owner deletion and race two deletion requests while preserving one credential. The proof does not establish real-account, hardware, production routing, production migration, or cross-database provisioning behavior.

## Ownership and rollout boundary

This branch does not deploy, change production origins, RP IDs or issuers, import real credentials/keys/sessions, add OIDC, migrate production identity databases, or modify MatMetrics or MatTrakker. MatTrakker remains independent of the MatMetrics app and able to capture sessions offline. The next compatibility milestone is the separately approved real-device passkey rehearsal. Production Keiko exchange, MatTrakker integration, data ownership and cutover remain separate work.

## References

- [Current MatMetrics Auth Worker](https://github.com/CyanAutomation/matmetrics/tree/main/workers/matmetrics-auth)
- [D1 identity-mapping migration](https://github.com/CyanAutomation/matmetrics/blob/main/workers/matmetrics-data/migrations/0005_better_auth_identity_trigger.sql)
- [Keiko Dojo identity and revocation contract](https://github.com/CyanAutomation/keiko-dojo/blob/main/docs/decisions/0002-identity-and-revocation.md)
