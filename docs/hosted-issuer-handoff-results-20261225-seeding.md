# Hosted rehearsal seed failure · 25 December 2026

The identity-only proof passed with matched Access and Worker logs. The approved
full window retained the same identity Worker and Access application. The
legacy, data and Keiko Workers and three isolated D1s were provisioned. Exact
bindings and D1 IDs were verified before migrations. The legacy fixture suite
and build passed.

Synthetic app seeding stopped on a duplicate `app_users.id` constraint. The
legacy canary user insert had already created its app user and identity mapping
through migration 0005. The seed then tried to insert them again. Correct the
seed to reuse that mapping and verify it locally before another window.

The hosted 1/1/1/1 preflight, both route outcomes, recovery, continuity, token
isolation and rollback remain unverified. Automatic review blocked the staging
secret transfer to Vercel before the user approved it. No credential transfer
or Vercel deployment occurred after the failure.

All four Workers, three D1s, four Access applications and three service tokens
were removed. All 14 exact reads returned 404 and complete inventories showed
no matching resources. The SSO-protected, undeployed Vercel project was deleted. An exact read returned 404 and the team search returned zero matches. No production deployment, alias or writer configuration changed.
