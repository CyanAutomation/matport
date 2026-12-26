# Identity Worker Access proof · 25 December 2026

**Passed.** The Mac mini sent a synthetic health request to the actual MatPort
pilot handler behind the isolated Access application. No D1 was bound and no
other rehearsal Worker or Vercel project was created.

- Anonymous request returned 403 and produced no Worker entry marker.
- The authorized request returned 200 JSON. Worker entry and completion logs
  matched the response Ray ID and included an Access assertion.
- The Access authentication log recorded an allowed login for the exact
  isolated application at 23:18:01 UTC with the same Ray ID.
- Correlation Ray ID: `a6fb90055d307876`. The Access application ID matched the configured
  application. Its sole Service Auth policy included the enabled operator
  token. The Access log does not expose the token or policy ID.
- The Worker runs the real pilot handler with a health-only guard. It has
  zero D1 bindings. Its pilot expiry is `2026-12-25T23:36:50.487561Z`.

The same Worker and Access application were retained for the approved full
rehearsal, with an isolated D1 attached in a new Worker version. The full
rehearsal stopped at synthetic app seeding. All Cloudflare rehearsal resources
were subsequently removed and verified absent. The isolated Vercel project was deleted. An exact read returned 404 and the team search returned zero matches.

This proof covers health ingress only. It does not establish sign-in,
mapping, recovery, token exchange, or rollback. Production remains NO-GO.
