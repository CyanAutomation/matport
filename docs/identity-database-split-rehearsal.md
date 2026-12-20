# Local identity database split rehearsal

This rehearsal exercises the ownership boundary with synthetic rows and three disposable local D1 databases. It does not change production configuration or copy real accounts.

## Ownership

| Data | Owner after the switch | Rehearsal behavior |
| --- | --- | --- |
| Better Auth `user` row and canonical ID | MatPort identity D1 | Backfilled from a synthetic MatMetrics source row; MatPort is the only writer after switch. |
| MatMetrics `app_users` row | MatMetrics app D1 | Keeps the original canonical ID. |
| MatMetrics `auth_identities` provider mapping | MatMetrics app D1 | Maps `provider_subject` to the same `app_user_id`; uniqueness and a conflict trigger prevent double links. |
| MatMetrics application data | MatMetrics app D1 | Preferences and plugin overrides remain keyed by the original `app_user_id`. |

The post-split MatMetrics D1 has no Better Auth `user` table and no cross-database foreign key. MatPort owns identity records; MatMetrics owns its app-user mapping and application data.

## Run locally

Use Node 24.22.3 and npm 11.19.1. The test reads the real MatMetrics migrations from a sibling checkout and invokes Wrangler with `--local` for every database operation.

```sh
git clone https://github.com/CyanAutomation/matport.git
git clone https://github.com/CyanAutomation/matmetrics.git
git -C matmetrics checkout a1b45cf5d46a28767d07ece53e6fb49e914d603e
cd matport
npm ci
MATMETRICS_CHECKOUT=../matmetrics npm run test:identity-split
```

The test creates uniquely named legacy MatMetrics, MatPort identity, and MatMetrics app D1s under a temporary directory. It deletes their state in a `finally` block. Do not remove `--local` or add `--remote` when changing this harness.

## Checks performed

1. Create a legacy MatMetrics D1 using its real `0001_initial.sql`, `0003_better_auth_identity.sql`, and `0005_better_auth_identity_trigger.sql` migrations. Seed three synthetic `example.test` users, preferences, and plugin settings.
2. Create MatPort identity D1 using its checked-in Better Auth and passkey schemas. Backfill the synthetic `user` profile fields, including the canonical `id`, and compare the complete rows.
3. Populate MatMetrics-owned app-user rows and application data. Simulate interruption after one provider mapping is written, replay the mapping manifest twice, and assert three app users and three mappings remain. Attempt a conflicting provider link and require `IDENTITY_MAPPING_CONFLICT`.
4. Change one account's name and email in MatPort after switch, freeze further identity writes, then replay mappings during an application-route rollback. Resolve the account through MatMetrics' mapping and confirm the updated profile still comes from MatPort under the original ID. Confirm application data remains attached to that ID.

## Rollback plan

The default is route-only rollback: briefly freeze MatPort identity writes, reconcile and verify MatMetrics' canonical app-user mappings, return the application route to MatMetrics, then resume MatPort writes. MatMetrics continues to resolve identity through MatPort. This gives the application a way back without switching database writers twice. The rehearsal verifies the changed profile through the original mapping and verifies that MatPort can write again after reconciliation.

Do not rehearse a writer handback as part of the default rollback. Rehearse that separate path only if MatMetrics must take over identity writes because MatPort is unavailable. The handback needs its own freeze, change reconciliation, mapping validation, and single-writer checks before MatMetrics is allowed to write. Until that contingency is designed and passes, an identity-store outage calls for recovery forward; it does not authorize concurrent writers.

## Limits

The rehearsal proves local D1 behavior for synthetic profile rows, mapping retries, conflict rejection, application-data links, and the rollback read path. It does not migrate production schemas or traffic, update live MatMetrics services, exercise a distributed transaction between D1s, or transfer passwords, sessions, or passkey credentials. A successful GitHub Actions run is separate evidence; the existing issuer-switch CI job remains non-blocking while it builds a stable history.
