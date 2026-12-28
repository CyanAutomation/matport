# MatPort API contract

**Status:** current-source reference for the auth Worker and the isolated
one-account pilot entry point. This records the contract implemented and
covered by local tests; it does not enable the hosted pilot or production
traffic.

The Worker uses Better Auth `1.7.30` for `/api/auth/*`. This document records
the paths exercised by this repository's integration and handoff tests, plus
the custom routes and policy checks implemented in MatPort. There is no
checked-in OpenAPI document or generated client schema. Better Auth owns the
request/response schemas for its native endpoints; do not infer a custom
response envelope or stable error code for those routes from this summary.

## Issuer, JWKS, and first-party sign-in

The authentication base URL is `AUTH_PUBLIC_URL`. JWTs carry the configured
`AUTH_ISSUER` and `AUTH_AUDIENCE`. MatPort's current application-token contract
uses audience `matmetrics-api`, EdDSA signatures, `sub == appUserId`, and a
15-minute lifetime. The configured issuer's public signing keys are served by
`GET /api/auth/jwks`. A verifier must pin the issuer and JWKS URL in its own
server configuration; a token must never choose a JWKS URL or expand the
verifier's issuer list. The pilot gate additionally requires the issuer and
public URL to be the same exact HTTPS Workers.dev origin.

The normal sign-in handoff stays on the existing first-party application
origin. A sign-in identifier may select the enrolled account's fixed auth
route, but is only a lookup hint: MatPort must validate the password or other
supported credential and establish the session before the ID is trusted. The
MatPort session and JWT bind to the canonical user ID. The app's route
selection and application-data mapping live in MatMetrics, outside this
repository; its local cross-repository route rehearsal checks that mapping
before routing. Browser presentation state, redirects, and route-selection
state are not separate MatPort domain APIs.

Configured auth and frontend URLs are exact origins: HTTPS outside local
development, with localhost HTTP allowed only in development. Mutating
`/api/auth/*` requests require the exact trusted `Origin` and
`Sec-Fetch-Site: same-origin`. These are browser-origin/CSRF checks; they do
not replace the session or JWT identity checks below. The passkey-list GET has
the same fetch-origin check.

## Callable routes

Unless stated otherwise, native auth errors and response bodies follow the
installed Better Auth route schema. The sample shapes below describe only
fields asserted by this repository's tests.

| Method and path | Purpose and input | Authentication and result | Effects and retry behavior |
| --- | --- | --- | --- |
| `POST /api/auth/sign-in/email` | JSON `{ "email": "<account email>", "password": "<password>" }` | Credential validation. On success: HTTP 200 and a `Set-Cookie` session cookie; the cookie is host-only (no `Domain`). The session can be read with `GET /api/auth/get-session`. | Creates a session. A repeated successful sign-in can create another session; there is no idempotency key. |
| `POST /api/auth/sign-out` | No body. Browser sends its session cookie. | Revokes the current session and clears the cookie; tested response is HTTP 200. | Session mutation. Repeating after sign-out leaves the session invalid. |
| `GET /api/auth/get-session` | No body. Browser sends its session cookie. | Returns `null` when no valid session is present; an authenticated result includes `session` and `user`. | Read only. No pagination. |
| `POST /api/auth/update-user` | JSON `{ "name": "<new profile name>" }`. | Requires the current session; updates that account's profile using Better Auth's native response. | Profile mutation for the session owner. It does not change the canonical user ID or application mapping. |
| `GET /api/auth/token` | No body. Browser sends its session cookie. | Requires an authenticated session. Success JSON includes `{ "token": "<MatPort application JWT>" }`. | Issues a 15-minute application JWT. No pagination. |
| `GET /api/auth/jwks` | No body. | Public key set JSON shaped as `{ "keys": [...] }`. | Read only. No pagination. |
| `GET /api/auth/passkey/generate-authenticate-options` then `POST /api/auth/passkey/verify-authentication` | No body for options; verification JSON `{ "response": <PublicKeyCredential JSON> }`. | Generates a short-lived WebAuthn challenge; successful assertion verification creates a session and returns Better Auth's `session`/`user` response plus `Set-Cookie`. | Challenge state is short-lived and single-use. This is the passkey sign-in flow; pilot entry point disables all passkey routes. |
| `GET /api/auth/passkey/list-user-passkeys` | No body. | Requires a session; returns an array containing only that account's passkeys. | Read only, no pagination. |
| `GET /api/auth/passkey/generate-register-options` then `POST /api/auth/passkey/verify-registration` | No body for options; verification JSON `{ "response": <PublicKeyCredential JSON>, "name": "<optional label>", "createSession": false }`. | Requires a fresh authenticated session and `AUTH_PASSKEY_ENROLMENT_ENABLED=true`. Returns registration options, then the created passkey object (and session/user only if `createSession` is requested). | Challenge state is short-lived and single-use; registration is disabled by default. |
| `POST /api/auth/passkey/update-passkey` | JSON `{ "id": "<owned passkey ID>", "name": "<new label>" }`. | Requires a session and ownership of the passkey; success JSON includes `{ "passkey": ... }`. | Updates only the current account's passkey label. |
| `POST /api/auth/passkey/delete-passkey` | JSON `{ "id": "<owned passkey ID>" }`. | Requires a session and ownership. Success JSON is `{ "status": true }`; the final passkey is protected by a 409 exception below. | Deletes one passkey while preserving at least one credential on the account. |
| `POST /api/auth/request-password-reset` | JSON `{ "email": "<verified account email>", "redirectTo": "<trusted first-party reset page>" }` | Better Auth checks the verified account and sends a recovery message through the configured email adapter. | Sends a recovery message. Retrying can send another message; there is no idempotency key. |
| `POST /api/auth/reset-password` | JSON `{ "token": "<single-use recovery token>", "newPassword": "<new password>" }` | The token from the recovery link is required. Successful reset returns HTTP 200 using Better Auth's native response. Reuse of a consumed token is rejected (4xx). | Changes the password, consumes the recovery token, and revokes existing sessions. Do not retry with a consumed token. |
| `POST /__internal/keiko-token` | JSON `{ "expectedUserId": "<canonical user ID>", "scopes": ["sessions:read"] }`; maximum body size 4 KiB. | Requires exact trusted `Origin`, `Sec-Fetch-Site: same-origin`, `Content-Type: application/json`, a valid MatPort application bearer token, and the corresponding valid MatPort session cookie. Both identities must equal `expectedUserId`. | Issues a five-minute Keiko service JWT. There is no idempotency key or replay store; do not automatically retry an uncertain success. Response is `Cache-Control: no-store`. |

