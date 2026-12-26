# Isolated identity ingress checklist

This is a preparation checklist. Creating resources or transferring credentials
requires a fresh, explicit hosted-window approval. Production stays default-off.

## Before approval

- Recheck the three main SHAs, their CI results, the complete Cloudflare
  inventory and the exact Vercel project search. Verify the live alias read-only.
- Confirm the planned identity hostname is
  `matport-gate-identity-20261224.scheimann.workers.dev`. The Access
  self-hosted application must cover that exact hostname.
- Review the proposed Service Auth policy with decision `non_identity` and an
  include rule `service_token: { token_id: <operator token ID> }`. Use a fresh,
  expiring operator token. Do not use an any-token rule or a bypass policy.
- Prepare `rehearsal/identity-ingress-probe.ts` as the isolated Worker entry
  point with `IDENTITY_PROBE_ONLY=true`, no D1 binding, and live log tailing
  enabled without persistence. Supply the synthetic pilot configuration and
  fresh secrets privately. The probe entry point calls the actual pilot
  handler for the allowed health request.

## Inside the approved window

1. Create only the identity Worker, its exact Access application and the
   expiring operator token and policy. Verify the deployed settings and policy
   by exact ID. Leave the Worker in probe-only mode.
2. Start the Worker tail, then run `node scripts/identity-access-probe.mjs
   <private-operator-token-file>` from the Mac mini. The file must contain
   `client_id` and `client_secret` and be readable only by the operator.
   The script sends credentials on curl's stdin, disables redirects and emits
   only status, response kind, probe ID and Ray ID. Do not print the file.
3. Require anonymous 403 with no Worker entry, then authenticated 200 JSON
   with the expected probe ID, matching Worker entry and completion, and
   an Access allow event for the exact application and Ray ID. Check the
   assertion-presence marker. A 200 alone is insufficient. If a log is absent,
   ambiguous or delayed beyond the window, stop and clean up.
4. Only after all three observations agree, retain the same Worker and Access
   application. Create the three named D1s and remaining isolated services
   within the approved scope. Attach the identity D1 in a new Worker version,
   set `IDENTITY_PROBE_ONLY=false`, and recheck ingress and exact bindings
   before migrations. Continue with the package's full gate sequence.
5. On any failure, stop activation, close the route, delete the resources
   created in this window and verify exact reads and complete inventories.
   Allow time for manual Vercel deletion if that project was created.

The previous 403 has no proven cause. The curl transport and log markers
improve the next observation; offline tests do not establish hosted ingress.
