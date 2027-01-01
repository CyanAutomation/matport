# Protected Vercel Preview rehearsal

**Production remains default-off and NO-GO.** This workflow is an isolated,
manual gate for a future approved Preview run. It does not create or change a
Vercel project, a Cloudflare resource, a deployment, an alias, or a production
setting. It does not run on pushes, schedules, `pull_request_target`, or other
events. Pull requests run only the offline contract test with `contents:read`
and no OIDC permission. The production MatMetrics alias, including deployment
#1003, is outside this workflow and must remain unchanged. A 503 from Keiko
history stays unattributed until independent request and Worker evidence
correlates it; do not infer a cause or patch runtime behavior from that status.

## Exact Vercel Trusted Source rule

Configure the rule on the **future isolated Vercel project only**, after a
separate approval. Do not add an account-wide rule or a rule to MatMetrics
production. Keep the project's other Deployment Protection settings enabled.
The client accepts Vercel Authentication protection only when
`ssoProtection.deploymentType` is `all` or `all_except_custom_domains`; in
both documented active shapes, `enabled` may be absent or `true`. It rejects
`null`, `false`, and every other protection value.

Use the GitHub Actions issuer and this one workload rule. Keep all listed
claims in the same rule so every value must match, and set its Vercel target
environment to Preview only:

| Claim | Exact accepted value |
| --- | --- |
| `aud` | `https://github.com/CyanAutomation` |
| `repository` | `CyanAutomation/matport` |
| `repository_id` | `1468708278` |
| `repository_owner` | `CyanAutomation` |
| `repository_owner_id` | `68898852` |
| `workflow` | `MatPort Vercel Preview rehearsal` |
| `workflow_ref` | `CyanAutomation/matport/.github/workflows/vercel-preview-rehearsal.yml@refs/heads/main` |
| `ref` | `refs/heads/main` |
| `event_name` | `workflow_dispatch` |
| `environment` | `matport-vercel-preview-rehearsal` |
| `sub` | `repo:CyanAutomation@68898852/matport@1468708278:environment:matport-vercel-preview-rehearsal` |

In Vercel **Settings → Deployment Protection → Trusted Sources → External
Services**, select GitHub Actions, the CyanAutomation account, repository
`matport`, workflow `MatPort Vercel Preview rehearsal`, branch `main`, and
Preview under **Applies to environments**. The guided form sets the audience
to `https://github.com/CyanAutomation`. Then use the project's
`PATCH /v1/projects/{idOrName}/trusted-sources` API to add the remaining claim
constraints to the same provider rule. This is the `oidcProviders` member to
merge into the full `trustedSources` payload:

```json
{
  "https://token.actions.githubusercontent.com": [
    {
      "claims": {
        "aud": ["https://github.com/CyanAutomation"],
        "repository": ["CyanAutomation/matport"],
        "repository_id": ["1468708278"],
        "repository_owner": ["CyanAutomation"],
        "repository_owner_id": ["68898852"],
        "workflow": ["MatPort Vercel Preview rehearsal"],
        "workflow_ref": ["CyanAutomation/matport/.github/workflows/vercel-preview-rehearsal.yml@refs/heads/main"],
        "ref": ["refs/heads/main"],
        "event_name": ["workflow_dispatch"],
        "environment": ["matport-vercel-preview-rehearsal"],
        "sub": ["repo:CyanAutomation@68898852/matport@1468708278:environment:matport-vercel-preview-rehearsal"]
      },
      "to": { "slugs": ["preview"] }
    }
  ]
}
```

