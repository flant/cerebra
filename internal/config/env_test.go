package config

import "testing"

func TestApplyEnvOverrides(t *testing.T) {
	t.Run("listen host", func(t *testing.T) {
		t.Setenv("CEREBRA_LISTEN_HOST", "127.0.0.1")
		cfg := &Config{}
		if err := applyEnvOverrides(cfg); err != nil {
			t.Fatalf("applyEnvOverrides: %v", err)
		}
		if cfg.Host != "127.0.0.1" {
			t.Errorf("Host = %q, want %q", cfg.Host, "127.0.0.1")
		}
	})

	t.Run("hosts replaced then per-host auth applied by index", func(t *testing.T) {
		t.Setenv("CEREBRA_HOSTS", "prod=https://prod:9200,staging=https://staging:9200")
		t.Setenv("CEREBRA_HOST_0_AUTH_USER", "elastic")
		t.Setenv("CEREBRA_HOST_0_AUTH_PASS", "s3cret")
		cfg := &Config{}
		if err := applyEnvOverrides(cfg); err != nil {
			t.Fatalf("applyEnvOverrides: %v", err)
		}
		if len(cfg.Hosts) != 2 || cfg.Hosts[0].Name != "prod" || cfg.Hosts[1].Name != "staging" {
			t.Fatalf("Hosts = %+v", cfg.Hosts)
		}
		if cfg.Hosts[0].Auth == nil || cfg.Hosts[0].Auth.Username != "elastic" || cfg.Hosts[0].Auth.Password != "s3cret" {
			t.Errorf("Hosts[0].Auth = %+v, want elastic/s3cret", cfg.Hosts[0].Auth)
		}
		if cfg.Hosts[1].Auth != nil {
			t.Errorf("Hosts[1].Auth = %+v, want nil", cfg.Hosts[1].Auth)
		}
	})

	t.Run("per-host auth applies to hosts already loaded from YAML", func(t *testing.T) {
		// No CEREBRA_HOSTS here: the host list comes from a mounted
		// ConfigMap, and only the credential is meant to come from env/Secret.
		t.Setenv("CEREBRA_HOST_0_AUTH_USER", "elastic")
		t.Setenv("CEREBRA_HOST_0_AUTH_PASS", "s3cret")
		cfg := &Config{Hosts: []Host{{Name: "prod", URL: "https://prod:9200"}}}
		if err := applyEnvOverrides(cfg); err != nil {
			t.Fatalf("applyEnvOverrides: %v", err)
		}
		if cfg.Hosts[0].Auth == nil || cfg.Hosts[0].Auth.Username != "elastic" {
			t.Errorf("Hosts[0].Auth = %+v, want elastic/s3cret", cfg.Hosts[0].Auth)
		}
	})

	t.Run("basic users replaced from JSON", func(t *testing.T) {
		t.Setenv("CEREBRA_AUTH_BASIC_USERS", `[{"username":"admin","passwordHash":"h1"},{"username":"ro","passwordHash":"h2"}]`)
		cfg := &Config{Auth: AuthConfig{BasicUsers: []BasicUser{{Username: "stale", PasswordHash: "x"}}}}
		if err := applyEnvOverrides(cfg); err != nil {
			t.Fatalf("applyEnvOverrides: %v", err)
		}
		if len(cfg.Auth.BasicUsers) != 2 {
			t.Fatalf("BasicUsers = %+v", cfg.Auth.BasicUsers)
		}
		if cfg.Auth.BasicUsers[0].Username != "admin" || cfg.Auth.BasicUsers[0].PasswordHash != "h1" {
			t.Errorf("BasicUsers[0] = %+v", cfg.Auth.BasicUsers[0])
		}
	})

	t.Run("basic users rejects invalid JSON", func(t *testing.T) {
		t.Setenv("CEREBRA_AUTH_BASIC_USERS", `not json`)
		cfg := &Config{}
		if err := applyEnvOverrides(cfg); err == nil {
			t.Error("applyEnvOverrides() error = nil, want an error for invalid JSON")
		}
	})

	t.Run("session secret", func(t *testing.T) {
		t.Setenv("CEREBRA_AUTH_SESSION_SECRET", "topsecret")
		cfg := &Config{}
		if err := applyEnvOverrides(cfg); err != nil {
			t.Fatalf("applyEnvOverrides: %v", err)
		}
		if cfg.Auth.Session.Secret != "topsecret" {
			t.Errorf("Session.Secret = %q, want %q", cfg.Auth.Session.Secret, "topsecret")
		}
	})

	t.Run("dex client id and secret create auth.dex when absent", func(t *testing.T) {
		t.Setenv("CEREBRA_AUTH_DEX_CLIENT_ID", "my-client")
		t.Setenv("CEREBRA_AUTH_DEX_CLIENT_SECRET", "my-secret")
		cfg := &Config{} // no auth.dex: block in YAML at all
		if err := applyEnvOverrides(cfg); err != nil {
			t.Fatalf("applyEnvOverrides: %v", err)
		}
		if cfg.Auth.Dex == nil {
			t.Fatal("Auth.Dex = nil, want it created from env")
		}
		if cfg.Auth.Dex.ClientID != "my-client" || cfg.Auth.Dex.ClientSecret != "my-secret" {
			t.Errorf("Auth.Dex = %+v", cfg.Auth.Dex)
		}
	})

	t.Run("dex client id and secret override existing auth.dex fields", func(t *testing.T) {
		t.Setenv("CEREBRA_AUTH_DEX_CLIENT_ID", "new-client")
		t.Setenv("CEREBRA_AUTH_DEX_CLIENT_SECRET", "new-secret")
		cfg := &Config{Auth: AuthConfig{Dex: &OIDCConfig{
			Issuer: "https://dex", ClientID: "old-client", ClientSecret: "old-secret", RedirectURL: "https://r",
		}}}
		if err := applyEnvOverrides(cfg); err != nil {
			t.Fatalf("applyEnvOverrides: %v", err)
		}
		if cfg.Auth.Dex.ClientID != "new-client" || cfg.Auth.Dex.ClientSecret != "new-secret" {
			t.Errorf("Auth.Dex = %+v", cfg.Auth.Dex)
		}
		// Non-sensitive fields loaded from YAML must survive the override.
		if cfg.Auth.Dex.Issuer != "https://dex" || cfg.Auth.Dex.RedirectURL != "https://r" {
			t.Errorf("Auth.Dex lost YAML-loaded fields: %+v", cfg.Auth.Dex)
		}
	})
}
