# MatPort agent guidance

- Use the repository-pinned Node and npm versions and run `npm ci`.
- After staging your intended JavaScript or TypeScript changes, run `npm run fallow:staged` before committing. Review introduced findings and fix or explain them. Keep existing tests, typechecking, and rehearsal checks; Fallow is not a replacement.
- Before opening or updating a PR, also audit the entire proposed branch against a current `origin/main`, including previously committed changes: `base="$(git merge-base HEAD origin/main)"` then `npm run fallow:audit -- --base "$base"`. Review the actual verdict and introduced/worsened findings (not just the exit code or the green advisory job). If the base/tool is unavailable, report an execution error rather than declaring success. Keep the staged check before each commit; it does not replace this full-branch check.
- If the pinned audit cannot run, report the blocker. Do not auto-fix, broaden exclusions, or hide findings to clear the report.
