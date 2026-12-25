# Isolated hosted issuer and handoff rehearsal package

**Status: approval-ready package; no hosted resources created.** The issuer,
JWKS, audience, and sign-in handoff contract is approved for local work. This
package scopes a separate hosted rehearsal only. It does not authorize
provisioning, production deployment, live alias changes, production variables,
or real email.

The current reviewed main refs for this rehearsal are MatPort
`6c0a3c45ca6f5d9efa604fefeca9859a66560a80` (#32), MatMetrics
`cb357f8de5d2460ebcf0bba8f9cfe146ef475b5a` (#1037), and Keiko Dojo
`cc009346a15ff997e13a9fd29bfd17027cc403b9` (#96). All three PRs are merged
and their post-merge CI is green. Hosted behavior, resource bindings, and the
hosted D1 count-lag preflight have not been exercised on these refreshed refs.
The refreshed local cross-repository browser route rehearsal passed 1/1 on
these exact refs, using synthetic identities and three disposable local D1s.
It verified recovery and session revocation, linked preferences and the Keiko
session, profile continuity, and route-only rollback. Physical-device passkeys,
hosted ingress, deployment, real accounts, and real email were not exercised.

## Ingress diagnosis · 25 December 2026

The six historical 403 responses remain unattributed. Their records lack a
connection status, Ray ID, and Worker entry marker. Earlier Access logs cannot
be correlated to those responses. A 404 from the deleted Worker only established
reachability. The refreshed local diagnostic passed 17 cases with simulated
Access and SSO.

A fresh isolated diagnostic from the approved Mac mini network path used
synthetic requests and redacted correlation data. Cloudflare Access returned
403 for the anonymous request before Worker entry. With Access authorization,
the expected origin reached the Worker and returned 401 for invalid synthetic
credentials. A wrong origin reached the Worker and returned 403 with
`INVALID_ORIGIN`. These observations identify the layers for the fresh probes
only. The diagnostic Worker, Access application and service token were removed
and their absence verified. Production configuration was unchanged.

## Purpose and boundary

Exercise the MatPort identity handoff for one synthetic enrolled canonical ID
on an isolated origin. The MatPort auth Worker is the sole identity writer for
that account. The MatMetrics app D1 owns its application mapping and preferences;
Keiko owns a synthetic session. All other synthetic users remain on the legacy
auth path. No production account or production D1 is in scope.

Use a dedicated, SSO-restricted Vercel project named
`matport-gate-rehearsal-20261224` with the exact origin
`https://matport-gate-rehearsal-20261224.vercel.app`. Do not attach a custom
domain, existing alias, production environment variables, or production
bindings. The isolated project may use a production-target deployment only
inside that project, with SSO access restriction and no public alias outside
the exact isolated origin. Verify this project boundary before any deploy.

The current production observation remains read-only: deployment
`dpl_A7A6Zah2sa6CSHPi8nuSR8ee43js` is READY at MatMetrics main
`da5df3f9caabbdf4b9915ad0d4fb810971dfc98d`; `matmetrics-teal.vercel.app` still
points to `dpl_7bzUCsNY1bapNqyw3nyUMXrxp5XZ` at commit
`6d09783a943bcbafb522953c670f3610c2313bdc` (#1003). Neither production
deployment nor alias is part of this rehearsal.

## Exact isolated resource inventory

Provision only these resources after separate hosted approval:

| Kind | Exact name | Sole binding or purpose |
| --- | --- | --- |
| Vercel project | `matport-gate-rehearsal-20261224` | SSO-restricted MatMetrics test origin above |
| Identity Worker | `matport-gate-identity-20261224` | MatPort Better Auth and passkey identity; binds only `matport-gate-identity-db-20261224` |
| Legacy Auth Worker | `matport-gate-legacy-20261224` | Synthetic legacy account path and additive synthetic auth tables; binds only `matport-gate-app-db-20261224` |
| Data Worker | `matport-gate-data-20261224` | App mappings and preferences; binds only `matport-gate-app-db-20261224` |
| Keiko Worker | `matport-gate-keiko-20261224` | Synthetic Keiko session API; binds only `matport-gate-keiko-db-20261224` |
| Identity D1 | `matport-gate-identity-db-20261224` | MatPort user/profile/passkey records and private pilot inbox for one synthetic address |
| App D1 | `matport-gate-app-db-20261224` | MatMetrics app-user mapping/preferences plus the isolated legacy auth tables required by the test topology |
| Keiko D1 | `matport-gate-keiko-db-20261224` | One synthetic pre-existing Keiko session |

Use no more than these three D1 databases. Identity and Keiko each bind only
their named D1. The Data Worker binds only the app D1. The Legacy Auth Worker
shares that same app D1 only for the additive synthetic auth tables required by
the topology. Before hosted approval, locally validate this shared-binding
shape and its migrations against disposable D1s. Reject any topology that
requires a production binding or extra hosted D1.

Create one synthetic enrolled identifier, `synthetic-pilot@example.test`, one
server-enrolled canonical ID, and one non-enrolled canary. Use a private,
operator-only inbox credential that expires within ten minutes. Do not use a
real email address or route mail to a public inbox. Keep test passwords,
Access credentials, service tokens, handoff secret, canonical ID, and generated
credentials out of logs, reports, Pages, browser code, URLs, and source.

Configure each isolated Better Auth Worker with its own exact Worker origin as
`AUTH_PUBLIC_URL`/`MATMETRICS_AUTH_PUBLIC_URL`, the exact isolated Vercel origin
as its frontend/trusted origin, and that Vercel hostname as its passkey RP ID.
Do not deploy the checked-in
`workers/matmetrics-auth/wrangler.rehearsal.jsonc` unchanged; its frontend
origin still names the live `matmetrics-teal.vercel.app` host.

Build the isolated legacy Auth Worker from the pinned MatMetrics source with
`npm run rehearsal:build -- --shared-app`. This bundle aliases Resend to
`rehearsal/shared-app-fake-resend.mjs`, which accepts only
`synthetic-canary@example.test`, verifies that fixture in the isolated D1, and
makes no outbound email call. Set `MATMETRICS_REHEARSAL_FAKE_EMAILS=true`,
`MATMETRICS_AUTH_EMAIL_FROM` to an `.example.test` sender, and a nonempty,
throwaway `RESEND_API_KEY` only to satisfy the Worker configuration check; do
not use a real Resend credential. Missing the key or sender returns JSON
`503 AUTH_EMAIL_DELIVERY_UNAVAILABLE` before Better Auth. That response is
distinct from the preserved plain-text 403, which has no Worker error code.
Run the pinned Worker’s `npm run test:rehearsal` suite before deployment.

## D1 count-lag preflight

Cloudflare list counts can lag after resource creation. Enumerate every list
page, verify the complete stable rows, individually read the three exact
expected name/UUID pairs, and confirm each matching Worker binding contains
only its isolated pilot D1, never production. Aggregate count lag alone is
acceptable; a missing or mismatched ID/binding blocks migration.

After the exact app D1 exists, run the read-only identity preflight against
that D1 using its individually verified UUID. The required counts are exactly
one subject row, one canonical ID row, one exact subject-to-canonical match,
and one matching app-user row. A missing, duplicate, mismatched, unreadable,
or wrong-D1 row blocks activation. Do not repair mappings during preflight.

## Required test sequence

1. **Inventory and access.** Read every list page until pagination is complete.
   Individually fetch all three named D1s and all four Workers by exact ID.
   Check each Worker binding UUID against the table above. Confirm the
   Vercel project is SSO-restricted and the isolated origin has valid TLS.
   Protect each Worker hostname with a dedicated Cloudflare Access Service Auth
   policy limited to the required operator service token. Anonymous direct
   calls must fail; authenticated health checks must reach the intended
   fixture only.
2. **Preflight and enrollment.** Apply isolated migrations only after the D1
   UUIDs and binding inventory pass. Seed the synthetic account and one canary.
   Require read-only D1 counts `1/1/1/1` for subject, canonical ID, exact
   mapping, and app user. The app mapping must contain exactly the server-owned
   canonical ID `C`.
3. **Issuer rejection.** Verify the MatMetrics and Keiko verifiers accept only
   the exact legacy and MatPort issuer/JWKS pairs. Reject unknown/wrong issuer,
   mismatched signing key, unknown pilot subject, wrong or missing audience,
   multiple audiences, `sub`/`appUserId` mismatch, missing/ambiguous mapping,
   and client route/issuer/JWKS claims. A submitted identifier may select only
   the fixed auth Worker. MatPort credential verification remains necessary.
4. **Legacy canary.** Sign in and read/write through the non-enrolled legacy
   account. Confirm its issuer, cookie, session, preferences, and Keiko route
   stay on their legacy behavior and that it cannot see `C` data.
5. **Pilot sign-in and continuity.** Sign in as the synthetic enrolled user
   through the ordinary same-origin path. Verify the MatPort session maps to
   the same `C`, preferences remain attached to `C`, and the existing synthetic
   Keiko session is returned through MatMetrics. The Keiko exchange must be
   server-only, `sessions:read`, and no more than five minutes. Confirm no
   Keiko token occurs in browser response bodies, headers, cookies, redirects,
   or storage.
6. **Write and recovery guards.** Require legacy identity writes and old legacy
   reset-token writes for `C` to reject. Complete recovery once through the
   MatPort path, reject replay, and verify the pre-recovery MatPort session is
   revoked. Fresh sign-in must still resolve to `C`. No client flag or
   unverified email claim may grant access.
7. **Profile and route-only rollback.** Change one synthetic profile field
   through MatPort. Freeze MatPort writes only while reconciling the exact app
   mapping, then return only the application route to MatMetrics. Verify the
   changed profile, same `C`, preferences, and existing Keiko session remain
   reachable. Resume MatPort writes after verification. MatPort remains the
   sole identity writer throughout; no writer handback is in scope.
8. **Cleanup.** Remove only the exact isolated Workers, D1s, Access policy and
   token, and isolated Vercel env/project resources created for this package.
   Individually verify each exact resource is gone and enumerate every list
   page again. Aggregate list-count lag is acceptable only when exact reads
   confirm deletion; any remaining exact ID blocks closure. Keep production
   deployment and alias unchanged.

## Activation window and stop conditions

Use one activation window of at most 30 minutes. Give the synthetic inbox
credential a lifetime below ten minutes. Expire the route gate and operator
credentials automatically at the end of the window. Any failure, timeout, or
unverified step closes the pilot route and leaves production untouched.

Stop on any origin, TLS, Access, D1 UUID, Worker binding, issuer/JWKS,
audience, mapping, session revocation, replay, token-leak, cross-account, or
single-writer mismatch. Also stop if the nonpilot legacy account changes
behavior, the exchange token reaches the browser, the exact mapping counts are
not `1/1/1/1`, or the app cannot restore its route without returning identity
writes to MatMetrics.

Hosted passkey routes remain off for this package. The checks use the isolated
synthetic sign-in and recovery paths approved for the rehearsal; a physical
passkey test needs its own explicit scope. Do not deploy to or alter the
existing MatMetrics production alias as a shortcut.

## Approval record

The trust contract approval permits local implementation and exact-ref local
tests. Before creating any listed hosted resource, obtain a separate approval
for this package and its activation window. Until that approval and a passing
hosted rehearsal, production remains **NO-GO**.
