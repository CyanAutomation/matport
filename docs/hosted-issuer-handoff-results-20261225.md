# Hosted issuer handoff rehearsal · 25 December 2026

## Result

**Stopped at the first authenticated ingress check. Production remains NO-GO.**
The Mac mini received HTTP 403 for both anonymous and operator-authorized
requests to the isolated identity Worker health endpoint. No migrations,
synthetic seeding, app deployment, sign-in or activation ran.

## Verified preparation

- MatPort main `76f0c71d7c9a46b88d47159817bf6d6f621f642d`, MatMetrics
  `cb357f8de5d2460ebcf0bba8f9cfe146ef475b5a` and Keiko
  `cc009346a15ff997e13a9fd29bfd17027cc403b9` matched remote main. Applicable
  post-merge workflows succeeded.
- The planned hostnames completed TLS verification from the Mac mini before
  provisioning. Their initial 404 responses established reachability only.
- Four isolated Worker bundles passed dry runs. The legacy fake-mail fixture
  tests and build passed. Four isolated Workers and three D1s were provisioned.
  Exact D1 names and IDs, all list pages and each sole D1 binding matched.
- The identity Access policy included the enabled operator token and used
  Service Auth. The authorized ingress still returned 403. Available Access
  logs did not provide a matching event. The rejecting layer is unconfirmed.
  No historical 403 probes were repeated.

## Cleanup and remaining evidence

All four Workers, four Access applications, three service tokens and three D1s
were deleted. Individual reads returned 404 and complete inventories showed
six D1s, 15 Workers, one Access application and zero service tokens, with no
matching resources. The empty isolated Vercel project had no deployment and was permanently deleted in Vercel. An exact project read returned 404,
and the team project search returned zero matches.

The live alias still pointed to #1003. The #1037 deployment was READY and was
not promoted. No production configuration was changed.

The 1/1/1/1 mapping, real-app route outcomes, recovery, revocation, data
continuity, token isolation and route-only rollback remain untested on hosted
infrastructure. No production pilot is approved or recommended from this result.
