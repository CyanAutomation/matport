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
