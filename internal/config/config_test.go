package config

import (
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLoadValidatesFinalClusterURLs(t *testing.T) {
	t.Setenv("CEREBRA_AUTH_SESSION_SECRET", "test-session-secret")
	t.Setenv("CEREBRA_AUTH_BASIC_USERS", `[{"username":"admin","passwordHash":"fixture"}]`)
	t.Setenv("CEREBRA_HOSTS", "")
	path := filepath.Join(t.TempDir(), "config.yaml")
	data := []byte("hosts: [{name: demo, url: 'https://user:private@example.test'}]")
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	for _, entry := range []string{
		"", // the original URL in YAML
		"demo=", "demo=localhost:9200", "demo=ftp://example.test", "demo=https://:9200",
		"demo=http://example.test:0", "demo=http://example.test:65536",
		"demo=https://private@example.test", "demo=https://example.test/?token=private",
		"demo=https://example.test#private", "demo=https://example.test/%private",
		"https://user:private@example.test",
	} {
		t.Setenv("CEREBRA_HOSTS", entry)
		if _, err := Load(path); err == nil || !strings.Contains(err.Error(), "hosts[0].url") || strings.Contains(err.Error(), "private") {
			t.Errorf("override %q: expected a sanitized URL error, got %v", entry, err)
		}
	}
	t.Setenv("CEREBRA_HOSTS", "demo=https://example.test:9200/prefix,other=http://[::1]:9200")
	if _, err := Load(path); err != nil {
		t.Fatal(err)
	}
}

func TestLoadClientTLS(t *testing.T) {
	t.Setenv("CEREBRA_AUTH_SESSION_SECRET", "test-session-secret")
	t.Setenv("CEREBRA_AUTH_BASIC_USERS", `[{"username":"admin","passwordHash":"fixture"}]`)
	t.Setenv("CEREBRA_HOSTS", "")
	path := filepath.Join(t.TempDir(), "config.yaml")
	write := func(url, cert, key string) {
		t.Helper()
		data := fmt.Sprintf("hosts: [{name: one, url: %q, clientCertFile: %q, clientKeyFile: %q}]", url, cert, key)
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct{ url, cert, key, wantErr string }{
		{"https://one", "cert.pem", "", "must be set together"},
		{"https://one", "", "key.pem", "must be set together"},
		{"http://one", "cert.pem", "key.pem", "require an HTTPS URL"},
	} {
		write(tc.url, tc.cert, tc.key)
		if _, err := Load(path); err == nil || !strings.Contains(err.Error(), tc.wantErr) {
			t.Errorf("%+v: got %v", tc, err)
		}
	}
	write("https://one", "cert.pem", "key.pem")
	cfg, err := Load(path)
	if err != nil || cfg.Hosts[0].ClientCertFile != "cert.pem" || cfg.Hosts[0].ClientKeyFile != "key.pem" {
		t.Fatalf("loading client certificate paths: %v", err)
	}
	t.Setenv("CEREBRA_HOSTS", "one=https://replacement")
	cfg, err = Load(path)
	if err != nil || cfg.Hosts[0].ClientCertFile != "" || cfg.Hosts[0].ClientKeyFile != "" {
		t.Fatalf("replacement host must not inherit client identity: %v", err)
	}
}

func TestLoadIntervalBounds(t *testing.T) {
	t.Setenv("CEREBRA_AUTH_SESSION_SECRET", "test-session-secret")
	t.Setenv("CEREBRA_AUTH_BASIC_USERS", `[{"username":"admin","passwordHash":"fixture"}]`)
	t.Setenv("CEREBRA_HOSTS", "")
	path := filepath.Join(t.TempDir(), "config.yaml")
	const maxMinutes = int(math.MaxInt64 / time.Minute)
	for _, tc := range []struct {
		field, yaml string
		max         int
	}{
		{"refreshIntervalMinutes", "snapshotCache: {refreshIntervalMinutes: %d}", 35791},
		{"progressPollSeconds", "snapshotCache: {progressPollSeconds: %d}", 2147483},
		{"restoreProgressLimit", "snapshotCache: {restoreProgressLimit: %d}", MaxRestoreProgressLimit},
		{"ttlMinutes", "auth: {session: {ttlMinutes: %[1]d, maxLifetimeMinutes: %[1]d}}", maxMinutes},
		{"maxLifetimeMinutes", "auth: {session: {maxLifetimeMinutes: %d}}", maxMinutes},
	} {
		for _, value := range []int{-1, 0, tc.max, tc.max + 1} {
			if err := os.WriteFile(path, []byte(fmt.Sprintf(tc.yaml, value)), 0600); err != nil {
				t.Fatal(err)
			}
			cfg, err := Load(path)
			if value < 0 || value > tc.max {
				if err == nil || !strings.Contains(err.Error(), tc.field) {
					t.Errorf("%s=%d: expected interval error, got %v", tc.field, value, err)
				}
				continue
			}
			if err != nil {
				t.Fatalf("%s=%d: %v", tc.field, value, err)
			}
			if value == 0 && (cfg.SnapshotCache.RefreshIntervalMinutes != DefaultSnapshotCacheRefreshIntervalMinutes ||
				cfg.SnapshotCache.ProgressPollSeconds != DefaultSnapshotProgressPollSeconds ||
				cfg.SnapshotCache.RestoreProgressLimit != DefaultRestoreProgressLimit ||
				cfg.Auth.Session.TTLMinutes != DefaultSessionTTLMinutes ||
				cfg.Auth.Session.MaxLifetimeMinutes != DefaultSessionMaxLifetimeMinutes) {
				t.Errorf("%s=0 must select defaults", tc.field)
			}
		}
	}
}

func TestLoadClusterRoleMappingsAndCustomRoles(t *testing.T) {
	const yaml = `
hosts:
  - name: dev
    url: https://dev:9200
    roleMapping:
      dexGroups: { ops: admin }
      keycloakGroups: { /platform/operators: operator }
      gitlabGroups: { platform/operators: viewer }
      basicUsers: { alice: operator }
  - name: locked
    url: https://locked:9200
    roleMapping: {}
  - name: unmapped
    url: https://unmapped:9200
auth:
  basicUsers:
    - { username: alice, passwordHash: fixture }
  customRoles:
    operator: [index:write]
  session:
    secret: example-session-secret-for-tests
`
	t.Setenv("CEREBRA_HOSTS", "")
	t.Setenv("CEREBRA_AUTH_BASIC_USERS", "")
	t.Setenv("CEREBRA_AUTH_SESSION_SECRET", "")
	load := func(t *testing.T, data string) (*Config, error) {
		t.Helper()
		path := filepath.Join(t.TempDir(), "config.yaml")
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		return Load(path)
	}

	cfg, err := load(t, yaml)
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.Auth.Roles.Has("operator", PermIndexWrite) || cfg.Auth.Roles.Has("operator", PermClusterRead) {
		t.Fatal("customRoles should define the operator permissions")
	}
	if cfg.Hosts[0].RoleMapping.BasicUsers["alice"] != "operator" || cfg.Hosts[0].RoleMapping.DexGroups["ops"] != RoleAdmin ||
		cfg.Hosts[0].RoleMapping.KeycloakGroups["/platform/operators"] != "operator" ||
		cfg.Hosts[0].RoleMapping.GitLabGroups["platform/operators"] != RoleViewer ||
		len(cfg.Hosts[1].RoleMapping.BasicUsers) != 0 || len(cfg.Hosts[2].RoleMapping.DexGroups) != 0 {
		t.Fatal("named, empty and omitted host mappings must remain distinct")
	}

	for _, tt := range []struct{ old, replacement, want string }{
		{"ops: admin", "ops: missing", "roleMapping.dexGroups"},
		{"/platform/operators: operator", "/platform/operators: missing", "roleMapping.keycloakGroups"},
		{"platform/operators: viewer", "platform/operators: missing", "roleMapping.gitlabGroups"},
		{"alice: operator", "alice: missing", "roleMapping.basicUsers"},
		{"alice: operator", "typo: operator", "unknown user"},
		{"name: locked", "name: dev", "duplicate host name"},
		{"customRoles:", "roles:", "field roles not found"},
		{"dexGroups:", "groupRoles:", "field groupRoles not found"},
	} {
		_, err := load(t, strings.Replace(yaml, tt.old, tt.replacement, 1))
		if err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("replacing %q with %q returned %v, want %q", tt.old, tt.replacement, err, tt.want)
		}
	}

	t.Setenv("CEREBRA_HOSTS", "locked=https://locked.new:9200,dev=https://dev.new:9200")
	cfg, err = load(t, yaml)
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.Hosts) != 2 || cfg.Hosts[0].Name != "locked" || cfg.Hosts[1].RoleMapping.BasicUsers["alice"] != "operator" {
		t.Fatal("host URL overrides must preserve role mappings by name")
	}
	mapping := cfg.Hosts[1].RoleMapping
	if mapping.KeycloakGroups["/platform/operators"] != "operator" || mapping.GitLabGroups["platform/operators"] != RoleViewer {
		t.Fatal("host URL overrides must preserve both provider group mappings")
	}
}

