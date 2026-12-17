//go:build compose

package httpapi

import (
	"os"
	"testing"

	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
)

func composeHost(t *testing.T) config.Host {
	t.Helper()
	if os.Getenv("CEREBRA_STORAGE_COMPOSE_TEST") != "1" {
		t.Skip("requires the local Compose network and credentials")
	}
	return config.Host{
		Name: "test", URL: "https://opensearch:9200", CACertFile: "/etc/cerebra/ca/root-ca.pem",
		ClientCertFile: os.Getenv("CEREBRA_STORAGE_CLIENT_CERT"), ClientKeyFile: os.Getenv("CEREBRA_STORAGE_CLIENT_KEY"),
		Auth: &config.HostAuth{Username: os.Getenv("CEREBRA_STORAGE_USER"), Password: os.Getenv("CEREBRA_STORAGE_PASSWORD")},
	}
}

func composeRegistry(t *testing.T) *elastic.Registry {
	t.Helper()
	reg, err := elastic.NewRegistry([]config.Host{composeHost(t)})
	if err != nil {
		t.Fatal(err)
	}
	return reg
}

func TestComposeOptionalClientTLS(t *testing.T) {
	host := composeHost(t)
	if host.ClientCertFile == "" {
		t.Skip("requires the disposable mTLS cluster")
	}
	host.URL = "https://opensearch-3:9200"
	host.Name = "with-cert"
	basic := host
	basic.Name = "without-cert"
	basic.ClientCertFile, basic.ClientKeyFile = "", ""
	reg, err := elastic.NewRegistry([]config.Host{host, basic})
	if err != nil {
		t.Fatal(err)
	}
	for _, h := range reg.Hosts() {
		t.Run(h.Name, func(t *testing.T) {
			client, err := reg.Get(h.Name)
			if err != nil {
				t.Fatal(err)
			}
			resp, err := client.ClusterHealth(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			if !resp.OK() {
				t.Fatalf("OPTIONAL cluster health: HTTP %d", resp.Status)
			}
		})
	}
}
