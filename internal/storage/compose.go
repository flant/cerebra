//go:build compose

package storage

import (
	"crypto/rand"
	"strings"

	"github.com/flant/cerebra/internal/elastic"
)

// NewComposeStore isolates the live HTTP tests from the running dev cluster's
// documents. Production builds expose only New and its fixed service alias.
func NewComposeStore(c *elastic.Client) (*Store, string) {
	s := New(c)
	s.alias = ".cerebra-test-" + strings.ToLower(rand.Text())
	return s, s.index(s.version)
}
