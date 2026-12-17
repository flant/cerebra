// Package config loads cerebra's configuration from a YAML file with
// environment variable overrides.
package config

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// HostAuth holds basic auth credentials for an Elasticsearch/OpenSearch host.
type HostAuth struct {
	Username string `yaml:"username"`
	Password string `yaml:"password"`
}

// HostRoleMapping assigns Cerebra roles for one cluster.
type HostRoleMapping struct {
	DexGroups      map[string]string `yaml:"dexGroups,omitempty"`
	KeycloakGroups map[string]string `yaml:"keycloakGroups,omitempty"`
	GitLabGroups   map[string]string `yaml:"gitlabGroups,omitempty"`
	BasicUsers     map[string]string `yaml:"basicUsers,omitempty"`
}

// ResponseLimits caps each decompressed cluster reply, in MiB.
// Zero selects a finite default for the corresponding API.
type ResponseLimits struct {
	DefaultMiB   int64 `yaml:"defaultMiB,omitempty"`
	ShardsMiB    int64 `yaml:"shardsMiB,omitempty"`
	SnapshotsMiB int64 `yaml:"snapshotsMiB,omitempty"`
}

func (l ResponseLimits) WithDefaults() (ResponseLimits, error) {
	for _, size := range []int64{l.DefaultMiB, l.ShardsMiB, l.SnapshotsMiB} {
		if size < 0 || size > math.MaxInt64>>20 {
			return ResponseLimits{}, fmt.Errorf("invalid response size in MiB")
		}
	}
	l.DefaultMiB = cmp.Or(l.DefaultMiB, 16)
	l.ShardsMiB = cmp.Or(l.ShardsMiB, 16)
	l.SnapshotsMiB = cmp.Or(l.SnapshotsMiB, 32)
	return l, nil
}

// TimeoutSeconds rejects fractional YAML numbers that yaml.v3 would truncate to integers.
type TimeoutSeconds int64

func (s *TimeoutSeconds) UnmarshalYAML(node *yaml.Node) error {
	if node.ShortTag() != "!!int" {
		return fmt.Errorf("requestTimeoutSeconds must be an integer")
	}
	return node.Decode((*int64)(s))
}

// Host describes a single cluster cerebra can connect to.
type Host struct {
	RequestTimeoutSeconds TimeoutSeconds  `yaml:"requestTimeoutSeconds,omitempty"`
	ResponseLimits        ResponseLimits  `yaml:"responseLimits,omitempty"`
	Name                  string          `yaml:"name"`
	URL                   string          `yaml:"url"`
	Auth                  *HostAuth       `yaml:"auth,omitempty"`
	SkipTLSVerify         bool            `yaml:"skipTlsVerify,omitempty"`
	RoleMapping           HostRoleMapping `yaml:"roleMapping,omitempty"`
	// CACertFile trusts a PEM CA in addition to the system store (e.g. for
	// OpenSearch Security); SkipTLSVerify takes precedence if both are set.
	CACertFile     string `yaml:"caCertFile,omitempty"`
	ClientCertFile string `yaml:"clientCertFile,omitempty"`
	ClientKeyFile  string `yaml:"clientKeyFile,omitempty"`
}

// RequestTimeout reserves room for a cache refresh to spend two request intervals.
func (h Host) RequestTimeout() (time.Duration, error) {
	const maxSeconds = TimeoutSeconds(math.MaxInt64 / (2 * time.Second))
	if h.RequestTimeoutSeconds < 0 || h.RequestTimeoutSeconds > maxSeconds {
		return 0, fmt.Errorf("requestTimeoutSeconds must be between 0 and %d", maxSeconds)
	}
	return time.Duration(cmp.Or(h.RequestTimeoutSeconds, 30)) * time.Second, nil
}

// BasicUser is one local sign-in account.
type BasicUser struct {
	Username     string `yaml:"username" json:"username"`
	PasswordHash string `yaml:"passwordHash" json:"passwordHash"`
}

// OIDCConfig configures login against an OIDC issuer.
type OIDCConfig struct {
	Issuer       string   `yaml:"issuer"`
	ClientID     string   `yaml:"clientId"`
	ClientSecret string   `yaml:"clientSecret"`
	RedirectURL  string   `yaml:"redirectUrl"`
	Scopes       []string `yaml:"scopes,omitempty"`
	// DiscoveryHost (dev-only): routes discovery/token calls here while "iss"
	// validates against Issuer (e.g. when compose's Dex is localhost for the
	// browser but dex:5556 from cerebra). Leave unset in production.
	DiscoveryHost string `yaml:"discoveryHost,omitempty"`
}

