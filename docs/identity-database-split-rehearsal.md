# Local identity database split rehearsal

This rehearsal exercises the ownership boundary with synthetic rows, three disposable local D1 databases, and the existing virtual passkey handoff. It does not change production configuration or copy real accounts.

## Ownership

| Data | Owner after the switch | Rehearsal behavior |
| --- | --- | --- |
| Better Auth `user` row and canonical ID | MatPort identity D1 | Backfilled from a synthetic MatMetrics source row; MatPort is the only writer after switch. |
| MatMetrics `app_users` row | MatMetrics app D1 | Keeps the original canonical ID. |
| MatMetrics `auth_identities` provider mapping | MatMetrics app D1 | Maps `provider_subject` to the same `app_user_id`; uniqueness and a conflict trigger prevent double links. |
| MatMetrics application data | MatMetrics app D1 | Preferences and plugin overrides remain keyed by the original `app_user_id`. |

The post-split MatMetrics D1 has no Better Auth `user` table and no cross-database foreign key. MatPort owns identity records; MatMetrics owns its app-user mapping and application data.

## Run locally

### One-account gate candidate

The current exact route rehearsal passed on these local implementation refs:

| Repository | Exact tested ref | Relationship to reviewed main |
| --- | --- | --- |
| MatPort | `ba2aa62e0ed18ca305dcd8890356d9e2a1d39863` | Based on `3a36d1debaacf171bff14ebb45013f259f9d8bf7` (#26 merged) |
| MatMetrics | `56710506e643c295f0d67c1485b18b81e8808295` | Based on `da5df3f9caabbdf4b9915ad0d4fb810971dfc98d` (#1033 merged) |
| Keiko Dojo | `ec490edd0aaf90753edb15e505e0576e374786ad` | Based on `280698f08e46f7b5669cd17512fa4240a513c335` (#93 merged) |

These are the exact implementation refs exercised by the local route rehearsal.
MatPort #28 also contains follow-up passkey fixture and documentation changes;
MatMetrics #1034 and Keiko #95 are pinned to the refs above. The PRs are open
for review. Keiko's code retains #93's alternate-issuer rejection and adds the
approved pilot issuer pair. MatMetrics adds the approved handoff and exact
verifier pairs. The browser fixture uses the ordinary same-origin sign-in
route and server-side handoff; it does not explicitly select the candidate
Worker.

The server gate checks the actual signed app mapping. Existing legacy sessions
remain readable; the legacy writer guard blocks the enrolled identity in pilot
and rollback modes. The browser route fixture uses ordinary same-origin sign-in
and the server-side handoff; it does not explicitly select the candidate
Worker. Its issuer/JWKS/audience contract is approved for local implementation
and testing only. A MatPort session retains MatPort as writer after the
application route rolls back. Production remains NO-GO.

For `npm run test:identity-split`, use Node 24.22.3 and npm 11.19.1. The test reads the real MatMetrics migrations from a sibling checkout and invokes Wrangler with `--local` for every database operation.

```sh
git clone https://github.com/CyanAutomation/matport.git
git clone https://github.com/CyanAutomation/matmetrics.git
git clone https://github.com/CyanAutomation/keiko-dojo.git
git -C matport fetch origin codex/issuer-handoff-20261224
git -C matport checkout -b codex/issuer-handoff-20261224 origin/codex/issuer-handoff-20261224
git -C matmetrics fetch origin codex/issuer-handoff-20261224
git -C matmetrics checkout -b codex/issuer-handoff-20261224 origin/codex/issuer-handoff-20261224
git -C keiko-dojo fetch origin codex/issuer-handoff-20261224
git -C keiko-dojo checkout -b codex/issuer-handoff-20261224 origin/codex/issuer-handoff-20261224
cd matport
npm ci
MATMETRICS_CHECKOUT=../matmetrics npm run test:identity-split
```

The test creates uniquely named legacy MatMetrics, MatPort identity, and MatMetrics app D1s under a temporary directory. It deletes their state in a `finally` block. Do not remove `--local` or add `--remote` when changing this harness.

The earlier three-D1 split baseline used the following pinned revisions:

| Repository | Revision | Required runtime |
| --- | --- | --- |
| MatPort (codex/local-recovery-rehearsal) | `f64b2b430f2baf8406304d5000dc155e5bb3f8cf` | Node 24 for the MatPort package; Node 26 for this runner |
| MatMetrics | `56710506e643c295f0d67c1485b18b81e8808295` | Node 26 |
| Keiko Dojo | `e55e7a145de974456edf9bf1241a8d34dddc7b36` | Node 26 |

Install each checkout's locked dependencies, then run from the MatMetrics checkout with Node 26. The historical split baseline used MatPort `f64b2b430f2baf8406304d5000dc155e5bb3f8cf` on `codex/local-recovery-rehearsal`; the current route regression uses the exact pins stated above and binds the revision guard to the local MatPort checkout:

```sh
cd matport && npm ci
cd ../matmetrics && npm ci && npm --prefix workers/matmetrics-auth ci
cd ../keiko-dojo && npm ci
cd ../matmetrics
MATPORT_REHEARSAL_REVISION="$(git -C ../matport rev-parse HEAD)" \
MATPORT_REHEARSAL_BRANCH="$(git -C ../matport branch --show-current)" \
MATMETRICS_CHECKOUT="$PWD" KEIKO_DOJO_LOCAL_ROOT=../keiko-dojo \
  node --import tsx --test ../matport/e2e/identity-split-route-rehearsal.test.mjs
```

The runner verifies all three pins and requires clean MatMetrics and Keiko
checkouts. It uses a local Chromium executable at `/usr/bin/chromium` when
present; otherwise it uses Playwright's installed Chromium. Set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE` to a local browser path when needed. Run from
the MatMetrics checkout so `tsx` loads its `@/` TypeScript path mapping.

Run the three-D1 split fixture with Node 24 from MatPort:

```sh
cd ../matport
MATMETRICS_CHECKOUT=../matmetrics node --test scripts/identity-split-rehearsal.test.mjs
```

Both commands use local Wrangler D1 storage only. Do not pass credentials or use remote D1 flags.

## Checks performed

1. Create a legacy MatMetrics D1 using its real auth migrations and synthetic `example.test` data. The split-only rehearsal seeds three users, preferences, and plugin settings.
2. Create MatPort identity D1 using its checked-in Better Auth and passkey schemas. Backfill the synthetic `user` profile fields, including the canonical `id`, and compare the complete rows.
3. Populate MatMetrics-owned app-user rows and application data. Simulate interruption after one provider mapping is written, replay the mapping manifest twice, and assert three app users and three mappings remain. Attempt a conflicting provider link and require `IDENTITY_MAPPING_CONFLICT`.
4. Change one account's name and email in MatPort after switch, freeze further identity writes, then replay mappings during an application-route rollback. Resolve the account through MatMetrics' mapping and confirm the updated profile still comes from MatPort under the original ID. Confirm application data remains attached to that ID.

The end-to-end test uses the same three ownership roles with disposable local D1s: the real MatMetrics Auth Worker as the legacy source, the real MatPort Worker as the identity target, and the real MatMetrics Data Worker as app-data owner. A fourth disposable D1 holds a synthetic pre-existing Keiko session. It creates and verifies one synthetic account using the fixture's fake inbox, registers one Chromium virtual passkey, backfills its profile and public passkey record, and signs into the actual MatPort Worker with that same credential. It then obtains the existing MatMetrics API bearer token, checks that `sub` and `appUserId` equal the original canonical ID, and calls MatMetrics' actual API route dispatcher for preferences and sessions. Preferences come from the local MatMetrics Data Worker; the session comes from a local Keiko Worker through the server-side token gateway. The test checks that the short-lived Keiko token is sent only server-to-server and is absent from route response bodies and headers.

The current full local Node 26.15.1 browser route run passed 1/1 on the exact
refs in the table above. It verified one synthetic verified account, one
public virtual-passkey record, one test-only recovery link consumed once with
replay rejected, revocation of the prior session, and fresh MatPort sign-in
under the same canonical ID. It also verified failed missing/conflicting
mappings, a changed profile, preserved MatMetrics preferences and the existing
Keiko session after route-only rollback, no Keiko token in browser responses,
and MatPort as the only identity writer. The Node 24 three-D1 fixture also
passed with three synthetic identities. Account IDs, passwords, links, and D1
files are regenerated on each run.

The route harness uses an exact E2E allowlist for its two disposable auth
Worker origins. It reconstructs same-origin Fetch Metadata only when the
request and initiating frame match the exact test origin. Production handoff
remains default-off.

The related locked checks passed on the local implementation refs: MatPort
`npm test` (6 files, 42 tests), `npm run test:identity-split` (2/2 with three
synthetic identities), dry-run build, typecheck, and local D1 migration check;
MatMetrics' full `npm run verify` (1,255 app tests, 38 Auth Worker tests,
typechecks, production build, and Go tests) before the Fallow-only refactor,
then 14 handoff, verifier, gateway, and route tests plus typecheck on the
refactored PR head; Keiko `npm test` (15 files, 138 tests), typecheck, contract
check, and dependency audit. Fallow details are in the issuer contract. The
Go 1.26.0 toolchain was used from a checksum-verified user-local install
because the environment's `/usr/bin/go` is a different CLI.

The route harness refuses to dispatch a MatMetrics route unless the app D1 has exactly one `better-auth` mapping for the canonical provider subject. A missing mapping returns `409` before the app handler is called. The app D1's conflict trigger rejects a second provider link, and a separate-account canary checks that the original account's route response contains no other account's data. MatMetrics' current API handler still authenticates the signed canonical `sub`/`appUserId`; this does not add a runtime mapping lookup to product routes.

After the application route has switched to MatPort identity, the browser changes the synthetic profile through MatPort's existing user-update endpoint. The route-only rollback phase briefly freezes MatPort profile updates, replays the original mapping twice, and calls MatMetrics' actual route dispatcher again. It verifies the changed profile remains in MatPort under the same canonical ID, the MatMetrics preferences and existing Keiko session remain attached to that ID, the legacy profile did not become a second write, and MatPort remains the writable identity store. No writer handback is implemented or rehearsed.

## Rollback plan

The default is route-only rollback: briefly freeze MatPort identity writes, reconcile and verify MatMetrics' canonical app-user mappings, return the application route to MatMetrics, then resume MatPort writes. MatMetrics continues to resolve identity through MatPort. This gives the application a way back without switching database writers twice. The rehearsal verifies the changed profile through the original mapping and verifies that MatPort can write again after reconciliation.

Do not rehearse a writer handback as part of the default rollback. Rehearse that separate path only if MatMetrics must take over identity writes because MatPort is unavailable. The handback needs its own freeze, change reconciliation, mapping validation, and single-writer checks before MatMetrics is allowed to write. Until that contingency is designed and passes, an identity-store outage calls for recovery forward; it does not authorize concurrent writers.

## One-account pilot readiness

The remote mapping check ran once against one disposable Cloudflare D1 named `matmetrics-app-rehearsal` (UUID `014974ed-c047-4aef-b5d1-e16f48bf4434`, created 2026-12-20). It contained only the minimal `app_users` and `auth_identities` schema, one synthetic app-user row, and one exact `better-auth` mapping. The SQL generated by `buildMappingPreflightQuery` returned one row with four numeric counts of `1`; `evaluateMappingPreflight` returned `READY`. The selected environment's Wrangler CLI was not authenticated, so the query ran through the Cloudflare D1 API and the returned row was evaluated with the same checked-in helper. This confirms the remote SQL and numeric evaluator, not Wrangler CLI authentication. The D1 was deleted, a name lookup returned no matches, the temporary config was removed, and the synthetic ID was cleared. Production `matmetrics-data` was not queried.

Preparation does not change live routing or run a remote preflight. The current documented MatMetrics sign-in origin is `https://matmetrics-teal.vercel.app`; its WebAuthn relying-party ID is `matmetrics-teal.vercel.app`. Keep both values unchanged. Before any separately approved pilot, recheck the browser origin, active sign-in route, and RP ID. Stop if they do not match exactly.

The operator preflight in `scripts/identity-pilot-preflight.mjs` is read-only. It requires exactly one `better-auth` mapping with both `provider_subject` and `app_user_id` equal to the supplied canonical ID, and requires the matching `app_users` row. It returns exit code `0` when ready, `1` for a missing or conflicting mapping, or `2` when the query cannot complete. It prints no account ID and does not repair, insert, or delete rows. Treat every nonzero result as a pilot blocker. Run the local synthetic coverage with `npm run test:identity-split`; it checks ready, missing, and conflicting states against a disposable local D1.

For a future separately approved one-account pilot, run the remote form from the MatMetrics data Worker directory, using its installed Wrangler and `wrangler.jsonc`. Enter the approved canonical ID through a non-logged prompt or protected operator shell; do not put it in shared logs or a command transcript:

```sh
cd "$MATMETRICS_CHECKOUT/workers/matmetrics-data"
read -r -s -p 'Approved canonical ID: ' MATPORT_PILOT_CANONICAL_ID; printf '\n'
export MATPORT_PILOT_CANONICAL_ID
node "$MATPORT_CHECKOUT/scripts/identity-pilot-preflight.mjs" --remote --database matmetrics-app-rehearsal --config /tmp/matmetrics-app-rehearsal.wrangler.jsonc
unset MATPORT_PILOT_CANONICAL_ID
```

For any future operator run, the temporary Wrangler config must bind only `matmetrics-app-rehearsal` and use that D1's verified UUID. The command submits one fixed `SELECT` with `--remote` and performs no writes. Do not continue unless it returns `READY`; a blocked or failed query leaves routing unchanged. The disposable D1 used for this rehearsal has already been removed. The earlier Wrangler command remains unverified from this environment because Wrangler was not authenticated there.

### Hosted one-account pilot plan (separate approval)

The [isolated hosted rehearsal package](hosted-issuer-handoff-rehearsal-package.md)
is approval-ready and remains unprovisioned. It fixes one isolated Vercel
project, four Workers, at most three D1s, one synthetic enrolled account and a
canary, a 30-minute activation window, explicit cleanup and stop conditions,
and the D1 count-lag rule: enumerate every list page, verify stable rows, then
individually read each exact name/UUID and Worker binding before migrations.
Aggregate list-count lag is acceptable only when those direct checks match.

`READY` proves only that one remote mapping and app-user row satisfy the read-only gate. It does not prove hosted MatPort sign-in, recovery, Keiko access, or rollback. Keep those checks in a separate hosted rehearsal with its own resource and activation approval.

1. Reconfirm the browser sign-in origin and WebAuthn RP ID immediately before setup. The current documented values are `https://matmetrics-teal.vercel.app` and `matmetrics-teal.vercel.app`. Stop if either differs from the approved pilot values.
2. Provision isolated pilot resources only after approval: a test MatPort identity Worker and D1, a MatMetrics app D1 seeded with one synthetic account's mapping and preferences, a Keiko fixture containing that account's synthetic session, and a test-only mail sink. Keep production D1s, Workers, issuer settings, real mail, and live traffic outside the fixture. Any preview route or auth-routing change needs separate approval.
3. Before routing the synthetic account, require a clean `READY` result and check the isolated services and mail sink. Success requires sign-in through the hosted MatPort Worker at the approved origin/RP ID with the same canonical ID; one-use recovery that revokes the old session and allows fresh sign-in under that ID; MatMetrics preferences and the existing synthetic Keiko session through the server-side gateway; no downstream token in browser responses; and no unrelated account data.
4. Change one synthetic profile field after the app route points at MatPort. Rollback succeeds only if returning the app route to MatMetrics preserves that profile, the same canonical ID, preferences, and Keiko data, while MatPort remains the sole identity writer. Freeze MatPort writes only for mapping reconciliation, then resume them after verification.

Stop for a missing, conflicting, or malformed mapping; origin/RP mismatch; recovery or session-revocation failure; token leakage; cross-account data; service errors; or inability to prove route-only rollback. If MatPort is unavailable, recover forward; a writer handback is outside this pilot plan. Existing MatMetrics auth-session migration and physical-device passkeys remain untested.

Before any approved route change, the one-account recovery checklist is:

1. Confirm the account can sign in at the unchanged origin and that the returned canonical ID is the expected account. Confirm the MatMetrics app mapping and existing preferences resolve to that same ID.
2. Confirm the account's existing verified recovery channel is reachable through the supported recovery path. Check that the recovery link is single-use, that a completed credential reset invalidates the prior session, and that a fresh sign-in still resolves to the same canonical ID. Stop if recovery availability or session revocation is unclear. The synthetic fake-inbox run proves local recovery behavior only; this pilot preparation does not contact a real mailbox.
3. Confirm the existing Keiko session remains readable through MatMetrics' server-side gateway and that no downstream token appears in browser responses. Check an unrelated synthetic/account canary to confirm its data is not returned.

If route-only rollback is needed after a separately approved pilot starts, briefly freeze MatPort identity writes, verify the canonical mapping and app-user row, return only the application route to MatMetrics, and verify the same account's updated profile and existing data under the original ID. Resume MatPort writes after the route check. MatPort remains the sole identity writer throughout; do not hand writes back as part of this rollback. If the mapping is missing or conflicting, stop and keep the current route until a separately approved reconciliation is complete.

## Limits

The rehearsal proves local D1 behavior for synthetic profile rows, mapping retries, conflict rejection, application-data links, one-use recovery and prior-session revocation, a fresh MatPort session under the original ID, an existing Keiko session read through MatMetrics, and the route-only rollback read path. It does not migrate production schemas or traffic, update live MatMetrics services, exercise a distributed transaction between D1s, transfer password hashes, backfill existing MatMetrics authentication sessions, or exercise a physical-device passkey. The private virtual credential stays in Chromium and is not exported. No real mail, production account or data, deployment, Vercel change, MatTrakker integration, or writer handback is used.
