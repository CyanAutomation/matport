# Isolated identity readiness diagnostics

## Historical comparison

The `20261230-1530` identity probe returned authenticated readiness and health 200. The `20261230-1540` probe returned authenticated readiness 500 without a stage marker. Both deployments and their Access applications were deleted after their respective windows. The failed tail captured no matching Worker entry or result. The earlier tail filter discarded exception details, so the 500 remains unattributed.

| Item | Successful 1530 | Failed 1540 |
| --- | --- | --- |
| Worker version | `8910ee51-74f2-4abf-89b4-31c495748f36` | `d2f44274-6fe4-40d6-9fb9-de8b46e9739e` |
| Entry source SHA-256 | `d1a13bb7a71bbaa1d8fdf634cda8a6956144047ddbbad7404eadff7161b4fce4` | Same |
| Reconstructed bundle SHA-256 | `a5e1805b7ff7ea996db205a96f77ff974ac0a0839db4af45d4782c510f9510c6` | Same |
| Bindings | Plain probe variables, no D1 or secret binding | Same names and binding types |
| Configuration differences | 1530 host, Access audience, frontend/RP and expiry | 1540 host, Access audience, frontend/RP and expiry |

The local dry runs used the same pinned source and Wrangler version. The original uploaded bytes were not retained, so the bundle hash describes the reconstruction. The changed variable names were `ACCESS_AUD`, `AUTH_FRONTEND_ORIGIN`, `AUTH_ISSUER`, `AUTH_PILOT_EXPIRES_AT`, `AUTH_PUBLIC_URL`, `AUTH_RP_ID` and `PILOT_INBOX_EXPIRES_AT`. Neither the configuration comparison nor the missing tail event establishes the cause of the 500.

## Diagnostic entry and capture

`rehearsal/identity-ingress-diagnostic.ts` retains the prior health-handler dependency for bundle comparison. Health is disabled by default. The hosted readiness diagnostic must set `IDENTITY_PROBE_ONLY=true`, leave health disabled, bind no D1 and set `ACCESS_AUD` to the exact Access application's audience. It accepts only the fixed readiness route with a 32-character probe ID and requires platform-verified Access context and assertion presence.

The handler logs allowlisted entry, result and exception events. Exception events contain only the probe, Ray, fixed stage and fixed error category. They omit messages, stacks, headers, URLs and environment values. A startup failure before the handler runs can only be observed through the tail invocation outcome. No matching event is inconclusive.

Use `wrangler tail <approved-worker> --format pretty` with stdout and stderr piped directly to `node scripts/identity-diagnostic-tail.mjs <approved-worker>`. Never retain raw tail output. Wait for `tail_connected`; stop on reconnect. Run `node scripts/identity-readiness-request.mjs <approved-worker> <private-operator-token-file>` once. It uses a 15-second timeout, no redirects or retries, and sends credentials on curl stdin. Correlate the returned probe and Ray with the sanitized tail. Check the independent Access log where available. Stop and clean up on any mismatch.

The private token file must be owned by the operator and mode 0600. Provisioning, Access policy changes and a hosted request require approval of the exact isolated scope. Revoke and delete only the resources created for that window and verify their absence. A single green readiness request does not explain the historical 500 or establish consistently green ingress. Migrations and sign-in remain gated.

Run `npm run test:identity-diagnostics`, `npm test` and `npm run typecheck` locally. Use Wrangler `deploy --dry-run` for bundle checks. These checks do not establish hosted behavior.

## Bounded hosted diagnostic · 30 December 2026

The approved `20261230-1554` window deployed Worker version `640658ab-7d2e-44e0-954a-b6bf30bb16b8` with no D1, health disabled and an exact-host Service Auth policy. The single authenticated readiness GET returned 200 with the expected marker, probe `ebe905f558bf14784c4b96314d8ce0f5` and Ray `a72243609f9cfa18`.

The tail reported connected but captured no matching entry, result or exception within the bounded wait. The independent Access query returned no matching event. The response proves this request returned the expected marker. It does not establish correlated logs, explain the previous 500 or establish consistently green ingress.

The token was disabled and deleted, and the exact Worker and Access application were deleted. Individual reads returned not found and inventories returned 15 Workers, one Access app, zero tokens and six D1s. Production remained READY #1003 at `6d09783a`. No migration or sign-in was attempted.