// SessionConfig configures the signed session cookie.
type SessionConfig struct {
	// Secret signs/verifies the cookie (HMAC-SHA256); operator-set since
	// cerebra has no datastore to persist a generated one.
	Secret string `yaml:"secret"`
	// TTLMinutes is the idle timeout: activity slides the expiry forward by
	// this much, up to MaxLifetimeMinutes after login.
	TTLMinutes int `yaml:"ttlMinutes"`
	// MaxLifetimeMinutes is the absolute lifetime since login; after it the
	// user goes through login again, which re-checks group membership.
	MaxLifetimeMinutes int `yaml:"maxLifetimeMinutes,omitempty"`
	// CookieSecure sets the cookie's Secure flag (default true); set false
	// only for plain-HTTP dev/test.
	CookieSecure *bool `yaml:"cookieSecure,omitempty"`
}

// AuthConfig is the root of cerebra's user-facing authentication config.
type AuthConfig struct {
	BasicUsers []BasicUser   `yaml:"basicUsers,omitempty"`
	Dex        *OIDCConfig   `yaml:"dex,omitempty"`
	Keycloak   *OIDCConfig   `yaml:"keycloak,omitempty"`
	GitLab     *OIDCConfig   `yaml:"gitlab,omitempty"`
	Session    SessionConfig `yaml:"session,omitempty"`
	// CustomRoles declares role definitions; built-in "viewer"/"admin" exist by
	// default and can be redefined here to replace their grants.
	CustomRoles map[string][]Permission `yaml:"customRoles,omitempty"`

	// Roles is the resolved role table.
	// Populated by Load, not read from YAML.
	Roles Roles `yaml:"-"`
}

// Enabled reports whether any provider settings were supplied.
func (c *OIDCConfig) Enabled() bool {
	return c != nil && (c.Issuer != "" || c.ClientID != "" || c.ClientSecret != "" ||
		c.RedirectURL != "" || c.DiscoveryHost != "" || len(c.Scopes) > 0)
}

// MetricsConfig controls the Prometheus endpoint on the health listener.
type MetricsConfig struct {
	Enabled bool `yaml:"enabled"`
}

// Config is the root configuration for the server.
type Config struct {
	// Host is the interface the main and health listeners bind to.
	Host string `yaml:"host,omitempty"`
	Port int    `yaml:"port"`
	// HealthPort serves unauthenticated probes and optional metrics outside the public ingress.
	HealthPort int           `yaml:"healthPort"`
	Metrics    MetricsConfig `yaml:"metrics,omitempty"`
	Hosts      []Host        `yaml:"hosts"`
	Auth       AuthConfig    `yaml:"auth,omitempty"`

	// Heap/CPU/load thresholds for Overview/Nodes bars (ES/OpenSearch has
	// none). Load is load1m per core, in percent.
	HeapWarnPercent   float64 `yaml:"heapWarnPercent"`
	HeapDangerPercent float64 `yaml:"heapDangerPercent"`
	CPUWarnPercent    float64 `yaml:"cpuWarnPercent"`
	CPUDangerPercent  float64 `yaml:"cpuDangerPercent"`
	LoadWarnPercent   float64 `yaml:"loadWarnPercent"`
	LoadDangerPercent float64 `yaml:"loadDangerPercent"`

	SnapshotCache SnapshotCacheConfig `yaml:"snapshotCache,omitempty"`
}

// Addr is the main listener's address, for http.Server.Addr/net.Listen.
func (c *Config) Addr() string {
	return net.JoinHostPort(c.Host, strconv.Itoa(c.Port))
}

// HealthAddr is the health listener's address, for http.Server.Addr/net.Listen.
func (c *Config) HealthAddr() string {
	return net.JoinHostPort(c.Host, strconv.Itoa(c.HealthPort))
}

// SnapshotCacheConfig controls the background snapshot listing cache, which
// serves both Overview's "backed up" indicator and the Snapshots page.
// Enabled by default; a refresher keeps it current, so both read the cache
// instead of re-listing every repository on every call.
type SnapshotCacheConfig struct {
	Enabled *bool `yaml:"enabled,omitempty"`
	// RefreshIntervalMinutes controls how often snapshots are re-listed (not
	// how often Overview itself is polled).
	RefreshIntervalMinutes int `yaml:"refreshIntervalMinutes,omitempty"`
	// ProgressPollSeconds controls active snapshot checks. The UI polls
	// restore progress separately every two seconds.
	ProgressPollSeconds int `yaml:"progressPollSeconds,omitempty"`
	// RestoreProgressLimit caps how many restoring indices are tracked per
	// restore-progress poll request (default 32, max 256).
	RestoreProgressLimit int `yaml:"restoreProgressLimit,omitempty"`
}

