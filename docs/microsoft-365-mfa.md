# Microsoft 365 connection and MFA counts

Migration 0055 adds storage for the live Microsoft 365 connection (issue #1287).

`dashboard_m365_connections` records which Microsoft Entra directory a company has connected. Rows are append-only revisions: the latest revision is the current connection, and a `disconnected` revision ends it. The company's own signed-in admin writes it, and only after sign-in has proved the directory id. No token is stored: No Fries reads with its own multi-tenant app's client credentials, and the customer's admin can revoke that app in their tenant at any time. Reset keeps the connection, because it is service set-up rather than working data. Deleting the account removes it.

`dashboard_mfa_registration_reads` keeps confirmed whole-directory counts: member accounts, accounts registered for MFA and MFA-capable accounts, with the time they were read. It stores no names, addresses or user ids. Reset clears it.

Both tables use forced row-level security scoped to the session's tenant and organisation. The database sets the actor and time. Only the scoped account wipe can delete.

Rollback: stop connections, MFA reads and account wipes, then run `database/proposals/0055-microsoft-365-mfa-rollback.sql` in one transaction. It refuses non-empty tables or a changed forward checksum.

## The Evidence card

The Microsoft 365 MFA card shows on Evidence for company editors and admins on the paid plan, and only when `NOFRIES_M365_CLIENT_ID`, `NOFRIES_M365_CLIENT_SECRET` and `NOFRIES_PUBLIC_URL` are set. Connect opens Microsoft admin consent. Microsoft returns to `/api/dashboard/evidence/microsoft-365/consent`, which passes the result to `/dashboard/#microsoft-365=…`; the dashboard reads that once, removes it from the address bar and opens Evidence. The card then asks for one sign-in to prove the directory, and connects. Check MFA reads the counts; Save reads them again on the server and saves them only if they still match. Microsoft shares these counts only for directories with Microsoft Entra ID P1 or P2.

## Additional Microsoft 365 checks (G4)

These checks are **off by default**. Only the exact server value `NOFRIES_M365_CHECKS_ENABLED=true` makes them available. Leave it unset pending operator review of the No Fries evidence reader, permissions and customer consent. Removing it hides the button and stops additional reads. The original MFA and connection flows work independently.

The existing [client credentials flow](https://learn.microsoft.com/en-us/entra/identity-platform/scopes-oidc#client-credentials-grant-flow-and-default) uses Microsoft Graph **application** roles. Delegated work or school access requires a signed-in user with the right role. The OpenID Connect directory proof grants no delegated Graph access. Each customer directory needs admin consent for the application roles. The app's `.default` request covers all configured Graph roles at consent and all granted Graph roles at token issue. Review that scope before any change to the registration, even while the checks are off.

| Graph v1.0 GET | Least application access in the method documentation | Evidence and licence |
| --- | --- | --- |
| [`/reports/authenticationMethods/userRegistrationDetails`](https://learn.microsoft.com/en-us/graph/api/authenticationmethodsroot-list-userregistrationdetails?view=graph-rest-1.0) | Existing `AuditLog.Read.All` | For [users flagged as admins](https://learn.microsoft.com/en-us/graph/api/resources/userregistrationdetails?view=graph-rest-1.0), count MFA registration and capability separately. Excludes disabled users and any roles or identities missing from the report. No role inventory or MFA enforcement is inferred. [Entra ID P1 or P2](https://learn.microsoft.com/en-us/entra/identity/authentication/howto-authentication-methods-activity). Updates can take 36 hours or more. |
| [`/policies/identitySecurityDefaultsEnforcementPolicy?$select=isEnabled`](https://learn.microsoft.com/en-us/graph/api/identitysecuritydefaultsenforcementpolicy-get?view=graph-rest-1.0) | `Policy.Read.All` | [Security defaults](https://learn.microsoft.com/en-us/entra/fundamentals/security-defaults) are available with Entra ID Free. |
| [`/identity/conditionalAccess/policies?$select=id,state,conditions,grantControls`](https://learn.microsoft.com/en-us/graph/api/conditionalaccessroot-list-policies?view=graph-rest-1.0) | `Policy.Read.All` | Enabled block rules targeting [Exchange ActiveSync and Other clients](https://learn.microsoft.com/en-us/entra/identity/conditional-access/policy-block-legacy-authentication), including all client types. [Conditional Access requires P1 or equivalent](https://learn.microsoft.com/en-us/entra/identity/conditional-access/overview#license-requirements). |
| [`/users?$select=id,userType,accountEnabled,signInActivity`](https://learn.microsoft.com/en-us/graph/api/user-list?view=graph-rest-1.0) | `User.Read.All` plus existing `AuditLog.Read.All` for activity | Enabled guest accounts and enabled members whose [last successful sign-in](https://learn.microsoft.com/en-us/graph/api/resources/signinactivity?view=graph-rest-1.0) was at least 90 days ago. [Activity requires P1 or P2](https://learn.microsoft.com/en-us/entra/identity/monitoring-health/howto-manage-inactive-user-accounts). [Basic profiles](https://learn.microsoft.com/en-us/graph/permissions-reference#userreadbasicall) omit account status and type. A first-page 403 permits one guest-only count via `/users?$select=id,userType,accountEnabled` with `User.Read.All`. |
| [`/deviceManagement/managedDevices?$select=id,isEncrypted,complianceState,lastSyncDateTime`](https://learn.microsoft.com/en-us/graph/api/intune-devices-manageddevice-list?view=graph-rest-1.0) | `DeviceManagementManagedDevices.Read.All` | [Encryption and compliance](https://learn.microsoft.com/en-us/graph/api/resources/intune-devices-manageddevice?view=graph-rest-1.0) for devices reported by Intune. Unmanaged or unreported devices are outside the count. Requires an active Intune tenant licence. |

The [Conditional Access](https://learn.microsoft.com/en-us/graph/permissions-reference#policyreadconditionalaccess) and [security defaults](https://learn.microsoft.com/en-us/graph/permissions-reference#policyreadsecuritydefaults) catalogue entries describe narrower roles. The two v1.0 method tables still list only `Policy.Read.All`. Confirm narrower support before granting policy access. No write permissions are needed.

**Evidence → Microsoft 365 MFA → Run Microsoft 365 checks** rechecks the organisation, session and connection revision before each Graph page and before disclosure. Only counts, the defaults switch and timing reach the page. Individual rows are discarded. Nothing is saved or scored.

Registration records a method. Capability means an allowed method is registered. Configured policies need a separate check of assignments and exclusions. Sign-in activity supplies only the last successful interactive or non-interactive date. No [sign-in events](https://learn.microsoft.com/en-us/graph/api/signin-list?view=graph-rest-1.0) are requested. Applied policies can be omitted from events without separate access, so no check claims enforcement.

Readings expire within seven days or when an included admin report or device sync reaches seven days. Incomplete, stale, empty or inaccessible sources make the affected count unavailable. One unknown date withholds the inactivity count, including dates before Microsoft began recording successful sign-ins on 1 December 2023. Failed pagination discards the whole reading.

## Google Workspace readings (migration 0060)

Migration 0060 (issue #1438) lets the same readings table hold Google Workspace 2-Step Verification counts (`source = 'google_workspace'`) and adds `mfa_enforced`, which only Google readings carry. The Microsoft 365 reader filters on `source = 'microsoft_graph'`, so it never shows a Google reading. Rollback: revert the application, stop MFA readers and account wipes, then run `database/proposals/0060-google-workspace-2sv-reads-rollback.sql` in one transaction. It refuses while any Google reading remains or if the forward checksum has changed.
