package elastic

import (
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/flant/cerebra/internal/config"
)

func TestRestoreDiscoveryColumns(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if r.URL.Path != "/_cat/recovery" || q.Get("active_only") != "true" || q.Get("format") != "json" || q.Get("h") != "index,type" {
			t.Errorf("unexpected discovery request: %s", r.URL)
		}
		_, _ = io.WriteString(w, "[]")
	}))
	defer server.Close()
	client, err := New(config.Host{URL: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.CatRecoveryAll(t.Context()); err != nil {
		t.Fatal(err)
	}
}

func TestClientDistinguishesClusterAuthenticationFailure(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/forbidden" {
			http.Error(w, "permission denied", http.StatusForbidden)
			return
		}
		http.Error(w, "private cluster response", http.StatusUnauthorized)
	}))
	defer server.Close()
	client, err := New(config.Host{URL: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	resp, err := client.Get(t.Context(), "/unauthorized")
	if resp != nil || err == nil || err.Error() != "cluster rejected Cerebra service credentials" {
		t.Errorf("cluster 401 should be a sanitized upstream error, got %+v, %v", resp, err)
	}
	resp, err = client.Get(t.Context(), "/forbidden")
	if err != nil || resp.Status != http.StatusForbidden {
		t.Errorf("cluster 403 should retain its status, got %+v, %v", resp, err)
	}
}

func TestClusterResponseBounds(t *testing.T) {
	const mib = 1 << 20
	body := strings.Repeat("x", mib+1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/exact":
			_, _ = io.WriteString(w, body[:mib])
			return
		case "/gzip":
			w.Header().Set("Content-Encoding", "gzip")
			z := gzip.NewWriter(w)
			_, _ = io.WriteString(z, body)
			_ = z.Close()
			return
		case "/declared":
			w.Header().Set("Content-Length", strconv.Itoa(mib+1))
			w.WriteHeader(200)
			return
		case "/error":
			w.WriteHeader(503)
		}
		w.(http.Flusher).Flush()
		_, _ = io.WriteString(w, body)
	}))
	defer server.Close()
	c, err := New(config.Host{URL: server.URL, ResponseLimits: config.ResponseLimits{DefaultMiB: 1, ShardsMiB: 2, SnapshotsMiB: 3}})
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"declared", "chunked", "gzip", "error", "_snapshot_other", "_cat/shards-other"} {
		if resp, err := c.Get(t.Context(), path+"?token=redact"); resp != nil || !errors.Is(err, ErrResponseTooLarge) || strings.Contains(err.Error(), "redact") {
			t.Errorf("%s unexpected response or error: %v", path, err)
		}
	}
	for path, size := range map[string]int{"exact": mib, "/_cat/shards?format=json": mib + 1, "_snapshot/repo/_all": mib + 1} {
		resp, err := c.Get(t.Context(), path)
		if err != nil || len(resp.Body) != size {
			t.Errorf("%s unexpected error or length: %v", path, err)
		}
	}
}

