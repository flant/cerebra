// Package authn authenticates cerebra's own end users (separate from
// internal/elastic's outbound auth to the Elasticsearch/OpenSearch backend)
// and attaches the result to the request context for internal/httpapi's
// per-route authorization checks.
package authn

import (
	"context"

	"github.com/flant/cerebra/internal/config"
)

// Principal identifies an authenticated caller and what their role permits.
type Principal struct {
	Username  string
	Role      string
	roles     config.Roles
	hostRoles map[string]string
}

// NewPrincipal builds a Principal with one role in the configured role table.
func NewPrincipal(username, role string, roles config.Roles) Principal {
	return Principal{Username: username, Role: role, roles: roles}
}

// ForHost returns the principal with the role assigned to this cluster.
func (p Principal) ForHost(host string) Principal {
	if p.hostRoles == nil {
		return p
	}
	return NewPrincipal(p.Username, p.hostRoles[host], p.roles)
}

func (p Principal) HasRole() bool {
	return p.roles.Known(p.Role)
}

// Can reports whether the principal holds perm.
func (p Principal) Can(perm config.Permission) bool {
	return p.roles.Has(p.Role, perm)
}

// Permissions lists the principal's permissions in canonical order.
func (p Principal) Permissions() []config.Permission {
	return p.roles.Permissions(p.Role)
}

type principalKey struct{}

// WithPrincipal attaches p to ctx.
func WithPrincipal(ctx context.Context, p Principal) context.Context {
	return context.WithValue(ctx, principalKey{}, p)
}

// FromContext returns the Principal attached to ctx, if present.
func FromContext(ctx context.Context) (Principal, bool) {
	p, ok := ctx.Value(principalKey{}).(Principal)
	return p, ok
}
