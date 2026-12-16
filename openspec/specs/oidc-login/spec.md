# oidc-login Specification

## Purpose
Authenticate through Dex, Keycloak or GitLab and resolve cluster roles from verified claims.

## Requirements
### Requirement: OIDC sessions are bound to their issuer
The system SHALL require the issuer saved at OIDC login to match the currently configured issuer for the sign-in method.

Verification: `TestOIDCSessionRequiresConfiguredIssuer` checks the HTTP result for a valid, changed or missing issuer. `TestDexOutageLeavesExistingSessionsWorking` verifies that Dex sessions require the configured issuer even during an outage.

#### Scenario: The operator switches Keycloak realms
- **WHEN** a client sends a Cerebra session from the previous realm
- **THEN** the API returns 401 and the user must sign in again

### Requirement: OIDC login uses state, nonce and PKCE S256
The system SHALL start OIDC at `/auth/<provider>/login` with PKCE S256 and provider-specific 10-minute HttpOnly cookies for state with `returnTo`, nonce and verifier. A callback SHALL verify the attempt and ID token before issuing a session. Dex uses `/auth/callback`; the other providers use `/auth/<provider>/callback`.

Verification: `TestDexLoginFlow` covers PKCE, `TestOIDCProvidersKeepAttemptsAndRolesSeparate` state and callbacks, and `TestSignInCookieAttributes` Dex cookie expiry.

#### Scenario: Successful login
- **WHEN** a user with a mapped group completes the flow
- **THEN** the callback redirects to the original `returnTo` and sets a session bound to the request host

#### Scenario: Missing or expired attempt
- **WHEN** the callback arrives without the state, nonce or verifier cookie
- **THEN** the response is 400 asking the user to retry and no session is created

### Requirement: OIDC scopes follow the provider configuration
The system SHALL request the configured scopes when the list is non-empty. An omitted or empty list SHALL use the provider defaults. Dex defaults to `openid`, `profile`, `email` and `groups`. Keycloak defaults to `openid`, `profile` and `email`. GitLab defaults to `openid`.

Verification: `TestOIDCProviderScopes` checks the three default lists and that a custom list replaces the defaults.

#### Scenario: An operator adds a custom Keycloak scope
- **WHEN** the operator configures `auth.keycloak.scopes: [openid, operators]`
- **THEN** the authorization request carries only `openid` and `operators`

### Requirement: OIDC groups map to a role, and unmapped users are denied
The system SHALL match literal group paths per cluster and provider. Dex and Keycloak use `groups`; GitLab uses `groups_direct` from the ID token. The matching role with the most permissions SHALL win, with ties by name. Users without any assignment SHALL receive 403 without a session.

Verification: `TestRoleForGroups` checks role choice. `TestDexLoginFlow` and `TestOIDCProvidersKeepAttemptsAndRolesSeparate` check matching and denial.

#### Scenario: A subgroup is assigned separately
- **WHEN** the user's token contains a subgroup path and the host mapping contains only its parent path
- **THEN** the subgroup claim grants no access through the parent mapping

#### Scenario: Several groups
- **WHEN** a user belongs to a viewer group and an admin group
- **THEN** the role on that cluster is admin

#### Scenario: Equal permission counts
- **WHEN** a user matches the built-in `viewer` and a custom `snapshot-operator` with three permissions
- **THEN** Cerebra selects `snapshot-operator` because its name sorts first

#### Scenario: Outsider
- **WHEN** a user authenticates at Dex but belongs to no mapped group
- **THEN** the callback answers 403 and no session cookie is issued

### Requirement: OIDC outages do not stop the application
The system SHALL perform OIDC discovery on first use. A provider outage SHALL return 502 with an explanation and leave other configured sign-in methods available. Existing sessions keep working. Calls to an issuer SHALL time out after 15 seconds.

Verification: `TestDexOutageLeavesExistingSessionsWorking` checks the HTTP client timeout, startup, HTTP 502 and existing sessions.

#### Scenario: Dex down at startup
- **WHEN** the issuer is unreachable when cerebra starts
- **THEN** cerebra starts and `GET /auth/dex/login` answers 502 with the configured sign-in choices
