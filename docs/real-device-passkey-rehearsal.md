# Real-device passkey rehearsal

**Status: local fixtures prepared; hosted rehearsal pending.** No Worker, D1,
Access policy, Vercel environment, route, or deployment has been created or
changed. The physical-device result remains pending until a separate hosted
window is approved and an iPhone is available.

The fixture code starts from MatMetrics #1002 (`876585b`) and includes the
merged #1003 packaging fix. The live route is currently served by MatMetrics
#1003 (`6d09783`) at
`https://matmetrics-teal.vercel.app/api/internal/passkey-rehearsal`, with the
RP ID `matmetrics-teal.vercel.app`. Both sides use that same origin and RP ID.
The normal `/api/auth/*` rewrite remains pointed at its existing backend. The
MatPort CI jobs `local-auth` and `passkey-handoff` remain in place. The
separate `issuer-switch-rehearsal` job is non-blocking and uses only local
synthetic fixtures.

## Isolated fixtures

- MatMetrics rehearsal config: `workers/matmetrics-auth/wrangler.rehearsal.jsonc`.
  It builds a fixture-only entry, uses the separate `matmetrics-auth-rehearsal`
  Worker and D1, pins the test origin and RP ID, and enables enrolment only in
  that fixture. Its fake email adapter makes no network call and auto-verifies
  only `passkey-rehearsal@example.test`. The stock Worker and its Resend checks
  remain unchanged. The Keiko token endpoint is closed in the fixture.
- MatPort rehearsal config: `wrangler.rehearsal.jsonc`. It uses the separate
  `matport-auth-rehearsal` Worker and D1, the same origin/RP ID, and keeps
  enrolment and signup disabled. Its fixture email sink accepts only the test
  address and never sends or records a message. The stock MatPort Worker and
  existing CI jobs do not use this hosted fixture. The issuer-switch CI job
  uses disposable local D1 databases and creates no hosted resources.
- Both rehearsal configs use reserved `.invalid` JWT issuer values and
  rehearsal-only audiences. The route does not expose either Worker's token
  exchange. All Worker secrets and generated signing keys must be test-only.
- Both configs use placeholder D1 UUIDs. Replace each with the UUID returned
  when its disposable database is created. The configs have no custom route or
  domain, disable preview URLs, and expose only their `workers.dev` hostname;
  that hostname must be protected at the Worker level with Access before the
  Worker is deployed.
- `scripts/transfer-passkey-rehearsal.mjs` is the single operator-triggered
  transfer. It reads only the verified synthetic `user` identity, the matching
  MatMetrics `auth_identities` mapping, and exactly one public `passkey` row.
  It refuses a wrong ID/email, an unverified account, split identity, multiple
  passkeys, or a non-empty MatPort D1. It inserts only allowlisted user and
  public-passkey columns; password hashes, `account` rows, sessions, tokens,
  signing keys, and other accounts are not selected or copied.

The local Playwright suites still use virtual authenticators. They remain
regressions for WebAuthn behavior, recovery through an ephemeral fake inbox,
session revocation, and final-passkey deletion; they do not count as iPhone
evidence. The local issuer-switch CI proof is separate and does not establish
iPhone passkey compatibility.

## Hosted preflight

Complete this preflight only after separate authorization for the hosted
rehearsal. Stop if any item is unresolved.

