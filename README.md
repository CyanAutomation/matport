# MatPort

MatPort is the planned shared identity service for [MatMetrics](https://github.com/CyanAutomation/matmetrics) and [MatTrakker](https://github.com/CyanAutomation/mattrakker). The aim is one account across independently deployed applications, with [Keiko Dojo](https://github.com/CyanAutomation/keiko-dojo) continuing to enforce access to judo sessions.

**Status: design only.** This repository contains documentation, not a Worker, database schema, CI pipeline, or deployed service. The [MatMetrics Auth Worker](https://github.com/CyanAutomation/matmetrics/tree/main/workers/matmetrics-auth) remains the current implementation.

## Service boundaries

| Component | Role |
| --- | --- |
| MatPort | Proposed authority for user identity, sign-in, passkeys, account recovery, sessions and token issuance. The starting stack is TypeScript, Better Auth, Cloudflare Workers and D1, with mocked email delivery in tests. |
| MatMetrics | Owns its application API, preferences and analytics. Retains a server-side boundary for downstream service tokens. |
| MatTrakker | Owns offline session capture and local data. Sign-in and any future sync must not require the MatMetrics app. |
| Keiko Dojo | Owns session data and authorisation. Verifies short-lived, scoped service tokens; it does not own sign-in or credential storage. |

MatPort does not own training records, analytics, preferences, or GitHub backups.

## Phase 1: prove compatibility before cutover

Extract the smallest compatibility slice of the current Auth Worker into a separately buildable Worker. Use local D1 and synthetic accounts only. Add GitHub Actions checks for build, lint/typecheck, migrations and contract tests. Do not deploy, route production traffic, move production data, or change the public sign-in origin, relying-party ID, issuer or consumer trust.

The milestone is a repeatable fixture test: an existing account can sign in and recover without changing its user ID; a newly registered account has the expected identity mapping; and both application-facing and backend tokens preserve the current contract. Cover rejection of invalid signature, issuer, audience, scope, expired tokens and mismatched identities. Mock email and prove the unauthorised exchange is rejected. Never put the backend token in browser storage.

## Migration decisions before production

- **Identity and data ownership:** MatMetrics' D1 migrations currently create an app identity mapping in the same transaction as the Better Auth user. Preserve stable IDs and test existing and new accounts before relocating this logic. Define one writer per record type, test reconciliation and explicitly plan recovery for writes made after cutover.
- **Passkeys and recovery:** Keep the current browser origin and WebAuthn relying-party ID during extraction. A credential remains bound to its original relying-party ID; copying rows does not make it valid for a different one. Rehearse verified-email recovery and, if needed, re-enrolment against the same account before changing the public sign-in flow.
- **Tokens and sessions:** Preserve issuer, audiences, subject semantics, signing trust and session behaviour during the compatibility phase. Plan JWKS rotation and validator overlap separately. Evaluate a standard redirect-based sign-in flow for separately hosted apps without sharing session cookies across domains.

Treat **isolated code extraction**, **identity database cutover**, and **public sign-in domain migration** as separate milestones. Retire the old Auth Worker only after both clients are proven and rollback is rehearsed.

## References

- [Current MatMetrics Auth Worker](https://github.com/CyanAutomation/matmetrics/tree/main/workers/matmetrics-auth)
- [D1 identity-mapping migration](https://github.com/CyanAutomation/matmetrics/blob/main/workers/matmetrics-data/migrations/0005_better_auth_identity_trigger.sql)
- [MatMetrics passkey migration plan](https://github.com/CyanAutomation/matmetrics/blob/main/docs/architecture/passkey-domain-migration.md)
- [Keiko Dojo identity and revocation contract](https://github.com/CyanAutomation/keiko-dojo/blob/main/docs/decisions/0002-identity-and-revocation.md)