const (
	defaultHost       = "0.0.0.0"
	defaultPort       = 5173
	defaultHealthPort = 8081

	DefaultHeapWarnPercent   = 70.0
	DefaultHeapDangerPercent = 85.0
	DefaultCPUWarnPercent    = 70.0
	DefaultCPUDangerPercent  = 85.0
	DefaultLoadWarnPercent   = 70.0
	DefaultLoadDangerPercent = 100.0

	DefaultSessionTTLMinutes         = 60
	DefaultSessionMaxLifetimeMinutes = 360

	DefaultSnapshotCacheRefreshIntervalMinutes = 5
	DefaultSnapshotProgressPollSeconds         = 15
	DefaultRestoreProgressLimit                = 32
	MaxRestoreProgressLimit                    = 256
)

// Load reads the YAML config at path (if it exists) and then applies
// environment variable overrides on top of it.
func Load(path string) (*Config, error) {
	cfg := &Config{
		Metrics:           MetricsConfig{Enabled: true},
		HeapWarnPercent:   DefaultHeapWarnPercent,
		HeapDangerPercent: DefaultHeapDangerPercent,
		CPUWarnPercent:    DefaultCPUWarnPercent,
		CPUDangerPercent:  DefaultCPUDangerPercent,
		LoadWarnPercent:   DefaultLoadWarnPercent,
		LoadDangerPercent: DefaultLoadDangerPercent,
	}

	if path != "" {
		data, err := os.ReadFile(path)
		if err != nil && !os.IsNotExist(err) {
			return nil, fmt.Errorf("reading config %q: %w", path, err)
		}
		if err == nil {
			decoder := yaml.NewDecoder(bytes.NewReader(data))
			decoder.KnownFields(true)
			if err := decoder.Decode(cfg); err != nil && err != io.EOF {
				return nil, fmt.Errorf("parsing config %q: %w", path, err)
			}
		}
	}

	if err := applyEnvOverrides(cfg); err != nil {
		return nil, err
	}

	cfg.Host = cmp.Or(cfg.Host, defaultHost)
	cfg.Port = cmp.Or(cfg.Port, defaultPort)
	cfg.HealthPort = cmp.Or(cfg.HealthPort, defaultHealthPort)

	session := &cfg.Auth.Session
	session.TTLMinutes = cmp.Or(session.TTLMinutes, DefaultSessionTTLMinutes)
	session.MaxLifetimeMinutes = cmp.Or(session.MaxLifetimeMinutes, DefaultSessionMaxLifetimeMinutes)

	cache := &cfg.SnapshotCache
	if cache.Enabled == nil {
		cache.Enabled = new(true)
	}
	cache.RefreshIntervalMinutes = cmp.Or(cache.RefreshIntervalMinutes, DefaultSnapshotCacheRefreshIntervalMinutes)
	cache.ProgressPollSeconds = cmp.Or(cache.ProgressPollSeconds, DefaultSnapshotProgressPollSeconds)
	cache.RestoreProgressLimit = cmp.Or(cache.RestoreProgressLimit, DefaultRestoreProgressLimit)
	// Both values reach setTimeout in milliseconds, even with caching disabled.
	if cache.RefreshIntervalMinutes < 1 || cache.RefreshIntervalMinutes > math.MaxInt32/60_000 {
		return nil, fmt.Errorf("snapshotCache.refreshIntervalMinutes must be between 1 and %d", math.MaxInt32/60_000)
	}
	if cache.ProgressPollSeconds < 1 || cache.ProgressPollSeconds > math.MaxInt32/1_000 {
		return nil, fmt.Errorf("snapshotCache.progressPollSeconds must be between 1 and %d", math.MaxInt32/1_000)
	}
	if cache.RestoreProgressLimit < 1 || cache.RestoreProgressLimit > MaxRestoreProgressLimit {
		return nil, fmt.Errorf("snapshotCache.restoreProgressLimit must be between 1 and %d", MaxRestoreProgressLimit)
	}

	roles, err := BuildRoles(cfg.Auth.CustomRoles)
	if err != nil {
		return nil, err
	}
	cfg.Auth.Roles = roles

	if err := validateAuth(cfg.Auth); err != nil {
		return nil, err
	}
	if err := validateHosts(cfg.Hosts, cfg.Auth); err != nil {
		return nil, err
	}

	return cfg, nil
}