The exchange body rejects missing or extra fields, an empty/overlong ID, or any
scope list other than exactly `sessions:read`. The bearer JWT must verify under
the configured issuer/audience and carry matching `sub` and `appUserId`; the
session cookie is independently resolved and must identify the same user. In
pilot mode, that user must also equal the server-configured enrolled canonical
ID. The exchange response is:

```json
{
  "token": "<short-lived service JWT>",
  "expiresAt": 2000000300,
  "scopes": ["sessions:read"]
}
```

`expiresAt` is a Unix timestamp in seconds and equals the JWT `exp`. The
service JWT uses audience `keiko-dojo-api`, `scope: "sessions:read"`,
`sub == appUserId == expectedUserId`, and `exp - iat = 300` seconds. It is for
the existing server-side Keiko gateway. The gateway should keep it server-side
and forward it only to the fixed Keiko API.

### Exchange error responses

These are the exact JSON `{ "code", "message" }` failures emitted by
`src/keiko-token-exchange.ts`. They all include `Cache-Control: no-store`.

| Status | Code | Error body message |
| --- | --- | --- |
| 404 | `NOT_FOUND` | Not found |
| 405 | `METHOD_NOT_ALLOWED` | Method not allowed |
| 403 | `CSRF_REJECTED` | Request origin is not allowed |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Expected JSON |
| 400 | `BAD_REQUEST` | Invalid request |
| 413 | `PAYLOAD_TOO_LARGE` | Request body exceeds the 4 KiB limit |
| 401 | `AUTHENTICATION_REQUIRED` | A valid MatPort bearer token is required |
| 401 | `AUTHENTICATION_REQUIRED` | A valid session is required |
| 403 | `USER_MISMATCH` | Bearer user does not match the requested user |
| 503 | `SESSION_UNAVAILABLE` | Session validation is unavailable |
| 403 | `USER_MISMATCH` | Authenticated user does not match the session |
| 403 | `PILOT_ACCOUNT_REQUIRED` | Exchange is limited to the enrolled pilot account |
| 503 | `TOKEN_ISSUANCE_UNAVAILABLE` | Token issuance is unavailable |

The 405 response includes `Allow: POST`. A disabled, expired, or invalidly
configured route returns the 404 `NOT_FOUND` body before credential checks.
Other `/api/auth/*` errors remain Better Auth native responses and are not
covered by this exchange table.

## Auth policy exceptions

These are the custom route gates in `src/index.ts` and the separate pilot
entry point. The underlying passkey and email-auth payload schemas are still
Better Auth native.

| Method and path | Condition | Result |
| --- | --- | --- |
| `POST /api/auth/sign-up/email` | `AUTH_SIGNUP_ENABLED` is not `true` | 403 `{ "code": "EMAIL_PASSWORD_SIGN_UP_DISABLED", "message": "Email account creation is currently disabled" }` |
| `GET /api/auth/passkey/generate-register-options` or `POST /api/auth/passkey/verify-registration` | `AUTH_PASSKEY_ENROLMENT_ENABLED` is not `true` | 503 `{ "code": "PASSKEY_REGISTRATION_DISABLED", "message": "Passkey registration is disabled" }` |
| `POST /api/auth/passkey/delete-passkey` | Deletion would remove the account's final passkey | 409 `{ "code": "LAST_PASSKEY_REQUIRED", "message": "Keep at least one passkey on your account." }` |
| Any `/api/auth/passkey/*` path on the pilot entry point | The one-account pilot does not expose passkey flows | 403 `{ "code": "PILOT_PASSKEY_DISABLED", "message": "Passkey flows are disabled in the account pilot" }` |
| Unknown `/api/auth/passkey/*` route on the default Worker | Route is not in the allowlist | 403 `{ "code": "PASSKEY_MANAGEMENT_DISABLED", "message": "Passkey management is not available" }` |