func TestLoadOIDCProvidersWithEnvironmentCredentials(t *testing.T) {
	const yaml = `
auth:
  keycloak:
    issuer: https://sso.example.com/realms/cerebra
    redirectUrl: https://cerebra.example.com/auth/keycloak/callback
  gitlab:
    issuer: https://gitlab.example.com
    redirectUrl: https://cerebra.example.com/auth/gitlab/callback
`
	t.Setenv("CEREBRA_AUTH_DEX_CLIENT_ID", "")
	t.Setenv("CEREBRA_AUTH_DEX_CLIENT_SECRET", "")
	t.Setenv("CEREBRA_AUTH_BASIC_USERS", "")
	t.Setenv("CEREBRA_HOSTS", "")
	t.Setenv("CEREBRA_AUTH_SESSION_SECRET", "example-session-secret-for-tests")
	t.Setenv("CEREBRA_AUTH_KEYCLOAK_CLIENT_ID", "keycloak-client")
	t.Setenv("CEREBRA_AUTH_KEYCLOAK_CLIENT_SECRET", "keycloak-secret")
	t.Setenv("CEREBRA_AUTH_GITLAB_CLIENT_ID", "gitlab-client")
	t.Setenv("CEREBRA_AUTH_GITLAB_CLIENT_SECRET", "gitlab-secret")

	path := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(path, []byte(yaml), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name, issuer string
		provider     *OIDCConfig
	}{
		{"keycloak", "https://sso.example.com/realms/cerebra", cfg.Auth.Keycloak},
		{"gitlab", "https://gitlab.example.com", cfg.Auth.GitLab},
	} {
		p := tt.provider
		if p == nil || p.Issuer != tt.issuer || p.RedirectURL != "https://cerebra.example.com/auth/"+tt.name+"/callback" ||
			p.ClientID != tt.name+"-client" || p.ClientSecret != tt.name+"-secret" {
			t.Errorf("%s should combine its YAML issuer and callback with its own environment credentials", tt.name)
		}
	}
	for _, tt := range []struct{ name, secretEnv string }{
		{"keycloak", "CEREBRA_AUTH_KEYCLOAK_CLIENT_SECRET"},
		{"gitlab", "CEREBRA_AUTH_GITLAB_CLIENT_SECRET"},
	} {
		t.Run(tt.name+" missing secret", func(t *testing.T) {
			t.Setenv(tt.secretEnv, "")
			if _, err := Load(path); err == nil || !strings.Contains(err.Error(), "auth."+tt.name+":") {
				t.Errorf("Load() error = %v, want the incomplete %s configuration to be rejected", err, tt.name)
			}
		})
	}
}

