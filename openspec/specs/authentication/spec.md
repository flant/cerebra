# authentication Specification

## Purpose
Cerebra can delete indices and snapshots and change cluster settings, so every deployment must identify the caller before granting access. Users can sign in as local users or through Dex, Keycloak or GitLab. A signed session cookie carries the result, and the gate requires a valid session for both the SPA shell and the API.

## Requirements

### Requirement: Sign in across replicas

Replicas with the same configuration, session secret and external Host SHALL accept each other's valid session and pending OIDC cookies without session affinity or access to service storage. Basic throttling SHALL remain per process.

Verification: `TestOIDCProvidersKeepAttemptsAndRolesSeparate` starts login and completes the callback on different gate instances. The opt-in `TestComposeReplicas` uses one Basic session across two running replicas.

#### Scenario: Load balancing during sign-in
- **WHEN** one replica starts an OIDC login and another completes its callback
- **THEN** the browser can use the resulting session on the first replica with the expected host role

### Requirement: Sign-in methods follow the auth configuration
The system SHALL offer each configured sign-in method: Basic, Dex, Keycloak and GitLab. An empty sign-in configuration or incomplete OIDC settings SHALL prevent startup.

Verification: `TestValidateAuth` and `TestLoadOIDCProvidersWithEnvironmentCredentials` check startup. `TestLoginPageOnlyOffersConfiguredMethods`, `TestLoginPageProviderLinks` and `TestOIDCProvidersKeepAttemptsAndRolesSeparate` check login choices, provider links and role isolation.

#### Scenario: Several OIDC providers are available
- **WHEN** the login page offers Dex, Keycloak or GitLab
- **THEN** each provider has a text-only sign-in button with a centered `Sign in with <provider>` label
- **AND** each link preserves the validated return path for that provider

#### Scenario: An identity provider is unavailable
- **WHEN** discovery fails for a configured sign-in provider
- **THEN** the login card centers the provider's outage message on one line at the default text size down to 320 CSS pixels
- **AND** enlarged text can wrap without clipping or horizontal page scrolling

#### Scenario: Basic and Dex are configured together
- **WHEN** a caller opens `/auth/login`
- **THEN** the page shows the Basic form and a button linking to `/auth/dex/login`
- **AND** either method issues a fresh session and binding with only that method's identity and cluster grants

#### Scenario: One method is configured
- **WHEN** a caller opens the login page
- **THEN** the page offers only the configured method, and direct requests cannot start the disabled method

### Requirement: Weak or placeholder session secrets are refused at startup
The system SHALL refuse to start when `auth.session.secret` is missing, shorter than 16 bytes or begins with `changeme` (any case), or when `maxLifetimeMinutes` is below `ttlMinutes`.

Verification: `TestValidateAuth` (missing, placeholder and lifetime cases; the 16-byte boundary is not asserted); a validator test fits because a guessable secret lets anyone forge a session.

#### Scenario: Placeholder secret
- **WHEN** the secret is `changeme-...` in any letter case
- **THEN** startup fails with a message asking for a generated secret

#### Scenario: Lifetime shorter than idle timeout
- **WHEN** `maxLifetimeMinutes` is 30 and `ttlMinutes` is 60
- **THEN** startup fails

### Requirement: Unknown roles are refused at startup
The system SHALL refuse to start when a cluster assignment names an undefined role, or when a role grants a permission that does not exist.

Verification: `TestLoadClusterRoleMappingsAndCustomRoles` and `TestBuildRolesRejectsUnknownPermission`; a typo in a role must deny access loudly instead of widening or silently narrowing it.

#### Scenario: Group mapped to a missing role
- **WHEN** `hosts[].roleMapping.dexGroups` maps `ops` to a role that is neither built in nor under `auth.customRoles`
- **THEN** startup fails naming the group and the role

### Requirement: Everything except /auth/ is gated
The system SHALL require a valid session for the SPA shell and for every `/api/` route; only the login, callback and logout routes under `/auth/` are reachable without one.

Verification: `TestGateWrapKeepsEncodedAuthPathsGated` (requests to `/api/hosts` and `/` without a session get 401 and never reach the app).

#### Scenario: Direct API call without credentials
- **WHEN** a client calls `GET /api/hosts` with no session cookie
- **THEN** the response is 401 with a JSON `{"error":"unauthorized"}` body

#### Scenario: Shell without credentials
- **WHEN** a client requests `/` with no session cookie and without asking for HTML
- **THEN** the response is 401 and the frontend is not served

### Requirement: Routing between /auth/ and the gated side is by path pattern
The system SHALL decide whether a request belongs to `/auth/` by mux pattern matching, so an encoded path such as `/auth%2F..%2Findex.html` lands on the gated side.

