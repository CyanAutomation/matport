# MatPort agent guidance

- Use the repository-pinned Node and npm versions and run `npm ci`.
- After staging your intended JavaScript or TypeScript changes, run both `npm run fallow:staged` (the retained Fallow 3.59.1 check) and `npm run fallow:staged:v4` before committing. Review introduced findings and fix or explain them. Keep existing tests, typechecking, and rehearsal checks; Fallow is not a replacement.
- Before opening or updating a PR, audit the entire proposed branch including committed changes. Set `TARGET_BRANCH` to the actual PR destination (e.g. `TARGET_BRANCH=main` only if that is the target), then run `git fetch --no-tags origin "refs/heads/$TARGET_BRANCH" && base="$(git merge-base HEAD FETCH_HEAD)" && npm run fallow:legacy:audit -- --base "$base" --format json && npm run fallow:audit -- --base "$base" --format json`. Review both raw verdicts and introduced/worsened/inherited counts, not just exit codes or a green advisory job. If the fetch, merge base, or either audit cannot complete, report the blocker rather than declaring success. Keep both staged checks before each commit; they do not replace the full-branch checks.
- If the pinned audit cannot run, report the blocker. Do not auto-fix, broaden exclusions, or hide findings to clear the report.

## Programmatic capability parity

- For each meaningful user-visible data read or domain action, provide a documented, typed, tested programmatic equivalent where appropriate. Share domain logic, validation, and authorization across callers. Do not weaken authorization, expose privileged operations outside existing authorization/trust boundaries, or add endpoints for presentation-only behavior. New features should demonstrate parity or document a concise rationale.
- Keep hosted identity and rehearsal flows within existing origin and exact-account gates; preserve existing service contracts and short-lived session exchange.