func TestValidateAuth(t *testing.T) {
	cases := []struct {
		name    string
		auth    AuthConfig
		wantErr bool
	}{
		{"no sign-in methods", AuthConfig{}, true},
		{
			"basic missing session secret",
			AuthConfig{BasicUsers: []BasicUser{
				{Username: "admin", PasswordHash: "hash"},
			}},
			true,
		},
		{
			"basic valid",
			AuthConfig{

				BasicUsers: []BasicUser{
					{Username: "admin", PasswordHash: "hash"},
				},
				Session: SessionConfig{Secret: "0123456789abcdef"},
			},
			false,
		},

		{"dex missing fields", AuthConfig{Dex: &OIDCConfig{}}, true},
		{
			"dex missing session secret",
			AuthConfig{Dex: &OIDCConfig{
				Issuer: "https://dex", ClientID: "c", ClientSecret: "s", RedirectURL: "https://r",
			}},
			true,
		},
		{
			"dex valid",
			AuthConfig{

				Dex: &OIDCConfig{
					Issuer: "https://dex", ClientID: "c", ClientSecret: "s", RedirectURL: "https://r",
				},
				Session: SessionConfig{Secret: "0123456789abcdef"},
			},
			false,
		},

		{
			"dex chart placeholder secret",
			AuthConfig{

				Dex: &OIDCConfig{
					Issuer: "https://dex", ClientID: "c", ClientSecret: "s", RedirectURL: "https://r",
				},
				Session: SessionConfig{Secret: "changeme-generate-with-openssl-rand-base64-32"},
			},
			true,
		},
		{
			"basic example placeholder secret",
			AuthConfig{

				BasicUsers: []BasicUser{
					{Username: "admin", PasswordHash: "hash"},
				},
				Session: SessionConfig{Secret: "ChangeMe-32-bytes-random"},
			},
			true,
		},
		{
			"max lifetime shorter than ttl",
			AuthConfig{

				Dex: &OIDCConfig{
					Issuer: "https://dex", ClientID: "c", ClientSecret: "s", RedirectURL: "https://r",
				},
				Session: SessionConfig{Secret: "0123456789abcdef", TTLMinutes: 60, MaxLifetimeMinutes: 30},
			},
			true,
		},
		{
			"both methods configured",
			AuthConfig{
				BasicUsers: []BasicUser{{Username: "ops", PasswordHash: "fixture"}},
				Dex:        &OIDCConfig{Issuer: "https://dex", ClientID: "c", ClientSecret: "s", RedirectURL: "https://r"},
				Session:    SessionConfig{Secret: "0123456789abcdef"},
			},
			false,
		},
		{
			"Basic and an empty Dex block",
			AuthConfig{BasicUsers: []BasicUser{{Username: "ops", PasswordHash: "fixture"}}, Dex: &OIDCConfig{}, Session: SessionConfig{Secret: "0123456789abcdef"}},
			false,
		},
		{
			"Basic and a partial Dex block",
			AuthConfig{BasicUsers: []BasicUser{{Username: "ops", PasswordHash: "fixture"}}, Dex: &OIDCConfig{Issuer: "https://dex"}, Session: SessionConfig{Secret: "0123456789abcdef"}},
			true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			// Load resolves roles before validating; mirror that here.
			roles, err := BuildRoles(tc.auth.CustomRoles)
			if err != nil {
				t.Fatalf("buildRoles: %v", err)
			}
			auth := tc.auth
			auth.Roles = roles

			if err := validateAuth(auth); (err != nil) != tc.wantErr {
				t.Fatalf("validateAuth() error = %v, wantErr %v", err, tc.wantErr)
			}
		})
	}
}