func validateAuth(auth AuthConfig) error {
	hasSignIn := len(auth.BasicUsers) > 0
	for _, user := range auth.BasicUsers {
		if user.Username == "" || user.PasswordHash == "" {
			return fmt.Errorf("auth.basicUsers: username and passwordHash are required")
		}
	}
	for _, provider := range []struct {
		name string
		cfg  *OIDCConfig
	}{{"dex", auth.Dex}, {"keycloak", auth.Keycloak}, {"gitlab", auth.GitLab}} {
		c := provider.cfg
		if !c.Enabled() {
			continue
		}
		hasSignIn = true
		if c.Issuer == "" || c.ClientID == "" || c.ClientSecret == "" || c.RedirectURL == "" {
			return fmt.Errorf("auth.%s: issuer, clientId, clientSecret and redirectUrl are required", provider.name)
		}
	}
	if !hasSignIn {
		return fmt.Errorf("configure at least one sign-in method: auth.basicUsers, auth.dex, auth.keycloak or auth.gitlab")
	}
	return validateSession(auth.Session)
}

func validateHosts(hosts []Host, auth AuthConfig) error {
	users := make(map[string]bool, len(auth.BasicUsers))
	for _, user := range auth.BasicUsers {
		if users[user.Username] {
			return fmt.Errorf("auth.basicUsers: duplicate username %q", user.Username)
		}
		users[user.Username] = true
	}
	names := make(map[string]bool, len(hosts))
	for i, host := range hosts {
		// /api/hosts exposes this URL to readers. Parse errors and even the
		// name of an unnamed CEREBRA_HOSTS entry can contain credentials.
		u, err := url.Parse(host.URL)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" ||
			u.User != nil || strings.ContainsAny(host.URL, "?# ") || strings.HasSuffix(u.Host, ":") {
			return fmt.Errorf("hosts[%d].url must be an HTTP(S) URL without credentials, query or fragment", i)
		}
		if (host.ClientCertFile == "") != (host.ClientKeyFile == "") {
			return fmt.Errorf("hosts[%d]: clientCertFile and clientKeyFile must be set together", i)
		}
		if host.ClientCertFile != "" && u.Scheme != "https" {
			return fmt.Errorf("hosts[%d]: clientCertFile and clientKeyFile require an HTTPS URL", i)
		}
		if port := u.Port(); port != "" {
			if n, err := strconv.ParseUint(port, 10, 16); err != nil || n == 0 {
				return fmt.Errorf("hosts[%d].url has an invalid port", i)
			}
		}
		if host.Name == "" || names[host.Name] {
			return fmt.Errorf("hosts: empty or duplicate host name %q", host.Name)
		}
		names[host.Name] = true
		if _, err := host.RequestTimeout(); err != nil {
			return fmt.Errorf("hosts[%d].%w", i, err)
		}
		if _, err := host.ResponseLimits.WithDefaults(); err != nil {
			return fmt.Errorf("hosts[%d].responseLimits: %w", i, err)
		}
		for _, mapping := range []struct {
			name  string
			roles map[string]string
		}{
			{"dexGroups", host.RoleMapping.DexGroups},
			{"keycloakGroups", host.RoleMapping.KeycloakGroups},
			{"gitlabGroups", host.RoleMapping.GitLabGroups},
			{"basicUsers", host.RoleMapping.BasicUsers},
		} {
			for subject, role := range mapping.roles {
				if subject == "" || !auth.Roles.Known(role) {
					return fmt.Errorf("hosts[%s].roleMapping.%s: invalid mapping from %q to role %q", host.Name, mapping.name, subject, role)
				}
				if mapping.name == "basicUsers" && len(users) > 0 && !users[subject] {
					return fmt.Errorf("hosts[%s].roleMapping.basicUsers: unknown user %q", host.Name, subject)
				}
			}
		}
	}
	return nil
}

// validateSession rejects secrets anyone can read in this repository: with one
// of them, a session cookie for any user and role can be forged.
func validateSession(session SessionConfig) error {
	if len(session.Secret) < 16 {
		return fmt.Errorf("auth.session.secret is missing or too short (generate one with `openssl rand -base64 32`)")
	}
	if strings.HasPrefix(strings.ToLower(session.Secret), "changeme") {
		return fmt.Errorf("auth.session.secret is the example placeholder; generate one with `openssl rand -base64 32`")
	}
	const maxMinutes = int(math.MaxInt64 / time.Minute)
	if session.TTLMinutes < 0 || session.TTLMinutes > maxMinutes ||
		session.MaxLifetimeMinutes < 0 || session.MaxLifetimeMinutes > maxMinutes {
		return fmt.Errorf("auth.session.ttlMinutes and maxLifetimeMinutes must be between 0 and %d", maxMinutes)
	}
	if session.MaxLifetimeMinutes > 0 && session.MaxLifetimeMinutes < session.TTLMinutes {
		return fmt.Errorf("auth.session.maxLifetimeMinutes (%d) is shorter than ttlMinutes (%d)", session.MaxLifetimeMinutes, session.TTLMinutes)
	}
	return nil
}

