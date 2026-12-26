# Hosted identity ingress attempt · 26 December 2026

**Stopped at the first gate. Production remains default-off and NO-GO.**

The approved window created only the isolated identity Worker, its Access
application and the expiring operator token. The Worker had no D1 binding.
The Mac mini synthetic probe returned 403 both anonymously and with the operator
credential. The live Worker tail contained no matching entry or completion.
The Access log read contained no matching event. The configured Service Auth
policy included the enabled operator token. The response alone does not prove
which ingress layer rejected the authenticated request.

No D1, other rehearsal Worker or Vercel project was created. The three created
resources were deleted and exact reads returned 404. Complete inventories had
no matching rehearsal resources. The live MatMetrics alias remained on its
previous deployment. No production credentials or real mail were used.

The probe used Python's standard HTTP client. A local curl-based probe now
captures only response classification and Ray IDs, disables redirects and
rejects header injection. Its offline tests pass. This does not establish
the cause of the 403. Before another approved window, inspect the Access
configuration and correlate the redacted probe with Access and Worker events.
Do not repeat live requests within the stopped window. The full hosted gate
and physical-passkey pilot plan remain outstanding.