func TestLoadMetricsEnabled(t *testing.T) {
	t.Setenv("CEREBRA_AUTH_SESSION_SECRET", "test-session-secret")
	t.Setenv("CEREBRA_AUTH_BASIC_USERS", `[{"username":"admin","passwordHash":"fixture"}]`)
	t.Setenv("CEREBRA_HOSTS", "")
	path := filepath.Join(t.TempDir(), "config.yaml")
	for _, tc := range []struct {
		yaml    string
		enabled bool
	}{
		{"healthPort: 8090", true},
		{"metrics: {}", true},
		{"metrics: {enabled: true}", true},
		{"metrics: {enabled: false}", false},
	} {
		if err := os.WriteFile(path, []byte(tc.yaml), 0600); err != nil {
			t.Fatal(err)
		}
		cfg, err := Load(path)
		if err != nil {
			t.Fatal(err)
		}
		if cfg.Metrics.Enabled != tc.enabled {
			t.Errorf("%s: metrics.enabled = %t, want %t", tc.yaml, cfg.Metrics.Enabled, tc.enabled)
		}
	}
}

func TestLoadDefaultsAddrAndHealthAddr(t *testing.T) {
	// Local credentials can come from the environment.
	// the sensitive fields validateAuth also requires are supplied via env,
	// the way a real Kubernetes deployment would.
	path := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(path, []byte("auth:\n\n"), 0o600); err != nil {
		t.Fatalf("writing temp config: %v", err)
	}
	t.Setenv("CEREBRA_AUTH_SESSION_SECRET", "a-session-secret-at-least-16-bytes")
	t.Setenv("CEREBRA_AUTH_BASIC_USERS", `[{"username":"admin","passwordHash":"h"}]`)

	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Host != defaultHost {
		t.Errorf("Host = %q, want %q", cfg.Host, defaultHost)
	}
	if cfg.Port != defaultPort {
		t.Errorf("Port = %d, want %d", cfg.Port, defaultPort)
	}
	if cfg.HealthPort != defaultHealthPort {
		t.Errorf("HealthPort = %d, want %d", cfg.HealthPort, defaultHealthPort)
	}
}