func TestSnapshotMetadataRejectsOversizedReply(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"snapshots":[{"snapshot":"nightly","uuid":"abc","state":"SUCCESS","indices":["logs"]}]}`)
		_, _ = io.WriteString(w, strings.Repeat(" ", 1<<20))
	}))
	defer server.Close()
	client, err := New(config.Host{URL: server.URL, ResponseLimits: config.ResponseLimits{SnapshotsMiB: 1}})
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := client.SnapshotMetadata(t.Context(), "backup", "nightly")
	if !errors.Is(err, ErrResponseTooLarge) || snapshot.UUID != "" {
		t.Fatalf("oversized metadata must not verify a backup, got %+v, %v", snapshot, err)
	}
}

func TestStreamedShardsRejectInvalidOrOversizedArrays(t *testing.T) {
	for name, data := range map[string]string{
		"truncated": `[{"index":"logs"}`, "extra": `[] []`, "notArray": `{}`,
		"limit": `[]` + strings.Repeat(" ", 1<<20),
	} {
		t.Run(name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.(http.Flusher).Flush(); _, _ = io.WriteString(w, data) }))
			defer srv.Close()
			c, err := New(config.Host{URL: srv.URL, ResponseLimits: config.ResponseLimits{ShardsMiB: 1}})
			if err != nil {
				t.Fatal(err)
			}
			result, err := c.readOverviewShards(t.Context())
			if err == nil || len(result.rows) != 0 || (name == "limit" && !errors.Is(err, ErrResponseTooLarge)) {
				t.Fatalf("unexpected partial shards: %d, err=%v", len(result.rows), err)
			}
		})
	}
}

func TestUpstreamMetricLabels(t *testing.T) {
	for path, want := range map[string]string{
		"/_cat/shards?index=private": "_cat",
		"_snapshot/private/secret":   "_snapshot",
		"/.cerebra/_doc/private":     "storage",
		"private-index/_settings":    "other",
		"/_cluster-other?arg=token":  "other",
	} {
		if got := operationFamily(path); got != want {
			t.Errorf("%s: got %s", path, got)
		}
	}
	for _, tc := range []struct {
		status int
		err    error
		want   string
	}{
		{0, context.DeadlineExceeded, "timeout"},
		{0, context.Canceled, "canceled"},
		{0, errClusterAuth, "4xx"},
		{0, ErrResponseTooLarge, "oversized"},
		{503, errors.New("shard lookup failed"), "5xx"},
		{200, errors.New("invalid data"), "error"},
		{200, nil, "2xx"},
	} {
		if got := upstreamResult(tc.status, tc.err); got != tc.want {
			t.Errorf("%d: got %s, want %s", tc.status, got, tc.want)
		}
	}
}

func writeTestPEM(t *testing.T, kind string, data []byte) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "test.pem")
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: data}), 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestBackendMutualTLS(t *testing.T) {
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		Subject: pkix.Name{CommonName: "cerebra"}, SerialNumber: big.NewInt(1),
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, pub, key)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	clients := x509.NewCertPool()
	clients.AddCert(cert)
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !r.TLS.PeerCertificates[0].Equal(cert) {
			t.Error("unexpected client certificate")
		}
		if r.URL.Path == "/basic" {
			if user, pass, ok := r.BasicAuth(); !ok || user != "service" || pass != "fixture" {
				t.Error("missing backend service credentials")
			}
		} else if r.Header.Get("Authorization") != "" {
			t.Error("unexpected Authorization header")
		}
	}))
	server.TLS = &tls.Config{ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: clients}
	server.StartTLS()
	defer server.Close()

	serverCA := writeTestPEM(t, "CERTIFICATE", server.Certificate().Raw)
	host := config.Host{
		Name: "search", URL: server.URL, CACertFile: serverCA,
		ClientCertFile: writeTestPEM(t, "CERTIFICATE", der),
		ClientKeyFile:  writeTestPEM(t, "PRIVATE KEY", keyDER),
	}
	connect := func(h config.Host, path string) error {
		t.Helper()
		c, err := New(h)
		if err != nil {
			t.Fatal(err)
		}
		defer c.http.CloseIdleConnections()
		_, err = c.Get(t.Context(), path)
		return err
	}
	if err := connect(host, "cert"); err != nil {
		t.Fatal(err)
	}
	host.Auth = &config.HostAuth{Username: "service", Password: "fixture"}
	if err := connect(host, "basic"); err != nil {
		t.Fatal(err)
	}
	other := host
	other.ClientCertFile, other.ClientKeyFile = "", ""
	if err := connect(other, "basic"); err == nil {
		t.Fatal("Basic Auth alone passed mutual TLS")
	}
	host.CACertFile = ""
	if err := connect(host, "basic"); err == nil {
		t.Fatal("client certificate bypassed server verification")
	}
	host.SkipTLSVerify = true
	if err := connect(host, "basic"); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{filepath.Join(t.TempDir(), "missing"), host.ClientCertFile} {
		bad := host
		bad.ClientKeyFile = file
		if _, err := New(bad); err == nil || !strings.Contains(err.Error(), "search") {
			t.Fatalf("invalid client key %q: %v", file, err)
		}
	}
	host.ClientCertFile = serverCA
	if _, err := New(host); err == nil {
		t.Fatal("accepted a certificate with an unrelated private key")
	}
}

func TestBackendTrustCredentialsAndTimeout(t *testing.T) {
	// Only the configured backend account may cross this boundary.
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/authenticated":
			user, pass, ok := r.BasicAuth()
			if !ok || user != "service" || pass != "fixture" {
				t.Error("wrong service credentials")
			}
		case "/anonymous":
			if r.Header.Get("Authorization") != "" {
				t.Error("authorization header without credentials")
			}
		default:
			t.Errorf("unexpected request %s", r.URL)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()
	path := writeTestPEM(t, "CERTIFICATE", upstream.Certificate().Raw)
	host := config.Host{URL: upstream.URL, CACertFile: path}
	for _, route := range []string{"anonymous", "authenticated"} {
		if route == "authenticated" {
			host.Auth = &config.HostAuth{Username: "service", Password: "fixture"}
		}
		c, err := New(host)
		if err != nil {
			t.Fatal(err)
		}
		if c.http.Timeout != 30*time.Second {
			t.Errorf("cluster timeout %s", c.http.Timeout)
		}
		if resp, err := c.Get(t.Context(), route); err != nil || !resp.OK() {
			t.Fatalf("%s: %v", route, err)
		}
	}
}
