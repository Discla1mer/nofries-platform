# Microsoft Graph MFA report preview

Run `node scripts/preview-graph-mfa.cjs`. The first line shows the unregistered app as disconnected. The next line shows the fictional aggregate report. The last line shows the effect of disconnect. A missing, empty or stale report has unknown counts. No command contacts Microsoft or opens a sign-in flow.

The contract uses the Microsoft Graph v1.0 `usersRegisteredByFeature` report for all user types and roles. It returns the number of MFA-capable accounts and the total population. This measures capability, not whether an MFA policy is enforced. The least-privileged delegated permission is `AuditLog.Read.All` for a work or school account with a supported role such as Reports Reader. This endpoint does not support application permissions. [Microsoft Graph report reference](https://learn.microsoft.com/en-us/graph/api/authenticationmethodsroot-usersregisteredbyfeature?view=graph-rest-1.0)

The fixture rechecks paid membership and the confirmed tenant, application and connection revision before publishing a result. Disconnect aborts the current fixture read. Independent review of token validation, encrypted storage, durable revocation, deletion and audit is required before a real transport exists. Only Joel configures the multi-tenant app.