Verification: `TestGateWrapKeepsEncodedAuthPathsGated` (targets `/auth%2F..%2Findex.html`, `/auth%2Flogin`, `/api/hosts`, `/` all return 401 without reaching the app, while `/auth/login` returns the login page); this regression once served the shell without a session, so the test pins it.

#### Scenario: Encoded auth path
- **WHEN** an unauthenticated client requests `/auth%2Flogin`
- **THEN** the response is 401 and the application handler is not reached

### Requirement: Browser navigations are redirected to login, other requests get 401
Without a session, Cerebra SHALL return 401 for `/api/` or non-HTML requests and redirect other navigations accepting `text/html` to `/auth/login?returnTo=<original URI>`.

Verification: `TestBasicLoginPageAndLogout` and `TestGateWrapKeepsEncodedAuthPathsGated` cover redirects and 401. `shell-coverage.spec.ts` checks browser navigation. `TestClientDistinguishesClusterAuthenticationFailure` covers upstream credentials.

#### Scenario: The backend rejects its service account
- **WHEN** the cluster returns 401 to Cerebra
- **THEN** Cerebra treats it as an upstream failure and never forwards that 401 to the browser

#### Scenario: Expired session in a browser tab
- **WHEN** the session expires and the user opens a page in the browser
- **THEN** the browser is redirected to `/auth/login` carrying the requested path as `returnTo`

#### Scenario: Expired session during an in-page request
- **WHEN** the embedded SPA receives a 401 from any `/api/` call
- **THEN** it navigates the whole window to `/` so the server decides where to send the user

#### Scenario: Sign-in during frontend development
- **WHEN** the Vite dev server serves the SPA and an API request returns 401
- **THEN** the browser opens `/auth/login` with the original path and query in `returnTo`
- **AND** Vite forwards both `/api` and `/auth` to Cerebra with the browser's Host

### Requirement: The session is bound to the host and the browser login
Cerebra SHALL require both a random `cerebra_binding` cookie and an HMAC-SHA256 signed `cerebra_session` with its matching SHA-256 digest. The binding lasts until absolute session expiry.

Verification: `TestSessionSignVerifyRoundTrip`, `TestSessionVerifyRejectsTampering` and `TestSessionMintAndReadFromRequest` cover signing and binding. `TestSignInCookieAttributes` checks flags. `TestLateRefreshCannotRestoreLoggedOutSession` checks renewal after logout.

#### Scenario: Issuing and renewing a bound session
- **WHEN** a user signs in
- **THEN** both cookies use `HttpOnly`, `SameSite=Lax` and path `/`
- **AND** signed claims include the binding digest, username, method, audience, issued-at, expiry and, for OIDC, issuer and verified groups
- **AND** sliding renewal replaces only `cerebra_session`
- **AND** legacy sessions without a binding require a fresh sign-in

#### Scenario: Tampered cookie
- **WHEN** a request carries a cookie whose payload was altered after signing
- **THEN** the cookie is rejected and the request is treated as unauthenticated

#### Scenario: Plain-HTTP development
- **WHEN** `cookieSecure` is false
- **THEN** the cookie is issued without the `Secure` flag, and otherwise it always has it

### Requirement: A session is valid only on the host it was minted for
The system SHALL bind a session to the request Host (lower-cased) at login and reject a cookie whose audience differs or that lacks an audience or issued-at claim.

Verification: `TestSessionVerifyRejectsOtherAudience`, `TestSessionVerifyRejectsLegacyClaims`, `TestSessionMintAndReadFromRequest` cover audience matching.

#### Scenario: Cookie replayed against another deployment
- **WHEN** a cookie minted for `cerebra.example.com` is sent to `cerebra.other.example.com` with the same secret configured
- **THEN** it is rejected

#### Scenario: Cookie from before audience claims existed
- **WHEN** a cookie has no `aud` or no `iat`
- **THEN** it is rejected and the user logs in again

### Requirement: Idle timeout slides, absolute lifetime does not
The system SHALL expire a session after `ttlMinutes` idle (default 60), extend it when under half the window remains, never past issued-at plus `maxLifetimeMinutes` (default 360), after which login re-checks group membership.

Verification: `TestSessionVerifyRejectsExpired`, `TestSessionRefreshIfNeeded`, `TestSessionVerifyRejectsPastMaxLifetime`, `TestSessionRefreshCappedByMaxLifetime`; clock-based unit tests fit arithmetic on claims.

#### Scenario: Active user
- **WHEN** a request arrives with less than half of the idle window left
- **THEN** a refreshed cookie with a later expiry and the original issued-at is set

#### Scenario: Maximum lifetime reached
- **WHEN** a session is at issued-at plus the maximum lifetime
- **THEN** it is not extended and the next login re-resolves the user's role

### Requirement: Roles are resolved from the current configuration
The system SHALL resolve roles on every request using the signed Basic username or verified OIDC groups and the current mapping for the sign-in method. A session without an enabled sign-in method or any matching cluster assignment SHALL require sign-in.

