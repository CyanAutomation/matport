# Issuer, JWKS, audience, and sign-in handoff contract

For current implementation details and verified route/status behavior, see the
[MatPort API contract](api-contract.md). This document remains the historical
handoff decision and rehearsal record; its earlier proposed flows and refs are
not a substitute for current source or test results.

**Status: approved for local implementation and testing. Production pilot remains
default-off and NO-GO.** The user approved this contract as written before local
trust changes. Approval covers local implementation and tests only; it does not
enable production trust or authorize hosted resources, deployments, or routing.

## Scope and reviewed refs

The pilot applies to one server-enrolled canonical ID, `C`. MatPort remains the
only identity writer for `C` after cutover. MatMetrics continues to own its
canonical-to-app mapping and application data. Keiko continues to own its
existing judo session rows.

Current main refs reviewed:

| Repository | Ref |
| --- | --- |
| MatPort | `3a36d1debaacf171bff14ebb45013f259f9d8bf7` |
| MatMetrics | `da5df3f9caabbdf4b9915ad0d4fb810971dfc98d` |
| Keiko Dojo | `280698f08e46f7b5669cd17512fa4240a513c335` |

MatPort #26 and MatMetrics #1033 are merged. Keiko #93 was merged at
`280698f08e46f7b5669cd17512fa4240a513c335`; its regression rejects an alternate
issuer even when the signing key and subject match. The reviewed pre-change
MatPort fixture pinned the Keiko #93 commit and selected the candidate
explicitly; it did not establish production sign-in routing or issuer
coexistence. The local follow-up changes the fixture to use the ordinary
same-origin sign-in route and its server-side handoff. The exact local
implementation refs and test outcome are recorded below; these commits remain
unpushed.

At these refs, MatMetrics' token verifier and Keiko's verifier each still use
one configured issuer/JWKS pair. MatMetrics #1033 adds a default-off route
policy but does not change verifier trust. MatMetrics' `/api/auth/*` path is
still a single rewrite to its configured Auth Worker, and its Keiko gateway
verifies exchange tokens using the current single MatMetrics issuer/JWKS pair.
Keiko's accepted ADR also says browser headers and sign-in workflows do not
change. The one-account handoff below is a proposed scoped exception to those
current boundaries, not shipped behavior.

## Fixed issuer and key policy

MatMetrics TypeScript and Go APIs and Keiko may accept only the following two
explicitly configured issuer/JWKS pairs after this contract is approved:

1. **Legacy MatMetrics identity:** preserve the current exact production issuer
   and its current exact JWKS URL. Do not rotate, rename, broaden, or redirect
   this pair as part of the pilot. It continues to validate nonpilot sessions.
2. **MatPort pilot identity:** one exact HTTPS issuer origin and one exact
   MatPort JWKS URL, configured as a pair for the isolated or separately
   approved pilot. The issuer is the configured MatPort origin; its JWKS URL is
   fixed to that service's `/api/auth/jwks` endpoint. No wildcard host, URL
   supplied by a token, browser-selected verifier, or discovery redirect is
   accepted.

Verification may use an untrusted `iss` value only to select one entry from
this closed server-side pair list. Before returning a principal, the verifier
must validate the signature with that entry's JWKS, `alg=EdDSA`, exact `iss`,
exactly one service audience (no extra audience), expiration and time claims,
and `sub == appUserId`.
JWKS caches and key IDs stay scoped to their configured issuer. An unknown
issuer, wrong issuer/key pair, absent key, malformed token, or invalid claim
fails closed. A matching subject or signing key does not make an unlisted
issuer trusted.

## Audience and canonical identity

| Token | Issuer pair | Required audience | Identity and scope |
| --- | --- | --- | --- |
| MatMetrics application token | One of the two fixed pairs above | `matmetrics-api` | `sub == appUserId`; the MatPort pair is limited to `C` |
| Keiko service token | MatPort pair for `C`, or the existing legacy pair for existing nonpilot callers | `keiko-dojo-api` | `sub == appUserId == C` for the pilot; exact scope `sessions:read`; lifetime no more than 300 seconds |