// applyEnvOverrides layers environment variables on top of the loaded
// config. For Kubernetes-style deployments: non-sensitive config lives in a
// mounted ConfigMap, sensitive values below come from a Secret as env vars.
//
// CEREBRA_LISTEN_HOST                 overrides the main/health listeners' bind interface.
// CEREBRA_HOSTS                       comma-separated "name=url" pairs that replace the host list.
// CEREBRA_HOST_<N>_AUTH_USER / _PASS  basic auth for the Nth host (0-indexed, in cfg.Hosts order — after CEREBRA_HOSTS, if that's also set).
// CEREBRA_AUTH_BASIC_USERS            JSON array of {"username","passwordHash"} that replaces auth.basicUsers.
// CEREBRA_AUTH_SESSION_SECRET         overrides auth.session.secret.
// CEREBRA_AUTH_{DEX,KEYCLOAK,GITLAB}_CLIENT_ID overrides the provider's clientId.
// CEREBRA_AUTH_{DEX,KEYCLOAK,GITLAB}_CLIENT_SECRET overrides the provider's clientSecret.
func applyEnvOverrides(cfg *Config) error {
	if host := os.Getenv("CEREBRA_LISTEN_HOST"); host != "" {
		cfg.Host = host
	}

	if raw := os.Getenv("CEREBRA_HOSTS"); raw != "" {
		configured := make(map[string]Host, len(cfg.Hosts))
		for _, host := range cfg.Hosts {
			if _, duplicate := configured[host.Name]; duplicate {
				return fmt.Errorf("hosts: duplicate host name %q", host.Name)
			}
			configured[host.Name] = host
		}
		var hosts []Host
		for entry := range strings.SplitSeq(raw, ",") {
			entry = strings.TrimSpace(entry)
			if entry == "" {
				continue
			}
			name, url, ok := strings.Cut(entry, "=")
			if !ok {
				name, url = entry, entry
			}
			name = strings.TrimSpace(name)
			existing := configured[name]
			hosts = append(hosts, Host{
				Name:                  name,
				URL:                   strings.TrimSpace(url),
				RoleMapping:           existing.RoleMapping,
				RequestTimeoutSeconds: existing.RequestTimeoutSeconds,
				ResponseLimits:        existing.ResponseLimits,
			})
		}
		cfg.Hosts = hosts
	}

	for i := range cfg.Hosts {
		prefix := fmt.Sprintf("CEREBRA_HOST_%d_AUTH_", i)
		user, pass := os.Getenv(prefix+"USER"), os.Getenv(prefix+"PASS")
		if user != "" || pass != "" {
			cfg.Hosts[i].Auth = &HostAuth{Username: user, Password: pass}
		}
	}

	if raw := os.Getenv("CEREBRA_AUTH_BASIC_USERS"); raw != "" {
		var users []BasicUser
		decoder := json.NewDecoder(strings.NewReader(raw))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&users); err != nil {
			return fmt.Errorf("parsing CEREBRA_AUTH_BASIC_USERS: %w", err)
		}
		if err := decoder.Decode(new(any)); err != io.EOF {
			return fmt.Errorf("parsing CEREBRA_AUTH_BASIC_USERS: expected one JSON array")
		}
		cfg.Auth.BasicUsers = users
	}

	if secret := os.Getenv("CEREBRA_AUTH_SESSION_SECRET"); secret != "" {
		cfg.Auth.Session.Secret = secret
	}

	overrideOIDCCredentials("CEREBRA_AUTH_DEX_", &cfg.Auth.Dex)
	overrideOIDCCredentials("CEREBRA_AUTH_KEYCLOAK_", &cfg.Auth.Keycloak)
	overrideOIDCCredentials("CEREBRA_AUTH_GITLAB_", &cfg.Auth.GitLab)

	return nil
}

func overrideOIDCCredentials(prefix string, cfg **OIDCConfig) {
	clientID := os.Getenv(prefix + "CLIENT_ID")
	clientSecret := os.Getenv(prefix + "CLIENT_SECRET")
	if clientID == "" && clientSecret == "" {
		return
	}
	if *cfg == nil {
		*cfg = &OIDCConfig{}
	}
	if clientID != "" {
		(*cfg).ClientID = clientID
	}
	if clientSecret != "" {
		(*cfg).ClientSecret = clientSecret
	}
}