func TestAddrJoinsHostAndPort(t *testing.T) {
	cfg := &Config{Port: 5173, HealthPort: 8081}
	if got, want := cfg.Addr(), ":5173"; got != want {
		t.Errorf("Addr() = %q, want %q", got, want)
	}
	if got, want := cfg.HealthAddr(), ":8081"; got != want {
		t.Errorf("HealthAddr() = %q, want %q", got, want)
	}

	cfg.Host = "0.0.0.0"
	if got, want := cfg.Addr(), "0.0.0.0:5173"; got != want {
		t.Errorf("Addr() = %q, want %q", got, want)
	}
}

func TestBuiltinRoles(t *testing.T) {
	roles, err := BuildRoles(nil)
	if err != nil {
		t.Fatalf("buildRoles: %v", err)
	}

	if !roles.Has(RoleViewer, PermClusterRead) || !roles.Has(RoleViewer, PermIndexTemplateRead) ||
		!roles.Has(RoleViewer, PermSnapshotRead) {
		t.Error("viewer should be able to read the cluster, templates and snapshots")
	}
	for _, perm := range []Permission{PermIndexWrite, PermIndexDelete, PermShardRelocate, PermClusterSettingsWrite} {
		if roles.Has(RoleViewer, perm) {
			t.Errorf("viewer should not hold %q", perm)
		}
	}
	for _, perm := range AllPermissions {
		if !roles.Has(RoleAdmin, perm) {
			t.Errorf("admin should hold %q", perm)
		}
	}
}

func TestBuildRolesCustom(t *testing.T) {
	roles, err := BuildRoles(map[string][]Permission{
		"snapshot-operator": {PermClusterRead, PermSnapshotRead, PermSnapshotWrite},
		// Redefining a built-in replaces what it grants.
		RoleViewer: {PermClusterRead},
	})
	if err != nil {
		t.Fatalf("buildRoles: %v", err)
	}

	if !roles.Has("snapshot-operator", PermSnapshotWrite) {
		t.Error("custom role should hold the permissions it declares")
	}
	if roles.Has("snapshot-operator", PermSnapshotDelete) {
		t.Error("custom role should not hold undeclared permissions")
	}
	if roles.Has(RoleViewer, PermSnapshotRead) {
		t.Error("redefining viewer should replace its permissions, not add to them")
	}
	if !roles.Has(RoleAdmin, PermIndexDelete) {
		t.Error("admin should keep its built-in permissions when not redefined")
	}
	if roles.Known("nonexistent") {
		t.Error("undeclared role should be unknown")
	}
	if roles.Has("nonexistent", PermClusterRead) {
		t.Error("unknown role should grant nothing")
	}
}

func TestBuildRolesRejectsUnknownPermission(t *testing.T) {
	if _, err := BuildRoles(map[string][]Permission{"bad": {"index:destroy-everything"}}); err == nil {
		t.Error("buildRoles should reject an unknown permission")
	}
}

func TestRolesPermissionsOrdering(t *testing.T) {
	roles, err := BuildRoles(map[string][]Permission{
		"mixed": {PermSnapshotDelete, PermClusterRead, PermIndexWrite},
	})
	if err != nil {
		t.Fatalf("buildRoles: %v", err)
	}
	got := roles.Permissions("mixed")
	want := []Permission{PermClusterRead, PermIndexWrite, PermSnapshotDelete}
	if len(got) != len(want) {
		t.Fatalf("Permissions() = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("Permissions() = %v, want %v (AllPermissions order)", got, want)
		}
	}
}