1. Read-only deployment baseline rechecked 16 December 2026: the production
   alias `matmetrics-teal.vercel.app` serves READY deployment
   `dpl_7bzUCsNY1bapNqyw3nyUMXrxp5XZ`, MatMetrics commit
   `6d09783a943bcbafb522953c670f3610c2313bdc` (#1003). The rehearsal rollback
   target is this exact pre-test #1003 deployment. #997
   (`dpl_GtxVnRb81mvT3kePGiaCZD5UYzEh`, commit
   `9273d9b49d240c5ce56aaf4204410d9db5228fad`) was the earlier READY deployment
   before #1003 and is history only. Reconfirm the live alias and rollback
   target before each approved window. The #1002 production build failed
   Vercel's Hobby 12-function limit; #1003 fixed that by dispatching through
   the existing `/api/[...path]` handler. The custom production domain is not
   an isolated deployment, so run only the single guarded rehearsal path below.
   Do not promote or change routing during preparation.
2. Create only the two named disposable D1 databases. Replace each placeholder
   UUID in its config with the returned database ID. Check that the two
   fixture rate-limit namespace IDs are distinct from each other and from the
   stock Worker IDs. Use test-only secrets. Do not bind production D1, issuer
   secrets, signing keys, email service, or other production resources.
3. Create a dedicated Cloudflare Access service token with the shortest
   practical expiry. Protect each exact `workers.dev` hostname above with its
   own hostname-based self-hosted Access application and Service Auth policy.
   Each policy includes only that token. Create both apps and policies before
   deploying either Worker, disable preview URLs, and add no wildcard, custom
   hostname, or route. A direct request to either hostname without service
   headers must receive `401` or `403`; the same check with the service token
   must succeed.
4. Deploy the two fixture Workers only in the approved window. Check the
   deployed Worker revisions, D1 bindings and origin/RP vars.
5. Seed exactly one verified `passkey-rehearsal@example.test` account in the
   MatMetrics fixture using a test-only password. Use its ordinary signup
   handler through the Access-protected `workers.dev` hostname. The fake sink
   verifies only that fixed address and sends no email. Read the synthetic
   account ID from the disposable D1 and set it as
   `MATPORT_REHEARSAL_ACCOUNT_ID` on the Vercel server. Both `user.id` and
   `session.userId` must match it. Do not change the fixed email in source.
6. Check the usual unauthenticated `/api/auth/get-session` response without
   cookies to confirm normal auth routing is available; do not sign in to a
   real account. Verify the rehearsal route is `404` while disabled and the
   normal rewrite still targets its existing backend.
7. Set Vercel server-only `MATPORT_REHEARSAL_WORKERS_DOMAIN`,
   `MATPORT_REHEARSAL_ACCESS_CLIENT_ID`,
   `MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET`,
   `MATPORT_REHEARSAL_ACCOUNT_ID`, a random URL-safe
   `MATPORT_REHEARSAL_OPERATOR_TOKEN` of at least 43 characters, and
   `MATPORT_REHEARSAL_EXPIRES_AT` no more than 30 minutes away. Enable
   `MATPORT_REHEARSAL_ENABLED=true` only for the approved window. Keep
   `CLOUDFLARE_AUTH_WORKER_URL` unchanged. Vercel env changes apply to new
   deployments; activation or shutdown through env changes requires a separately
   approved deployment and production alias action. Do not perform that action
   during preparation. Never put the operator token or Access secret in
   browser code, URLs, logs, or this report.
8. Before using the route, verify its unauthenticated response is `404`,
   verify the normal auth rewrite still targets the existing backend, and
   verify both Workers deny unauthenticated direct access. Stop on any origin,
   RP ID, account ID, revision, or isolation mismatch.

### Staged setup commands

These commands are provided for the separately approved hosted phase; they
have not been run. Run Wrangler from the indicated repository root. Replace
each config's placeholder `database_id` with the new D1 UUID before migrations
or deployment. Create and test both exact-host Access apps and token-only policies before
deploying the Workers. This keeps the sole `workers.dev` hostname protected
when each Worker is published.
Enter test-only secrets interactively and keep shell tracing off.

```sh
# MatMetrics repository root
npm ci
npm --prefix workers/matmetrics-auth ci
npm --prefix workers/matmetrics-auth run rehearsal:build
(cd workers/matmetrics-auth && npx wrangler d1 create matmetrics-auth-rehearsal)
(cd workers/matmetrics-auth && npx wrangler d1 migrations apply matmetrics-auth-rehearsal --remote --config wrangler.rehearsal.jsonc)
(cd workers/matmetrics-auth && npx wrangler secret put BETTER_AUTH_SECRET --config wrangler.rehearsal.jsonc)
(cd workers/matmetrics-auth && npx wrangler secret put RESEND_API_KEY --config wrangler.rehearsal.jsonc)
(cd workers/matmetrics-auth && npx wrangler deploy --config wrangler.rehearsal.jsonc)
```

```sh
# MatPort repository root
npm ci
npx wrangler d1 create matport-auth-rehearsal
npx wrangler d1 migrations apply matport-auth-rehearsal --remote --config wrangler.rehearsal.jsonc
npx wrangler secret put BETTER_AUTH_SECRET --config wrangler.rehearsal.jsonc
npx wrangler deploy --config wrangler.rehearsal.jsonc
```

After both exact-host Access apps and their policies are active and the
MatMetrics Worker is ready, seed
the account through the Access-protected fixture. Enter Access credentials
and a test-only password into the private shell prompts; the script suppresses
response bodies and prints only the verified-user count. It rejects a
non-empty D1 and waits for the fake email adapter to verify the fixed address.

```sh
# In the MatMetrics repository root, using Bash with shell tracing disabled.
read -rp 'MatMetrics fixture Worker origin: ' MATMETRICS_REHEARSAL_WORKER_ORIGIN
read -rp 'Access client ID: ' CF_ACCESS_CLIENT_ID
read -rsp 'Access client secret: ' CF_ACCESS_CLIENT_SECRET; printf '\n'
read -rsp 'Test-only account password: ' MATMETRICS_REHEARSAL_PASSWORD; printf '\n'
export MATMETRICS_REHEARSAL_WORKER_ORIGIN CF_ACCESS_CLIENT_ID CF_ACCESS_CLIENT_SECRET MATMETRICS_REHEARSAL_PASSWORD
npm --prefix workers/matmetrics-auth run rehearsal:seed -- --execute
unset MATMETRICS_REHEARSAL_WORKER_ORIGIN CF_ACCESS_CLIENT_ID CF_ACCESS_CLIENT_SECRET MATMETRICS_REHEARSAL_PASSWORD

# Read the canonical account ID privately for Vercel server-side configuration.
(cd workers/matmetrics-auth && npx wrangler d1 execute matmetrics-auth-rehearsal --remote --json \
  --config wrangler.rehearsal.jsonc \
  --command "SELECT id FROM user WHERE email='passkey-rehearsal@example.test' AND emailVerified=1")
```

## iPhone Safari checklist

Use the same iPhone and Safari profile throughout. The test origin, browser
origin, and RP ID must remain the values above.

1. Open the exact rehearsal page with the ordinary site signed out. Sign in to
   the seeded synthetic account with its test-only password.
2. Enrol one real passkey on the MatMetrics fixture. Sign out, then use that
   passkey to sign in again on MatMetrics. This is the before-switch proof.
3. Keep the tab open while the operator runs the tested transfer from the
   MatMetrics disposable D1 to the empty MatPort disposable D1:

   ```sh
   MATPORT_REHEARSAL_ACCOUNT_ID='<synthetic account ID>' node scripts/transfer-passkey-rehearsal.mjs --execute
   ```

   The command prints only a success count. Keep the ID in the operator's
   private environment; do not put it in a report or Page.
4. Use the original passkey on the MatPort fixture without re-enrolling. The
   page must report a matching canonical account, then complete MatPort
   sign-out. Confirm the old MatMetrics session does not authenticate against
   MatPort.
5. Record pass/fail and the iPhone/iOS and Safari versions. Do not record the
   account ID, password, email links, credential IDs, public-key bytes,
   cookies, session IDs, authorization headers, tokens, or D1 rows.
6. Immediately disable the rehearsal flag and verify the page and proxy APIs
   return `404`. Restore the recorded previous Vercel deployment if disabling
   does not take effect. Delete both rehearsal Workers and D1 databases,
   remove the Vercel rehearsal env values, and delete the dedicated Access
   service token and policy/app attachments. Remove the test passkey from the
   iPhone. Record cleanup as pass/fail only.

The hosted passkey route does not expose password recovery or session-revocation
endpoints. Those checks stay in the existing isolated fake-email browser
regression. Keiko token exchange and MatTrakker integration remain separate.

## Result record

| Evidence | Result |
| --- | --- |
| MatMetrics sign-in with enrolled iPhone passkey | PENDING |
| MatPort sign-in with the same passkey, no re-enrolment | PENDING |
| MatPort sign-out | PENDING |
| iPhone model and iOS version | Not recorded |
| Safari version | Not recorded |
| Resource, route, and passkey cleanup | PENDING |

If there is no iPhone, a trusted HTTPS route, separate disposable D1s, or
verified Access isolation, keep the corresponding result **PENDING**. Do not
substitute a virtual authenticator for the device check.

## Rollback and cleanup commands

Run these only in the separately approved hosted window, after disabling the
route and verifying `404`. Remove the rehearsal Vercel variables, then the
Access applications, Service Auth policy and service token. Delete only the
named fixture Workers and D1 databases. If the Vercel production alias needs
to return to its pre-test state, restore the recorded #1003 deployment and
verify the rollback status:

```sh
# From the MatMetrics project directory, with the correct Vercel project linked.
vercel rollback dpl_7bzUCsNY1bapNqyw3nyUMXrxp5XZ
vercel rollback status

# From the MatMetrics worker directory, delete only its rehearsal resources.
(cd workers/matmetrics-auth && npx wrangler delete --config wrangler.rehearsal.jsonc)
(cd workers/matmetrics-auth && npx wrangler d1 delete matmetrics-auth-rehearsal --skip-confirmation)
```

```sh
# From the MatPort repository root, delete only its rehearsal resources.
npx wrangler delete --config wrangler.rehearsal.jsonc
npx wrangler d1 delete matport-auth-rehearsal --skip-confirmation
```