An absent, malformed, multiple, or wrong audience is rejected. A token for the
MatMetrics API is not accepted by Keiko. Keiko must accept the MatPort pair
only for `C` and the exact `sessions:read` operation; it must continue to
reject a different or unlisted issuer even if the key, subject, and audience
otherwise match.

`C` comes only from server-owned enrollment and the verified signed subject.
The MatMetrics mapping check must return exactly one subject row, one canonical
ID row, one exact subject-to-canonical match, and one `app_users` row. Missing,
unavailable, mismatched, or ambiguous counts deny the pilot route. There is no
mapping repair, implicit fallback, or email-based identity join in a request.

## Browser sign-in handoff

The browser continues to use the exact MatMetrics first-party origin and its
existing same-origin auth facade. It never chooses a pilot flag, issuer, JWKS
URL, canonical ID, or target Worker. A server-owned enrollment registry is the
only route selector for the single pilot account. A submitted sign-in
identifier may be used only as a non-authorizing lookup hint to select the
fixed MatPort auth Worker for that enrollment; it must not create a principal,
session, application route, or Keiko access. MatPort must validate the actual
password, passkey assertion, or recovery proof and issue the signed identity
before anything is authorized. Email text or an unverified email claim is
never proof of identity or enrollment.

Unknown and nonpilot identifiers continue through the existing MatMetrics auth
path with generic failure behavior. A failed MatPort credential check for the
enrolled route does not fall back to legacy authentication. After successful
sign-in, the server verifies the issuer-specific signature, audience, `sub`,
and exact mapping before routing the enrolled account. Old legacy sessions for
nonpilot accounts retain their existing issuer, cookie, expiry, and behavior.
For `C`, old legacy sessions may retain application reads during the staged
handoff, but all legacy identity writes and old reset-token writes are denied.

The two auth services must not overwrite each other's browser session. Keep
each cookie host-only, `Secure`, `HttpOnly`, and `SameSite=Lax`, and give the
MatPort pilot session a distinct cookie name from the current legacy session.
No broader cookie domain or cross-origin cookie is introduced. The shared
canonical ID, not cookie name or email, joins application data and Keiko rows.
The MatMetrics gateway forwards exactly the one cookie selected by the verified
server-side session route, and rejects missing or ambiguous pilot/legacy cookie
state; it does not forward both cookies.

## Keiko exchange and recovery

For the pilot, MatMetrics first verifies its application session, then calls
MatPort server-to-server with the MatPort session cookie and bearer needed to
validate the same `C`. MatPort verifies both independently and checks that
`sub`, `appUserId`, expected user, and session user all equal `C`. It issues a
Keiko token for only `sessions:read`, audience `keiko-dojo-api`, and at most
five minutes. MatMetrics forwards it only to the fixed Keiko API. The token
must never appear in browser response bodies, headers, redirects, or client
storage.

MatMetrics verifies this issued token against the exact issuer/JWKS pair
selected by the already verified server route, then applies the existing
subject, `appUserId`, lifetime, and exact-scope checks before forwarding it.
The ordinary legacy exchange keeps its existing issuer/JWKS pair and behavior.

Recovery remains bound to the enrolled account and the existing verified
recovery proof. A successful recovery is single-use, rejects replay, revokes
the prior session, and permits a fresh MatPort sign-in under the same `C`.
Preferences and the existing Keiko session remain linked to `C`. A profile
change is written by MatPort and remains visible after an application-route
rollback. Rollback changes only the application route; it never transfers the
identity writer back from MatPort.

## Required rejection and continuity cases

