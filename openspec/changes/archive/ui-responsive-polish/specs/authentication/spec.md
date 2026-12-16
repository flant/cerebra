## MODIFIED Requirements

### Requirement: Basic mode checks bcrypt hashes behind its own login form
In `basic` mode the system SHALL serve a login form at `/auth/login`, check credentials against the bcrypt hashes in `auth.basicUsers`, and on success mint the session and redirect to the sanitized `returnTo`. Only a POST SHALL count as a sign-in attempt; other methods than GET and HEAD get 405.

Verification: `TestBasicVerifier`, `TestBasicLoginPageAndLogout` and `TestBasicLoginMethods`; handler tests fit because the contract is the HTTP exchange.

#### Scenario: Wrong password
- **WHEN** a user posts a wrong password
- **THEN** the form is shown again with status 401, the username is echoed, the password is not, and no cookie is set

#### Scenario: Correct password
- **WHEN** a user posts valid credentials with `returnTo=/local/nodes`
- **THEN** the response is a 302 to `/local/nodes` with a session cookie

#### Scenario: A HEAD request is not a sign-in attempt
- **WHEN** a monitor or a link preview sends `HEAD /auth/login`
- **THEN** the response is 200 and the audit log gets no `login failed` entry