Read the current project configuration first and preserve any existing Trusted
Sources entries that still apply: this update replaces the project's
`projects` and `oidcProviders` maps. Do not leave any claim unspecified if it
is part of this scope. Vercel's
[Trusted Sources API](https://vercel.com/docs/rest-api/projects/update-trusted-sources)
documents the update endpoint and rule shape.

GitHub OIDC tokens use the standard issuer
`https://token.actions.githubusercontent.com`. The repository's
[OIDC configuration](https://api.github.com/repos/CyanAutomation/matport/actions/oidc/customization/sub)
uses the immutable subject with owner and repository IDs. The client and the
future Preview rule require that exact subject. Do not accept the legacy
name-only subject. See GitHub's [immutable subject reference](https://docs.github.com/en/actions/reference/security/oidc#immutable-subject-claims).
The client asks the runner for
the exact audience above, locally rejects a missing, expired, wrong-repository,
wrong-workflow, wrong-ref, wrong-event, wrong-environment, or wrong-subject
token, then sends the token only in
`x-vercel-trusted-oidc-idp-token` to the exact verified immutable Preview
origin. Vercel independently verifies the issuer signature, every configured
claim and the Preview deployment environment. Redirects are rejected for
authenticated requests, so the token cannot be forwarded to another origin.
The protected job checks out the immutable `github.sha` from the dispatch
event and verifies the checkout matches that event commit before running the
client. The client also requires the runner token's documented `sha` and
`workflow_sha` claims to equal that same dispatch commit, so a later movement
of `main` cannot change the code under the approval or the workflow identity.
See GitHub's [OIDC claim reference](https://docs.github.com/en/actions/reference/security/oidc).
The `oidc-only` phase uses the runner-provided request URL and bearer capability
as documented by GitHub, adding the same audience. It accepts only HTTPS hosts
under `*.actions.githubusercontent.com`, which GitHub lists for
[OIDC retrieval](https://docs.github.com/en/actions/reference/runners/github-hosted-runners#communication-requirements-for-github-hosted-runners).
Redirects are rejected so the capability cannot be forwarded to another host.
It verifies the same claims
without contacting Vercel or using environment secrets. Its output contains only
`verified` or a fixed failure category. The local claim check does not verify
the JWT signature independently; Vercel verifies it during a hosted run.

## GitHub environment setup

Use GitHub Environment `matport-vercel-preview-rehearsal` with deployment
branches restricted to `main`. The owner has chosen no required reviewers for
this environment. Check the separately approved scope and resource inventory
before dispatching a hosted run. Store only
these environment-scoped values after a separate hosted-run approval:

- `VERCEL_REHEARSAL_PROJECT_TOKEN`: an expiring Vercel API token scoped to this exact
  isolated project. The client uses it only for `GET` project, domain and
  deployment metadata on `api.vercel.com`; it is separate from the OIDC
  Deployment Protection token and is never sent to the Preview origin. Create
  it only for a future approved window, with the shortest practical expiry. Keep
  any existing `VERCEL_PROJECT_TOKEN` binding untouched. The workflow maps the
  rehearsal secret to the client’s `VERCEL_PROJECT_TOKEN` input.
  Vercel documents project-scoped access tokens in its
  [Access tokens guide](https://vercel.com/docs/accounts/access-tokens).
- `MATPORT_REHEARSAL_EMAIL`, `MATPORT_REHEARSAL_PASSWORD`, and
  `MATPORT_REHEARSAL_CANONICAL_ID`: the synthetic pilot account values for a
  history run. Do not use a real account. The client never prints these
  values, session cookies, app JWTs, or response bodies.

The hosted job is guarded by both `workflow_dispatch` and `refs/heads/main`.
It alone has `id-token:write`; other jobs have only `contents:read`. The
environment gate must be configured before use. Do not put credentials in
dispatch inputs, command arguments, artifacts, workflow summaries, or logs.
No credential or OIDC token is minted by offline tests or by this change.

## Isolated project naming

Name the isolated project exactly `matport-gate-YYYYMMDD-HHMM`, using a unique
UTC window suffix. The runner accepts only that deterministic pattern. Keep the
project's exact verified default domain `${project-name}.vercel.app` in the
domain inventory; a truncated label, custom alias, or other domain is rejected.
Vercel truncates the project-name portion when a generated URL would exceed
the 63-character DNS label limit. With the `cyanautomations-projects` scope
slug and a nine-character deployment hash, this short project name keeps the
immutable URL label to 61 characters. See [Vercel generated URL truncation](https://vercel.com/docs/deployments/generated-urls#truncation).
The previous longer
`matport-gate-rehearsal-YYYYMMDD-HHMM` pattern is rejected because its generated
URL can be truncated and no longer proves the exact project name.

## Marker readback before more provisioning

The marker file at `rehearsal/vercel-preview-marker/matport-preview-marker.txt`
is a static inert response. For a separately approved isolated project only:

1. Read back the exact project ID, team, protection settings, and complete
   domain inventory. Do not link a repository or attach a custom domain.
2. Make the project's first deployment this inert marker and read back that
   its target is `production` **inside the isolated project**. This bootstrap
   marker is metadata only in this workflow: no OIDC token or HTTP request is
   sent to it. Its immutable deployment URL must match Vercel's generated
   `<project-name>-<unique-hash>-<scope-slug>.vercel.app` form. Its permitted
   deployment aliases must include `<project-name>.vercel.app` and may include,
   for verified team `team_iiAXOy3dlpmr9L51Ul3BumS9` only,
   `<project-name>-cyanautomations-projects.vercel.app`. Vercel generates
   the latter production URL from the project name and team slug. Reject every
   other alias. This exception applies only to the inert bootstrap deployment.
   The complete project domain inventory must contain exactly the verified default
   domain, with no other entries.
   It must not refer to MatMetrics or its production alias.
3. Deploy the same harmless marker as a second deployment. Read back its exact
   deployment ID, project ID, `READY` state, `target: null`, immutable generated
   Preview URL, and empty alias list. The project name must match
   `matport-gate-YYYYMMDD-HHMM`; the immutable URL follows Vercel's
   generated deployment form `<project-name>-<unique-hash>-<scope-slug>.vercel.app`.
   See [Vercel generated URLs](https://vercel.com/docs/deployments/generated-urls).
4. Dispatch **MatPort Vercel Preview rehearsal** from `main` with phase
   `marker` and the exact IDs, project/team values and Preview URL. Require
   anonymous marker access to be denied (302, 401 or 403), followed by OIDC
   authenticated access to return exactly `matport-preview-marker-v1`. Stop
   on any target, alias, host, identity, status or marker mismatch.
5. Before approving any remaining resources, separately correlate the
   narrow identity ingress probe across its exact Cloudflare Access application
   and Worker using `docs/hosted-identity-ingress-checklist.md` and
   `scripts/identity-access-probe.mjs`. Require anonymous denial with no
   Worker entry, then the authenticated probe marker, matching Ray ID, Worker
   completion and Access allow event. Keep the same isolated hostname and
   exact probe scope. This requires the separately approved initial identity
   Worker and Access application; the Vercel workflow does not create them.
   Missing or ambiguous evidence blocks all remaining provisioning.
6. After that correlation and a separate approval for the full synthetic
   rehearsal, deploy the approved pinned MatMetrics source
   `45f6df019b3441a4bfb0a237a0fe4e868ccca73d` (#1054) as a third deployment in the
   same isolated project. Read back its project ID, `READY` state,
   `target: null`, exact immutable generated Preview URL and empty alias list.
   This app Preview is a different deployment from the static marker Preview.
   The `history` phase requires both Preview deployment IDs and URLs and
   verifies each against the same project before sending OIDC to the app
   Preview.

The workflow reads Vercel metadata with GET requests before each request to
the exact Preview. It refuses a Production-target marker or app Preview, any
Preview alias, a different project/team/deployment, the production alias
`matmetrics-teal.vercel.app`, and all hosts outside the generated exact
Preview pattern. The client calls only Vercel GET endpoints and has no Vercel
mutation API path. The project-scoped token cannot access resources outside
that isolated project. The test suite stubs both the Vercel API and the GitHub OIDC supplier;
tests do not contact Vercel or mint a token.

## Full hosted rehearsal gate

The `history` phase is separately approval-gated and runs only after the exact
production marker, static marker Preview, pinned app Preview and initial
Access/Worker probe have passed. Immediately before dispatch, confirm quota
and the exact synthetic inventory. Do not create an extra D1 or Worker to
recover a failed gate.

| Resource | Exact inventory for the approved window | Required binding or purpose |
| --- | --- | --- |
| Vercel project | One `matport-gate-<window>` project in the approved team | SSO protected, no Git link or custom domain; one inert Production marker, one unaliased static marker Preview, and one unaliased pinned app Preview |
| Identity Worker | `matport-gate-identity-<window>` | Binds only `matport-gate-identity-db-<window>` |
| Legacy Auth Worker | `matport-gate-legacy-<window>` | Binds only `matport-gate-app-db-<window>` |
| Data Worker | `matport-gate-data-<window>` | Binds only `matport-gate-app-db-<window>` |
| Keiko Worker | `matport-gate-keiko-<window>` | Binds only `matport-gate-keiko-db-<window>` |
| Identity D1 | `matport-gate-identity-db-<window>` | Synthetic MatPort identity and private pilot inbox |
| App D1 | `matport-gate-app-db-<window>` | Synthetic app rows, exact identity mapping, preferences and isolated legacy auth rows |
| Keiko D1 | `matport-gate-keiko-db-<window>` | One synthetic pre-existing Keiko session |

At approval, replace `<window>` with one concrete, unique UTC `YYYYMMDD-HHMM`
suffix and record all exact names and IDs privately. These names keep the
topology in `docs/hosted-issuer-handoff-rehearsal-package.md` and replace its
stale `20261224` suffix. Re-enumerate all D1 pages first; preserve
the account's D1 quota and stop if the approved three databases do not fit.
Use only the bindings above. Keep exact-host Access applications and short-
lived tokens for only the named Workers. No real user data, mail delivery,
GitHub token, production DB, production Worker, production variable or
production credential is in scope.

After the exact inventory and bindings are read back:

1. Apply only the pinned rehearsal migrations to the three isolated D1s.
2. Run the synthetic seed twice. Both replays must be idempotent.
3. Require numeric mapping counts `1/1/1/1` for subject, canonical app mapping,
   exact provider mapping and app user. Do not repair a failed mapping during
   preflight.
4. Run phase `history` once. It uses the existing
   `POST /api/auth/__handoff` route to select the exact synthetic pilot, signs
   in through the existing server-side MatPort auth proxy, checks the app
   token's exact expected canonical identity, and performs exactly one
   `GET /api/sessions/list`. A 503 is returned as `unattributed` with only the
   sanitized Vercel request ID and Cloudflare Ray ID when valid. It is not
   retried. The synthetic session is signed out in `finally`; failure to sign
   out blocks completion. An uncertain sign-in response requires session
   reconciliation; do not retry sign-in automatically.
5. Retain only bounded status and correlation evidence. Do not upload an
   artifact, print a body, cookie, authorization header, app or Keiko token,
   email, password, canonical ID or database row. Poll only the bounded
   existing Access/Worker correlation window and stop if evidence is absent,
   delayed past the limit or ambiguous.
6. Continue the existing approved recovery, replay rejection, session
   revocation, writer and route-only rollback gates from
   `docs/hosted-issuer-handoff-rehearsal-package.md`. On any failed gate, stop
   activation and do not infer a repair. Keep MatPort as the sole identity
   writer during route rollback.
7. Close the rehearsal gate, revoke all exact temporary credentials, delete
   only resources created in this approval, re-enumerate D1s, Workers, Access
   apps/tokens and Vercel deployments, and independently confirm the live
   production alias is still READY at #1003. If cleanup cannot be verified,
   leave the record for reconciliation and do not rerun.

The workflow does not perform Cloudflare provisioning, migrations, seed
replays, log polling, rollback or infrastructure cleanup. Those remain
operator-controlled steps in the separately approved rehearsal. The workflow
does perform the synthetic email sign-in and signs out that exact synthetic
session during `history`.

## Local verification and dispatch

Run `node --test scripts/vercel-preview-rehearsal.test.mjs scripts/github-oidc-diagnostic.test.mjs` for offline
regression and workflow-contract checks. The existing repository commands
remain applicable: `npm run typecheck`, `npm test`, API contract checks,
existing rehearsal tests, and staged/full-branch Fallow audits.

When a future hosted window is independently approved and the exact GitHub
Environment and Vercel rule have been configured, select **Actions → MatPort
Vercel Preview rehearsal → Run workflow**, choose the `main` branch and the
`oidc-only` phase first. This phase requires no project, deployment, URL or
secret inputs. After it passes, separately approve the isolated hosted scope
before dispatching `marker` or `history` with the exact nonsecret deployment
readback identifiers and URL. Phase `marker` requires the bootstrap and static marker Preview
IDs/URL; phase `history` additionally requires the pinned app Preview ID/URL.
The workflow is never dispatched as part of PR validation.

The marker and history responses stay in process and are discarded. Successful
output is a short JSON status record. Failed output uses a fixed reason, a
validated HTTP status where available, and sanitized correlation values for a
single history 503. A cleanup failure is reported alongside the primary failure
when both occur. Neither mode
uploads artifacts. A successful offline run proves only the local guards and
stubbed call order; hosted Vercel OIDC, trusted-source configuration,
Cloudflare ingress correlation and Keiko history remain unverified until the
separately approved hosted workflow and operator gates pass.

For the hosted history phase, bind the expiring, isolated Preview readiness credential as the protected environment secret `MATMETRICS_LEGACY_HISTORY_OPERATOR_TOKEN`. The workflow checks the exact protected app readiness endpoint before sign-in and stops on any mismatch. Remove the binding at cleanup.

Readiness failures distinguish missing or invalid local credentials, transport
failure, HTTP failure, and an invalid or negative readiness response. HTTP
status alone does not identify which layer rejected the request. The workflow
never prints readiness response bodies, credentials, or request headers, and
never retries readiness or history. Sign-out sends an empty JSON object to the
same protected Preview with the synthetic session cookie and requires the
Better Auth success response. A failed sign-out does not hide an earlier
history failure.