Verification: `TestSessionMiddlewareRejectsRemovedRole`, `TestSessionMiddlewareResolvesRedefinedRole`, `TestSessionWithoutAuthMethodIsRejected`, and `TestDexLoginFlow`.

#### Scenario: Role redefined between restarts
- **WHEN** the operator changes the permissions of a configured role and restarts the server
- **THEN** subsequent requests use the updated grants

### Requirement: Basic sign-in checks bcrypt hashes
When Basic sign-in is enabled, the system SHALL serve a login form at `/auth/login`, check credentials against the bcrypt hashes in `auth.basicUsers`, and on success mint the session and redirect to the sanitized `returnTo` when the user has an assigned cluster role. Only a POST SHALL count as a sign-in attempt; other methods than GET and HEAD get 405.

Verification: `TestBasicVerifier`, `TestBasicLoginPageAndLogout` and `TestBasicLoginMethods`.

#### Scenario: Wrong password
- **WHEN** a user posts a wrong password
- **THEN** the form is shown again with status 401, the username is echoed, the password is not, and no cookie is set

#### Scenario: Correct password
- **WHEN** a user posts valid credentials with `returnTo=/local/nodes`
- **THEN** the response is a 302 to `/local/nodes` with a session cookie

#### Scenario: A HEAD request is not a sign-in attempt
- **WHEN** a monitor or a link preview sends `HEAD /auth/login`
- **THEN** the response is 200 and the audit log gets no `login failed` entry

### Requirement: Basic sign-in does not reveal which usernames exist
The system SHALL answer a wrong password and an unknown user identically (401, generic message) and spend one bcrypt comparison against a dummy hash on an unknown user, so timing does not tell them apart.

Verification: `TestBasicVerifier` covers both failures; equal timing is not measured by any test yet.

#### Scenario: Unknown user
- **WHEN** a user posts a name that is not configured
- **THEN** the response is the same 401 form as for a wrong password

### Requirement: Basic sign-in attempts are limited
The system SHALL limit Basic sign-in attempts before running bcrypt, using per-username and process-wide budgets and a process-wide concurrency limit. The limit SHALL apply to unknown usernames in the same way as known usernames. A throttled response SHALL use HTTP 429 and include a Retry-After header.

Verification: `TestBasicLoginThrottlesRepeatedAttempts` and `TestLoginLimits`.

#### Scenario: An account reaches the attempt limit
- **WHEN** another password attempt arrives for an account whose budget is exhausted
- **THEN** the server returns HTTP 429 with `Retry-After` before checking the password

### Requirement: Logout clears the session
The system SHALL expire both the Cerebra session and binding cookies and any pending OIDC state, nonce and verifier cookies on `GET /auth/logout`, then redirect to `/auth/login`. This operation SHALL end only the Cerebra session.

Verification: `TestBasicLoginPageAndLogout`, `TestLogoutClearsSessionAndOIDCAttempts` and `TestLateRefreshCannotRestoreLoggedOutSession`. With active SSO, log out and select the provider. Silent sign-in may create a new session.

#### Scenario: Another tab finishes a request after logout
- **WHEN** a response from the previous login renews the session cookie after logout or a subsequent login
- **THEN** the browser cannot authenticate as the previous user with that cookie

#### Scenario: Local session logout
- **WHEN** a signed-in user follows "Log out"
- **THEN** the cookie is expired and the next browser navigation lands on the login page

### Requirement: returnTo cannot become an open redirect
The system SHALL accept as `returnTo` only an absolute same-origin path: it must start with `/`, must not start with `//`, and must contain no backslash or control characters; anything else becomes `/`.

Verification: `TestSanitizeReturnTo` (empty, `//evil.example/x`, `https://attacker.example`, relative path, backslash variants, CRLF injection, and a legitimate path with a query); a table test fits a pure string rule.

#### Scenario: Protocol-relative target
- **WHEN** login is started with `returnTo=//evil.example/x`
- **THEN** the user lands on `/` after login

### Requirement: Liveness is served on its own unauthenticated listener
The system SHALL serve `GET /healthz` (status 200, no body) only on a separate listener (default port 8081, same bind host), outside the auth gate, and SHALL NOT add an authentication bypass to the main listener.

Verification: `TestHealthzIsNotExemptOnTheMainListener` checks the real gate. `TestMetricsOnHealthListener` checks the production probe handler with metrics enabled and disabled.

#### Scenario: Kubelet probe
- **WHEN** a probe calls `/healthz` on the health port
- **THEN** it receives 200 without any credentials

#### Scenario: Main listener
- **WHEN** an unauthenticated client calls `/healthz` on the main port
- **THEN** it receives 401 (a login redirect for a browser navigation) like any other gated path
