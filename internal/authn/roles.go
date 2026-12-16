package authn

import "github.com/flant/cerebra/internal/config"

// rolePolicy resolves assignments from the current configuration. The cookie
// carries the verified identity, so changing a mapping takes effect on restart.
type rolePolicy struct {
	issuers    map[authMethod]string
	roles      config.Roles
	basicUsers map[string]bool
	hosts      []config.Host
}

func newRolePolicy(auth config.AuthConfig, hosts []config.Host) rolePolicy {
	p := rolePolicy{
		issuers:    make(map[authMethod]string),
		roles:      auth.Roles,
		basicUsers: make(map[string]bool, len(auth.BasicUsers)),
		hosts:      hosts,
	}
	for _, user := range auth.BasicUsers {
		p.basicUsers[user.Username] = true
	}
	for _, provider := range configuredOIDCProviders(auth) {
		p.issuers[provider.method] = provider.config.Issuer
	}
	return p
}

func (p rolePolicy) resolve(claims sessionClaims) (Principal, bool) {
	if claims.Username == "" {
		return Principal{}, false
	}
	switch claims.Method {
	case methodBasic:
		if !p.basicUsers[claims.Username] {
			return Principal{}, false
		}
	default:
		issuer, enabled := p.issuers[claims.Method]
		if !enabled || claims.Issuer != issuer {
			return Principal{}, false
		}
	}

	principal := Principal{
		Username:  claims.Username,
		roles:     p.roles,
		hostRoles: make(map[string]string, len(p.hosts)),
	}
	for _, host := range p.hosts {
		var role string
		switch claims.Method {
		case methodBasic:
			role = host.RoleMapping.BasicUsers[claims.Username]
		case methodDex:
			role, _ = roleForGroups(claims.Groups, host.RoleMapping.DexGroups, p.roles)
		case methodKeycloak:
			role, _ = roleForGroups(claims.Groups, host.RoleMapping.KeycloakGroups, p.roles)
		case methodGitLab:
			role, _ = roleForGroups(claims.Groups, host.RoleMapping.GitLabGroups, p.roles)
		}
		if p.roles.Known(role) {
			principal.hostRoles[host.Name] = role
		}
	}
	return principal, len(principal.hostRoles) > 0
}