The last-passkey rule is enforced by a conditional D1 delete, so concurrent
deletions cannot both remove credentials after separately observing a count of
two. It is an ownership-preserving mutation, not a general passkey CRUD API.

## Account scope, mapping, and recovery

MatPort is the identity writer. Its Better Auth user ID is the canonical ID
used in the session and JWT. The MatMetrics application mapping is external to
MatPort: the isolated route rehearsal verifies one row for the Better Auth
subject, one row for the canonical app ID, one exact provider-subject mapping,
and one app user before selecting the pilot route. Missing, ambiguous, or
conflicting mappings fail closed; the request path does not repair or infer a
mapping from an email address. MatPort exposes no account-mapping CRUD or
cross-database migration endpoint.

The password recovery configuration requires email verification, gives a
recovery token a one-hour lifetime, and revokes existing sessions on reset.
The local integration tests verify that reset preserves the canonical ID,
invalidates the prior session, and rejects token replay. The pilot entry point
restricts sign-up and recovery email actions to its single configured
synthetic `.example.test` account. Passkey routes are disabled in that pilot
entry point. Pilot sign-in, sign-up, and recovery requests are all restricted
to that configured address; the address does not establish identity without
successful credential or recovery-token validation.

The local identity-split rehearsal's rollback is an application-route rollback
only: it preserves the canonical ID and MatPort as identity writer. It is not
an API operation and does not move identity ownership or migrate production
data. The MatPort package tests verify the auth and exchange routes locally;
the cross-repository rehearsal exercises the application handoff with
synthetic accounts and local services.

## Local, pilot, and production boundaries

| Mode | Exchange availability | Additional boundary |
| --- | --- | --- |
| Default MatPort Worker | Off. The default entry is restricted to local development with the fake email adapter. | Explicitly enabling the exchange works only with `ENVIRONMENT=development` and exact loopback HTTP origins for both public URL and issuer. |
| Separate pilot entry point | Only with `ENVIRONMENT=pilot`, the explicit exchange flag, exact HTTPS `*.workers.dev` public and issuer origin, and a configured expiry greater than now and no more than 24 hours away. | Requires the configured synthetic pilot email and canonical ID, `AUTH_SIGNUP_ENABLED=true` for that fixture, `AUTH_PASSKEY_ENROLMENT_ENABLED=false`, and an operator mailbox credential with at most ten minutes remaining. This is isolated rehearsal code, not general account enrollment. |
| Production | Off in the default entry point; the exchange handler returns 404 outside its development-only gate. | No production issuer, D1, route, secret, or rollout is activated by this contract or its tests. |

`GET /__pilot/mailbox` exists only on the separate pilot entry point. It
requires `Authorization: Bearer <operator mailbox credential>`, returns at most
the ten newest unexpired synthetic messages as a JSON array, and has no
cursor-based pagination. A successful body contains reset/verification URLs;
keep it private and out of logs. Missing, invalid, or expired credentials
return 401 with an empty body; a non-GET method returns 405 with an empty body
and `Allow: GET`. The mailbox credential itself must expire within ten minutes.

The application code does not perform a Cloudflare Access or workload
service-token check for the Keiko exchange. The exchange's `Origin`, Fetch
Metadata, bearer token, session, and pilot account checks are the controls
visible in this repository. The mailbox has its separate operator bearer
check. External Access policy and hosted ingress are deployment concerns and
were not verified by these local tests. A health response or an HTTP 404/403
alone does not establish that an external Access policy or Worker entry was
used.

## Deliberately outside this API

- Email text, browser redirects, navigation state, and other presentation-only
  state do not authorize a user or define domain resources.
- Sign-in route selection, MatMetrics account mapping checks, and application
  route rollback belong to the existing MatMetrics gateway/rehearsal, not to a
  MatPort endpoint.
- There is no pagination on the documented routes. The pilot mailbox has a
  fixed ten-message result limit and no continuation token.
- There is no public API for enrolling additional pilot accounts, repairing
  mappings, changing issuer/JWKS trust, or activating production exchange.

## Confirmed follow-up proposal

The pilot Keiko exchange returns its service JWT in its own successful JSON
response and has no workload-only credential check; it relies on request
origin/fetch metadata plus the same user's application JWT and session. The
current local end-to-end test observes that response in the MatMetrics
server-side gateway harness, but that does not prove every possible caller is
server-side. If the pilot requires a hard server-only token boundary, define a
separate gateway-to-Worker authentication and response-boundary change, then
test it in an isolated hosted rehearsal. This documentation task leaves route
behavior unchanged.
