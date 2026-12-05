# Matport

**Central identity and authentication for CyanAutomation applications.**

Matport is an independent identity service providing authentication, user identity, session management and secure token issuance for applications across the CyanAutomation ecosystem.

Built on Better Auth and Cloudflare, Matport allows applications such as **MatMetrics**, **MatTrakker** and **Keiko Dojo** to share a consistent user identity without depending on each other's authentication implementations.

**Status: Planning — extraction from MatMetrics pending.**

## Purpose

Authentication is currently implemented by a Cloudflare Better Auth Worker maintained inside the MatMetrics repository.

This creates unnecessary coupling as new applications are introduced.

Matport extracts authentication into an independently maintained, deployed and versioned service.

Its primary objectives are:

- Provide one authoritative identity for users across CyanAutomation applications.
- Support email/password authentication, passkeys and secure account recovery.
- Provide independently managed authentication sessions and signing keys.
- Issue short-lived, audience-scoped tokens for authorised backend services.
- Allow applications to authenticate users without communicating with MatMetrics.
- Preserve existing account identities, credentials and access during migration.
- Establish a reusable identity service for future applications.

## Architecture

Matport will be implemented as a standalone Cloudflare Worker using Better Auth.

It will own its authentication database, migrations, deployment configuration and operational lifecycle.

| Component | Responsibility |
|---|---|
| **Matport** | User identity, authentication, sessions, passkeys, account recovery and token issuance |
| **MatMetrics** | Training analytics and session management frontend |
| **MatTrakker** | Standalone, offline-first Judo session tracking application |
| **Keiko Dojo** | Authoritative Judo session API and storage |

MatMetrics and MatTrakker will each integrate directly with Matport for authentication.

Both applications will independently access Keiko Dojo through their own server-side API boundaries.

Neither application will depend on the other's authentication code or API.

## Core capabilities

### Authentication

- Verified email and password sign-in.
- WebAuthn passkeys.
- Password setup and reset.
- Email verification.
- Secure session creation, renewal and revocation.
- Account recovery.
- Controlled user registration.

### Identity management

- Stable, application-independent user identifiers.
- One identity shared across authorised applications.
- Identity continuity when new applications are introduced.
- No duplication of user accounts between MatMetrics and MatTrakker.

### Token services

- EdDSA-signed JSON Web Tokens.
- Public JWKS endpoint for independent verification.
- Audience-specific application tokens.
- Short-lived, user-scoped Keiko Dojo access tokens.
- Explicit permissions and scopes.
- Server-side token exchange, never exposing Keiko credentials to browsers.

### Security

- Secure, host-only session cookies.
- Exact trusted-origin validation.
- CSRF protection.
- Rate limiting.
- Controlled WebAuthn relying-party configuration.
- Server-side secrets and private signing keys.
- No wildcard credentialed CORS.
- No token or credential leakage in application logs.

## Technology

The proposed implementation uses:

- **Cloudflare Workers** for hosting and API execution.
- **Cloudflare D1** as the identity database.
- **Better Auth** for authentication and session management.
- **TypeScript** for the service implementation.
- **Resend** for verification and account-recovery emails.
- **GitHub Actions** for validation and controlled deployment.

Matport will own its database schema, migration history, CI/CD workflows and operational documentation.

## Migration from MatMetrics

The initial implementation will extract the existing Better Auth Worker from `CyanAutomation/matmetrics`.

The migration must preserve:

- Existing Better Auth user IDs.
- Password hashes and authentication accounts.
- Registered passkey credentials.
- Existing identity mappings.
- JWT signing trust and key material.
- Verified email addresses.
- Account recovery capabilities.
- Existing session and application data ownership.

The current identity database is part of MatMetrics' `matmetrics-data` D1 database, so the extraction requires a controlled database migration rather than simply moving source files.

Matport should ultimately own a dedicated identity database, while MatMetrics retains its application-specific data.

A staged migration must prevent conflicting identity writes and maintain a tested rollback or recovery route.

Existing passkeys are associated with the current MatMetrics WebAuthn relying-party ID. Moving authentication to a new domain requires a deliberate credential coexistence and re-enrolment strategy; existing passkeys cannot simply be reassigned to a new domain.

## Service boundaries

**Matport owns identity, not application data.**

It will not manage Judo sessions, analytics, training plans, GitHub Markdown backups or application-specific preferences.

Similarly, MatMetrics and MatTrakker will not manage authentication databases, signing keys or password credentials.

Keiko Dojo remains responsible for authorising session operations using trusted identity tokens.

## Initial delivery roadmap

1. **Foundation:** Establish the Matport repository, architecture, Cloudflare Worker, independent test suite and CI.
2. **Authentication extraction:** Move Better Auth functionality and tests out of the MatMetrics codebase, eliminating application-specific dependencies.
3. **Data ownership:** Introduce a dedicated identity D1 database and implement a verified migration preserving existing user accounts and credentials.
4. **Token contracts:** Establish stable JWT/JWKS and server-to-server token exchange interfaces for MatMetrics, MatTrakker and Keiko Dojo.
5. **Consumer integration:** Integrate both frontend applications independently, including authentication, session handling and account recovery.
6. **Production migration:** Perform a controlled cutover with verified account continuity, passkey compatibility, monitoring and rollback safeguards.
7. **Retirement:** Remove the obsolete authentication implementation and migration ownership from MatMetrics once Matport is proven operational.

## Long-term vision

Matport becomes the reusable identity foundation for CyanAutomation.

New applications can integrate with a stable authentication service without implementing their own credential storage or depending on another application's infrastructure.

**One identity service. Multiple independent applications.**
