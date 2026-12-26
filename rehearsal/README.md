# Hosted pilot rehearsal

This entry point is for a one-account, staging-only rehearsal. It uses its own
MatPort identity D1, separate from the MatMetrics app-data D1 and Keiko D1.
The default MatPort Worker and its local-only Keiko exchange guard are not
changed by this configuration.

## Guardrails

- `wrangler.pilot.jsonc` must point to a disposable identity D1 and the exact
  staging MatPort Worker origin. Its `.example` values are placeholders.
- Use a fresh Better Auth secret and issuer for this Worker. Set
  `AUTH_PILOT_EXPIRES_AT` to a time no more than 24 hours after deployment.
- Signup, sign-in and recovery accept only `synthetic-pilot@example.test`.
- Set `AUTH_PILOT_CANONICAL_ID` to the server-enrolled canonical ID. The
  exchange and existing sessions must match that ID; the email alone never
  authorizes the exchange. Seed and verify the canonical mapping before use.
- All passkey routes remain disabled. Passkey continuity at the intended live
  hostname is a separate test.
- The exchange returns only `sessions:read` with a five-minute lifetime. The
  MatMetrics server gateway consumes it and does not return it to browser code.
  Direct calls lack the host-only session cookie forwarded by the gateway and
  fail authentication.
- Verification and reset messages go only to `pilot_mailbox` in the identity
  D1. The authenticated `/__pilot/mailbox` endpoint requires the secret
  `PILOT_INBOX_TOKEN`; reads expose only unexpired messages. Messages expire
  after ten minutes. No email provider is configured and the Worker logs are
  disabled. Set `PILOT_INBOX_EXPIRES_AT` to less than ten minutes after
  credential issuance. Mailbox reads reject expired or overlong credentials.
  A missing or invalid timestamp rejects all Worker requests as misconfigured.
  Once a valid timestamp expires, only mailbox access is disabled.

## Capacity and cleanup

Cloudflare D1 Free supports ten databases per account. Before creating any
pilot databases, list the account's D1 databases and confirm three free slots.
This rehearsal needs exactly three: MatPort identity, MatMetrics app data and
Keiko. The mailbox table is part of the identity D1; it does not need a fourth
database. Stop if the count or ownership is unclear. Delete only resources
whose names and IDs match the pilot inventory, then list databases again and
confirm the free-slot count before provisioning.

After the run, delete the pilot MatPort, MatMetrics and Keiko Workers and their
three pilot D1 databases, plus the isolated Vercel project. Verify each delete
and confirm D1 count before provisioning another rehearsal. Do not delete any
unrelated database or change an existing hostname or route.