func TestLoadThresholdDefaultsAndOverride(t *testing.T) {
	t.Setenv("CEREBRA_AUTH_SESSION_SECRET", "a-session-secret-at-least-16-bytes")
	t.Setenv("CEREBRA_AUTH_BASIC_USERS", `[{"username":"admin","passwordHash":"h"}]`)
	write := func(body string) string {
		path := filepath.Join(t.TempDir(), "config.yaml")
		if err := os.WriteFile(path, []byte("auth:\n\n"+body), 0o600); err != nil {
			t.Fatalf("writing temp config: %v", err)
		}
		return path
	}

	cfg, err := Load(write(""))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.LoadWarnPercent != 70 || cfg.LoadDangerPercent != 100 {
		t.Errorf("load thresholds = %v/%v, want 70/100", cfg.LoadWarnPercent, cfg.LoadDangerPercent)
	}
	if cfg.HeapWarnPercent != 70 || cfg.HeapDangerPercent != 85 || cfg.CPUWarnPercent != 70 || cfg.CPUDangerPercent != 85 {
		t.Errorf("heap/cpu defaults changed: %+v", cfg)
	}

	cfg, err = Load(write("loadWarnPercent: 50\nloadDangerPercent: 90\n"))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.LoadWarnPercent != 50 || cfg.LoadDangerPercent != 90 {
		t.Errorf("load thresholds = %v/%v, want 50/90", cfg.LoadWarnPercent, cfg.LoadDangerPercent)
	}
}

func TestHostRequestTimeout(t *testing.T) {
	t.Setenv("CEREBRA_AUTH_SESSION_SECRET", "test-session-secret")
	t.Setenv("CEREBRA_AUTH_BASIC_USERS", `[{"username":"admin","passwordHash":"fixture"}]`)
	t.Setenv("CEREBRA_HOSTS", "demo=https://replacement,other=http://other")
	path := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(path, []byte("hosts: [{name: demo, requestTimeoutSeconds: 0.5}]"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(path); err == nil || !strings.Contains(err.Error(), "requestTimeoutSeconds") {
		t.Fatalf("fractional timeout: %v", err)
	}
	for _, seconds := range []int64{-1, 0, 120, math.MaxInt64} {
		data := fmt.Sprintf("hosts: [{name: demo, requestTimeoutSeconds: %d}]", seconds)
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		cfg, err := Load(path)
		if seconds < 0 || seconds == math.MaxInt64 {
			if err == nil || !strings.Contains(err.Error(), "hosts[0].requestTimeoutSeconds") {
				t.Fatalf("invalid timeout %d: %v", seconds, err)
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		want := 30 * time.Second
		if seconds != 0 {
			want = time.Duration(seconds) * time.Second
		}
		for i, expected := range []time.Duration{want, 30 * time.Second} {
			if got, err := cfg.Hosts[i].RequestTimeout(); err != nil || got != expected {
				t.Fatalf("hosts[%d] timeout = %s, %v, want %s", i, got, err, expected)
			}
		}
	}
}

func TestResponseLimits(t *testing.T) {
	t.Setenv("CEREBRA_AUTH_SESSION_SECRET", "test-session-secret")
	t.Setenv("CEREBRA_AUTH_BASIC_USERS", `[{"username":"admin","passwordHash":"fixture"}]`)
	t.Setenv("CEREBRA_HOSTS", "demo=https://example.test")
	path := filepath.Join(t.TempDir(), "config.yaml")
	for _, size := range []int64{-1, 0, 3, math.MaxInt64} {
		data := fmt.Sprintf("hosts: [{name: demo, responseLimits: {defaultMiB: %d, snapshotsMiB: 48}}]", size)
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		cfg, err := Load(path)
		if size < 0 || size == math.MaxInt64 {
			if err == nil || !strings.Contains(err.Error(), "responseLimits") {
				t.Fatalf("invalid size %d: %v", size, err)
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		limits, err := cfg.Hosts[0].ResponseLimits.WithDefaults()
		want := ResponseLimits{DefaultMiB: 16, ShardsMiB: 16, SnapshotsMiB: 48}
		if size > 0 {
			want.DefaultMiB = size
		}
		if err != nil || limits != want {
			t.Errorf("size=%d: limits %+v (%v)", size, limits, err)
		}
	}
}
