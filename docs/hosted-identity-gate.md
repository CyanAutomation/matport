# Isolated hosted identity gate

The manually dispatched gate uses the existing protected
`matport-vercel-preview-rehearsal` environment and the workflow on `main`.
Pull requests run offline tests only. The gate does not provision resources.
Obtain separate approval for the isolated resource inventory, activation
window, credential scope and cleanup before dispatch. Keep production NO-GO
until the full hosted gate and its evidence have been reviewed.

## Preconditions

- Use an isolated `matport-gate-YYYYMMDD-HHMM` project with the verified
  inert bootstrap, protected marker Preview and distinct immutable app
  Preview. Supply exact IDs, team and URLs. The existing readback checks
  reject other projects, aliases and Production-target app deployments.
- Use exact-host Access applications and separately scoped, short-lived
  service credentials. Use `ENVIRONMENT=pilot`, fake mail and synthetic
  accounts only. Keep OIDC confined to the protected Preview workflow.
- Set only the required environment secrets. The Vercel credential is
  `VERCEL_REHEARSAL_PROJECT_TOKEN`, scoped to the isolated project. The
  workflow maps it to the process variable `VERCEL_PROJECT_TOKEN`. The
  legacy operator, synthetic password and canonical ID, canary password,
  inbox token and Access client ID/secret are separate credentials.
  Never put their values in inputs, logs or the project Page.
- Set `gate_expires_at` to an ISO UTC timestamp. The window begins at the
  project name's UTC minute, lasts at most 30 minutes, and must have at least
  12 minutes remaining when the gate starts. The Actions job has a 12-minute
  timeout. Stop if the window or resource scope no longer matches.

### Legacy Worker rate limits

The legacy sign-in handler requires `AUTH_SIGNIN_LIMITER` and
`AUTH_REGISTRATION_LIMITER`. The isolated Worker configuration must include
both bindings. A missing binding returns HTTP 503 with
`AUTH_RATE_LIMIT_UNAVAILABLE` before authentication runs.

After checking the account inventory, choose two distinct namespace IDs
unused by other Workers. Generate the isolated configuration from the
nonsecret legacy configuration with the following command. Keep secrets in
the separate private secrets file used for deployment.

```sh
node scripts/legacy-worker-rate-limits.mjs configure legacy-base.json legacy-config.json "$SIGNIN_NAMESPACE_ID" "$REGISTRATION_NAMESPACE_ID"
```

Deploy only the approved exact legacy Worker. Read back its settings from
`/accounts/{account_id}/workers/scripts/{script_name}/settings` and retain
only the two bindings' `name`, `type`, `namespace_id` and `simple` fields in
`legacy-limits.json`. Verify them against the generated configuration before
dispatching any hosted gate.

```sh
node scripts/legacy-worker-rate-limits.mjs verify legacy-config.json legacy-limits.json
```

The verifier rejects missing, duplicate, mismatched or incorrectly typed
bindings. The namespace inventory check remains an operator step because
the local generator cannot inspect the Cloudflare account.

## Sequence

1. Verify the protected marker and exact-host ingress separately. Confirm
   anonymous denial, two correlated authenticated 200s, and the protected
   marker. Verify Access and Worker evidence before any history attempt.
2. Dispatch `gate-pilot` only after approval. It checks synthetic legacy
   history, pilot continuity, profile and preference updates, single-use
   recovery, prior-session revocation and fresh-session continuity.
3. Dispatch `gate-rollback` and `gate-legacy-write` separately when approved.
   The former checks continuity through the legacy route. The latter checks
   that the synthetic legacy writer is denied.
4. On any mismatch stop. Record only the fixed reason, allowlisted route,
   HTTP status, validated provider correlation IDs and cleanup result.
   Sign out synthetic sessions and delete the exact temporary resources,
   environment secrets and temporary branch rules. Verify production
   configuration and alias remain unchanged. Revoke the scoped credentials.

The browser permits only the listed same-origin routes and blocks service
workers. The gate never prints response bodies, cookie values, recovery links,
OIDC tokens or provider errors. Mailbox polling is bounded to eight attempts.
A failed sign-out does not replace the primary failure.

## Ingress-only evidence

On 2026-12-31 UTC, the separately approved `20261230-2350` window used one
exact-host Worker, one Access application with a single service-token policy,
and one 20-minute scoped token. The Worker had no database binding and only
served the synthetic readiness route.

