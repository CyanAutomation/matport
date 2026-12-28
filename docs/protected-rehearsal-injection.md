# Protected rehearsal injection

The 27 December rehearsal stopped when a Vercel bypass appeared as a key in a
tool result. The project and temporary credentials were removed. The history
diagnostic remains unrun and the historical 503 remains unattributed.

## Before a new window

Obtain fresh approval for the exact isolated project, team, runner, resources
and cleanup. Verify the Preview target, protection, absence of custom domains
and production alias separation. Never generate a bypass merely to inspect
the API response. Prefer an already authorized access path when it meets the
approved scope. The helper below is for a separately approved bypass.

Use a trusted local process with an approved Vercel API credential injected as
`VERCEL_TOKEN` by the secret provider. Disable shell tracing, HTTP debugging,
preload hooks and TLS key logging before launching Node. Never place credentials
in command arguments, shell history, tool results, Pages, screenshots or logs.
The helper rejects common debug settings in both exported operations. This check
cannot undo hooks that have already run, so launch only in a trusted, clean
process. Do not use the Vercel connector's bypass mutation
in this workflow. Its response may contain secret-valued object keys, so even
printing a list of keys or a generic object shape can disclose a credential.

## Generate and inject

The helper verifies the exact project and team, SSO protection, lack of a Git
link and all pages of project domains. It permits only the exact
`<project-name>.vercel.app` domain when verified and owned by that project.
Custom domains, redirects, branch or environment assignments, verification
challenges and duplicate domains are rejected. An empty domain list is also
accepted. The generated domain does not authorize a production request.
It generates a random secret locally and writes the scope, unique note and
secret to a new owner-only file before
calling Vercel. It checks the response inside the process and emits only a
fixed status. It requires an explicit `isEnvVar: false` for the new bypass.
A true flag or missing or invalid metadata triggers immediate revocation.
The fixed reasons `unsafe_configuration` and `bypass_metadata_unavailable`
distinguish these cases without printing response bodies or keys. The helper uses the
[Vercel protection bypass API](https://vercel.com/docs/rest-api/projects/update-protection-bypass-for-automation).

## Provider compatibility and access choice

Vercel documents that it automatically sets one bypass as a system deployment
environment variable. A newly created project's first bypass may therefore
fail this guard. The 28 December hosted run was revoked before data activation.
Its exact flag was not retained. Do not accept a true or absent flag, or
generate another bypass to probe the behavior.

The project protection check accepts the documented `all` deployment type
when `enabled` is absent or true. It rejects contradictory settings and still
checks the project, team, Git linkage and every domain. Standard protection
continues to require the existing explicit enabled flag.

For a future window, evaluate [Trusted Sources](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/trusted-sources)
with an approved OIDC issuer and narrowly matched caller claims and environment.
Confirm the Mac mini can obtain a short-lived token privately and that an
anonymous request is denied. No such runner identity has been verified.
Keep tokens in the operator process and validate the exact Preview host and
allowed routes before sending them.

An authorized browser session can check interactive SSO access. The Vercel CLI
curl command can automatically generate a bypass, so it does not resolve this
guard. The Vercel MCP fetch tool can create a 23-hour share link and return the
response, which does not meet the current bounded, sanitized operator workflow.
Do not use either as an unapproved fallback. No hosted access method has been
activated by these offline checks.

Use a private directory on the Mac mini. The example assumes the approved
nonsecret scope variables are already set and `VERCEL_TOKEN` has been injected
into the process environment by the approved secret provider.

```sh
set +x
umask 077
PRIVATE_DIR=$(mktemp -d /private/tmp/matport-rehearsal.XXXXXX)
node scripts/protected-rehearsal-bypass.mjs generate \
  --project-id "$PROJECT_ID" --project-name "$PROJECT_NAME" \
  --team-id "$TEAM_ID" --file "$PRIVATE_DIR/bypass.json" --confirm-isolated
```

The project name must match the approved `matmetrics-legacy-fixture-MMDD-HHMM`
pattern. The file contains a credential. Never read it with a shell command or
pass its contents to a tool. The protected operator process can call
`protectedPreviewRequest` from the helper with the file path, approved scope,
exact deployment ID and URL, and the injected API credential. It rechecks the
READY Preview, project ownership, generated hostname, lack of aliases and
allowed route and method before injecting the bypass header. Redirects are
rejected. Keep the returned response in process. Report only sanitized status
and approved correlation fields. Never log bodies, cookies or headers.

Cloudflare service-token responses require the same private handling. Inject
them directly into the approved destination or a protected local process.
Return only fixed status and nonsecret resource IDs. Never print a response,
exception body, object keys or a shape inferred from untrusted keys. Do not
include tokens in browser requests, URLs or Page content.

## Preview credential preflight

Before requesting a fresh hosted window, run the offline regression with
`npm run test:preview-credentials`. It uses synthetic values only.

For an approved protected operator process, inject the intended Preview
credentials into that process and run `npm run preflight:preview-credentials`.
The check requires the Access client ID and secret, Data Worker API secret,
auth handoff secret, and `MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN`. The
readiness token must be 43–128 URL-safe characters and the handoff secret
must contain at least 32 UTF-8 bytes. The command reports only fixed variable
names and status. It makes no network calls and does not verify deployed
values or authorize provisioning.

Verify the exact Preview target and variable names independently after
protected injection and before migrations. Keep all values server-only,
out of shell history and tool output. Stop if any required variable is absent
or invalid. A local pass does not establish that Vercel received the values.

## Revoke and reconcile

```sh
node scripts/protected-rehearsal-bypass.mjs revoke \
  --project-id "$PROJECT_ID" --project-name "$PROJECT_NAME" \
  --team-id "$TEAM_ID" --file "$PRIVATE_DIR/bypass.json" --confirm-isolated
```

The helper revokes only the recorded secret and removes the private file
after the response confirms it is absent. Remove the empty private directory
afterward. If generation or revocation is uncertain, stop. The private record
is retained for reconciliation. Do not generate again. Revoke the exact
recorded bypass or identify its unique note in the project dashboard without
copying the value. Verify absence before deleting the record. On exposure,
stop the rehearsal, revoke credentials and remove only the approved temporary
resources. Verify deletion and the unchanged production alias.

Run the offline tests with `npm run test:protected-rehearsal-bypass`. They
exercise secret-valued response keys, scope and origin checks, uncertain
responses, revocation and private file permissions. Hosted behavior still
requires a separately approved window.
