# Isolated hosted issuer and handoff rehearsal package

**Status: production remains default-off and NO-GO.** The latest hosted
window passed ingress, migrations and mapping preflights but stopped at the
unconfigured legacy history path with HTTP 503. The follow-up requires a
fresh, explicitly approved isolated window.

The reviewed source pins are MatPort
`04601493d30d42dd011867585ba0613e3fbfc7a0` (#35), MatMetrics
`7cf5a59c401d7293696664037048e23c2e0449cc` (#1040), and Keiko Dojo
`1be8c9528ed48769765886f292d4f473191c1636` (#98). The MatPort
follow-up adds the synthetic canary seed and refreshes the MatMetrics pin.
The isolated fixture is disabled by default and cannot run on production.
The previous browser rehearsal established local identity and route-only
rollback behavior. The hosted recovery, continuity, token isolation and
rollback gate remains outstanding.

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

The previous window used a dedicated, SSO-restricted Vercel project named
`matport-gate-rehearsal-20261224` with the exact origin
`https://matport-gate-rehearsal-20261224.vercel.app`. Do not attach a custom
domain, existing alias, production environment variables, or production
bindings. The isolated project may use a production-target deployment only
inside that project, with SSO access restriction and no public alias outside
the exact isolated origin. Verify this project boundary before any deploy.

The previous production observation was read-only: deployment
`dpl_GRUDa8KBwzCxJr64hJFHagpFbSe7` is READY at MatMetrics main
`cb357f8de5d2460ebcf0bba8f9cfe146ef475b5a`; `matmetrics-teal.vercel.app` still
points to `dpl_7bzUCsNY1bapNqyw3nyUMXrxp5XZ` at commit
`6d09783a943bcbafb522953c670f3610c2313bdc` (#1003). The live alias is outside the rehearsal scope. Recheck it before and after the window.

## Preparation readback · 25 December 2026

GitHub main refs were rechecked against the three commits above. All returned
post-merge workflows completed successfully. Vercel reports #1037 READY at
`dpl_GRUDa8KBwzCxJr64hJFHagpFbSe7`. The live alias still resolves to
`dpl_7bzUCsNY1bapNqyw3UMXrxp5XZ` at #1003. READY does not change the alias.

The Cloudflare inventory returned six D1s on one page, 15 Workers, one Access
application and zero service tokens. No matching rehearsal resources were
listed. Three D1 slots fit within the documented ten-database limit. The
isolated Vercel project was not found in the intended team. From the Mac mini,
all four planned Worker hostnames and the isolated Vercel hostname completed
TLS verification and returned HTTP 404 before provisioning. This establishes
pre-provisioning ingress only. Verify authenticated Access and application
behavior after deployment.

The approved activation window was at most 30 minutes from explicit approval.
Use only the exact inventory below, with expiring credentials and synthetic
data. Stop on the first failed gate, close the route, remove only resources
created for this rehearsal, and verify their absence. No production change is
authorized by this package.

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

## Preparation history · 26 December 2026, before PR #34

The seed that failed in the prior window is now generated by
`scripts/hosted-rehearsal-seed.mjs`. It lets migration 0005 create the
legacy canary mapping and explicitly creates only the pilot mapping. The
same statements are used by the hosted operator and
`npm run test:hosted-seed`. That test applied the actual migrations to three
disposable local D1s, executed the seed twice and checked read-only
`1/1/1/1` preflights for both synthetic accounts. The local browser route
rehearsal passed on the refreshed Keiko #99 pin. The new seed and inbox expiry
guard are local rehearsal changes based on MatPort #33 and are not merged
into main. The inbox endpoint now rejects credentials with no expiry, an
expired deadline, or more than ten minutes remaining.

All three remote main refs and their push workflows were rechecked. The
Cloudflare inventory contained six D1s, 15 Workers, one Access application
and zero service tokens, with no matching rehearsal resources. The isolated
Vercel project search returned zero matches. From the Mac mini, TLS succeeded
and the five planned hostnames returned 404. Those responses establish only
pre-provisioning reachability. The actual bindings and Access ingress must
be checked after creation.

## Credential destinations and window

Use fresh random staging-only secrets. Send the Data Worker HMAC secret to
its isolated Worker and the isolated Vercel project as
`MATMETRICS_INTERNAL_API_SECRET`. Send the separate expiring server Access
token only to the isolated Vercel project as server-only
`MATPORT_REHEARSAL_ACCESS_CLIENT_ID` and
`MATPORT_REHEARSAL_ACCESS_CLIENT_SECRET`. Its policies cover the four exact
Worker origins. The Keiko reader token may reach only the two auth origins and
is stored only in the isolated Keiko Worker. The operator token stays on the
Mac mini. The separate handoff signing secret is server-only in the isolated
Vercel project. Never reuse production secrets or send any token to browser code.
The project also requires `NEXT_PUBLIC_BETTER_AUTH_ENABLED=true` at build time.
The fake mail key is a throwaway value used only by the isolated legacy Worker.
The private inbox credential expires in less than ten minutes. No real mail
provider is contacted.

The next window requires explicit approval for this inventory and credential
transfer. Allow at most 30 minutes from approval, including cleanup. Stop
activation early enough for manual Vercel project deletion and verification.
First create only the identity Worker and its exact Access application and
operator token. Prove authenticated Mac mini ingress with matching Access and
Worker logs before creating any D1 or other service. Retain that Worker and
Access identity, attach the verified isolated D1 in a new Worker version, and
recheck ingress and bindings. Continue with the required test sequence above.
A failure closes the route and triggers cleanup. Production remains **NO-GO**.

## Fresh ingress preparation

MatPort #34 merged the seed, expiry guard and curl probe into main. Keiko
`1be8c95` differs from the prior pin only in its CI workflow. The current
local preparation updates the Keiko pins and adds a reusable identity
health-probe entry point and offline transport tests. See
[the ingress checklist](hosted-identity-ingress-checklist.md) for the exact
Access policy, log correlation and stop conditions.

The 26 December inventory read found 15 Workers, six D1s, one Access
application and zero service tokens, with no matching rehearsal resources.
The isolated Vercel project search returned zero matches. The live alias
remained on deployment `dpl_7bzUCsNY1bapNqyw3UMXrxp5XZ`. Repeat these reads
immediately before any approved window. No resources or credentials were
created for this preparation.

With the local preparation changes applied to MatPort `d414570`, Node 24
typecheck, 49 unit tests, the disposable D1 seed replay and three offline curl
probe tests passed. The Node 26 cross-repository browser route rehearsal passed
1/1 with Keiko `1be8c95`. The health-only Worker entry point was tested without
a D1 binding. The staged and full-branch Fallow audits found no introduced or
worsened findings. These checks do not establish hosted ingress or the cause
of the earlier 403.

## Synthetic legacy history follow-up

The previous hosted window stopped at the nonpilot history request with HTTP
503. The next window requires fresh approval after the exact merged MatMetrics
and MatPort revisions are verified. Production remains default-off and NO-GO.

The hosted seed now assigns only the synthetic canary the reserved
`synthetic-rehearsal/legacy-history-fixture` repository on `main`. The
MatMetrics server reads a fixed Markdown session through the normal contents
scanner using an in-memory, read-only transport. It never contacts GitHub for
this owner. The pilot continues to use the separate Keiko fixture.

### Proposed isolated window

- Use a new SSO-protected Vercel project named
  `matmetrics-legacy-fixture-20261226` and its exact immutable preview URL.
  The server requires `VERCEL_ENV=preview`, that URL as `VERCEL_URL`, and
  an unexpired rehearsal flag with at most 30 minutes remaining. Do not use
  the production alias or production environment. Set the exact preview
  origin as the trusted frontend and passkey RP host for both isolated
  authentication Workers.
- Recheck the exact four Worker names, three D1 names and Access applications
  in the topology above before creating anything. Any existing matching
  resource blocks reuse. Record new IDs privately. Use separate expiring
  service tokens for the server, Keiko exchange and operator. Restrict each
  Access policy to its exact token and hostname. No real GitHub token,
  repository or email delivery is needed.
- From the Mac mini verify DNS and TLS, then run the anonymous and authorized
  identity ingress probes. Match the probe, Ray ID, Worker entry and result,
  and Access allow event. Poll for delayed Access evidence at most every
  10 seconds for two minutes while retaining the same configuration. Stop
  if the evidence remains absent or ambiguous.
- Enumerate every D1 page and read each exact name and ID. Verify all four
  Worker bindings against the isolated IDs. Apply the shared app/auth
  migrations once, the identity and Keiko migrations, and the rehearsal
  guards. Replay the synthetic seed twice. Both mapping preflights must
  return numeric `1/1/1/1`.
- Before login, call the preview's
  `/api/internal/legacy-history-rehearsal/ready` with the private,
  expiring `MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN` on the authorization
  header. Require HTTP 200 and `{"ready":true}`. The endpoint checks the
  stored canary configuration and reads the known session through the
  storage scanner. A missing or wrong token, expired window, wrong origin or
  production deployment must remain closed. Never put the token in a URL
  or browser code.
- Exercise the canary sign-in and history, both routing outcomes, pilot
  sign-in and single-use recovery. Verify replay rejection, prior-session
  revocation, canonical ID, preferences and distinct Keiko continuity,
  rejected enrolled legacy writes and no browser downstream token. Roll
  back application routing only, keeping MatPort the sole identity writer.
- Retain the configuration until the required Access, Worker, application
  and data evidence is correlated. Close the gate, delete only the exact
  resources created for this window, verify complete inventories and confirm
  the production alias is unchanged. Stop on any unexpected response.
  A separate physical-passkey pilot requires a fully passed hosted gate and
  its own approval.

### Protected injection procedure

The 27 December window stopped before migrations after a Vercel bypass value
appeared in a tool result. The bypass was revoked and the isolated resources
were deleted. The historical 503 remains unattributed. Use the locally tested
[protected injection procedure](protected-rehearsal-injection.md) for any
future, freshly approved window. It keeps the Vercel response inside the
operator process and returns fixed status values only. No hosted validation
of the new helper has run.