| Case | Required result |
| --- | --- |
| Unknown or wrong issuer, wrong issuer/JWKS pair, wrong key, or unknown pilot subject | Reject before app routing or Keiko access |
| Missing, wrong, or ambiguous mapping; subject/canonical ID mismatch | Fail closed; do not write, repair, or route to another account |
| Missing or wrong `matmetrics-api` / `keiko-dojo-api` audience | Reject at the relevant verifier |
| Client pilot flag, client-supplied issuer/JWKS, or unverified email alone | No authorization, session, route, or access |
| Legacy identity write or reset-token write for `C` | Reject; MatPort remains the sole identity writer |
| Wrong user or any Keiko scope other than `sessions:read` | Reject before token issuance or session read |
| Recovery replay or stale pre-recovery session | Reject; successful recovery revokes the prior session |
| Browser receives a Keiko service token | Fail the rehearsal |
| Route-only rollback | Same `C`, changed profile, preferences, and Keiko session remain reachable; MatPort stays writer |
| Nonpilot legacy user/session | Existing issuer, cookie, sign-in, and session behavior remain unchanged |

## Exact local implementation and test refs

| Repository | Local implementation ref | Reviewed main ref |
| --- | --- | --- |
| MatPort | `ba2aa62e0ed18ca305dcd8890356d9e2a1d39863` | `3a36d1debaacf171bff14ebb45013f259f9d8bf7` (#26 merged) |
| MatMetrics | `56710506e643c295f0d67c1485b18b81e8808295` | `da5df3f9caabbdf4b9915ad0d4fb810971dfc98d` (#1033 merged) |
| Keiko Dojo | `ec490edd0aaf90753edb15e505e0576e374786ad` | `280698f08e46f7b5669cd17512fa4240a513c335` (#93 merged) |

The pinned local cross-repository browser route rehearsal passed 1/1. It
covered ordinary same-origin passkey sign-in, canonical ID continuity, the
MatPort-only identity write, recovery replay rejection and prior-session
revocation, preferences, the existing Keiko session, no browser token, failed
missing/conflicting mappings, profile change, and route-only rollback. Keiko
#93's alternate-issuer rejection remains in the exact tested Keiko ref. These
refs identify the implementation code exercised by the local route rehearsal.
MatPort #28 also contains follow-up passkey fixture and documentation changes;
MatMetrics #1034 and Keiko #95 are pinned to the refs above. The PRs are open
for review. The hosted package is not provisioned and the production pilot
remains default-off and NO-GO.

Fallow ran with each repository's unchanged `new-only` gate against
the fetched `main` base. Keiko was clean. MatPort remains `warn` with one
introduced and two worsened complexity findings in route rehearsal test code;
dead code and duplication were zero. MatMetrics now passes with zero
introduced or worsened complexity findings after refactoring the validators,
cookie checks, and shared route dispatcher; ten inherited complexity findings
remain, with dead code and duplication at zero. No threshold, exclusion, or
suppression changed.

The locked local check results were: MatMetrics `npm run verify` passed with
1,255 app tests, 38 Auth Worker tests, typechecks, production build, and Go
tests before the Fallow-only refactor; the final MatMetrics handoff, verifier,
gateway, and route tests passed 14/14 and typecheck passed. MatPort passed 42
package tests, 2 identity-split tests, dry-run build, typecheck, and local
migration check; Keiko passed 138 tests, typecheck, contract check, and
dependency audit with zero vulnerabilities. The exact final cross-repository
browser route rehearsal passed 1/1 above.

## Review boundary

This contract was approved before adding the MatPort issuer to local MatMetrics
or Keiko verifier tests, changing local auth route selection, or assigning a
distinct MatPort session cookie prefix. Local implementation and test approval
does not authorize a hosted rehearsal or deployment, creating hosted resources,
migrating data, switching a route or alias, using real mail,
or test a physical passkey. Production remains NO-GO until exact-ref local
checks and a separately authorized isolated hosted rehearsal pass.

## Read-only Vercel observation

The MatMetrics production deployment `dpl_A7A6Zah2sa6CSHPi8nuSR8ee43js` is
`READY` at commit `da5df3f9caabbdf4b9915ad0d4fb810971dfc98d`. The intended alias
`matmetrics-teal.vercel.app` still points to READY deployment
`dpl_7bzUCsNY1bapNqyw3nyUMXrxp5XZ` at commit
`6d09783a943bcbafb522953c670f3610c2313bdc` (#1003). The alias was inspected
read-only and was not changed.
