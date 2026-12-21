# MatPort agent guidance

- Use the repository-pinned Node and npm versions and run `npm ci`.
- After staging your intended JavaScript or TypeScript changes, run `npm run fallow:staged` before committing. Review introduced findings and fix or explain them. Keep existing tests, typechecking, and rehearsal checks; Fallow is not a replacement.
- If the pinned audit cannot run, report the blocker. Do not auto-fix, broaden exclusions, or hide findings to clear the report.