| Probe | HTTP | Ray | Worker evidence |
| --- | --- | --- | --- |
| Anonymous | 403 | `a724fe108df1a62a` | No matching entry observed |
| Authenticated | 200 | `a724fe4118e24e1a` | Entry and result, verified |
| Authenticated | 200 | `a724fe9ed8be540e` | Entry and result, verified |

Both authenticated responses matched the synthetic marker and their unique
probe IDs. The exact Access policy and Worker events were checked. A separate
Access audit allow event was not captured. The Worker, Access app and token
were deleted, the subsequent inventory showed all three absent, and the
local credential file was removed. No Keiko history request or full hosted
gate was run in this window. Earlier historical 404/500 responses and the
previous 503 remain unattributed.

For a separately approved isolated Worker, use
`scripts/identity-ingress-request.mjs` for one request at a time and
`scripts/identity-diagnostic-tail.mjs` to filter the tail. Verify the tail
connection before probing and correlate the probe and Ray IDs. The credential
file must be owned by the operator, private, regular and unlinked. The request
helper sends credentials to curl on stdin, disables redirects and retries, and
emits only bounded evidence. The Worker source is
`rehearsal/identity-ingress-only.mjs` and rejects other hosts, routes,
environments, database bindings and expired windows.

## Single pilot preparation

The proposed resource lifetime is exactly 60 minutes from the UTC minute in
the isolated project name. For `gate-pilot`, supply
`pilot_resource_expires_at` and the separate `gate_expires_at`. The existing
activation guard remains at most 30 minutes and requires 12 minutes remaining
at dispatch. The resource guard reserves at least 15 minutes after activation
for failure investigation and cleanup. Neither deadline deletes resources.
An operator must own teardown and verify it before the resource deadline.
The inbox credential remains limited to ten minutes from issue.

Use the exact reviewed MatMetrics revision containing the named Preview guard,
redacted readiness diagnostics and scoped legacy origin configuration.
The old CI pin `bbfb83c701f75b34a26352bb1145e8bb313a4b45` predates that
guard. A local CI pin does not select the deployed Preview source. Record the
actual deployment's Git SHA and verify it independently before dispatch.
Build the legacy shared-app bundle from the reviewed source with
`npm --prefix workers/matmetrics-auth run rehearsal:build -- --shared-app`.

Before dispatch, read back the exact immutable Preview deployment, project,
team, target and empty alias list. Verify exact-host Access policies for all
four Workers, anonymous denial and correlated authorized ingress. Use
separate scoped service credentials for the operator, app server and Keiko
JWKS reader. Keep all credential values private. Do not use production
origins or bindings.

For the four Worker settings readbacks, retain only names, types, D1 IDs and
limiter metadata. Supply the sanitized records to
`node scripts/isolated-worker-bindings.mjs <metadata.json>`. Its input has
`run`, `databases` (identity, app, keiko), `namespaces` (signIn, registration,
sessionRead, sessionWrite, backupWrite), and `workers` (identity, legacy, data,
keiko), each with its exact name and bindings. The app D1 is shared only by
legacy and data. The three D1 IDs and five limiter namespaces must be
distinct, and the namespaces must be unused by other Workers. Confirm that
separately against complete account inventory. The checker does not establish
resource ownership, secret equality or Access policy correctness.

Enable the existing redacted readiness diagnostics only in the isolated
Preview, with a separate expiry within 30 minutes. The operator token binding
and protected workflow secret must match privately. A 404 remains opaque.
Correlate the safe Vercel request ID with a fixed server category while the
diagnostic window is active. If there is no correlated log, the source of the
404 remains unknown. Never trust forwarded headers to relax the origin guard.

After separately approved setup, verify migrations once, two seed replays,
and exact 1/1/1/1 mappings. Run `gate-pilot` once only. Require readiness,
synthetic sign-in and legacy history, preferences and Keiko continuity,
single-use recovery and prior-session revocation, and browser token audit.
Stop on the first failure. Preserve only safe evidence, sign out synthetic
sessions, remove the exact isolated resources and temporary bindings, revoke
scoped credentials, and verify absence and unchanged production separately.
Rollback, legacy-write, physical iPhone and live-account pilots each require
separate approval.
