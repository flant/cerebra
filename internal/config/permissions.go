package config

import "fmt"

// Permission is one capability a role may grant. Permissions are grouped by
// the kind of action rather than by endpoint, so a role reads as a sentence
// about what someone may do, not as a list of HTTP routes.
type Permission string

const (
	// PermClusterRead covers the overview, nodes, shard details, allocation
	// explain and anything else that only observes cluster state.
	PermClusterRead Permission = "cluster:read"
	// PermClusterSettingsWrite covers editing cluster settings and retrying
	// failed allocations. Node exclusion uses cluster.routing.allocation.exclude._name
	// (a transient setting), so it's gated here rather than separately.
	PermClusterSettingsWrite Permission = "cluster:settings:write"

	// PermIndexWrite covers non-destructive operations: close, open, refresh,
	// flush, force-merge and clear-cache.
	PermIndexWrite Permission = "index:write"
	// Allocating empty primaries can permanently discard data.
	PermIndexRecover Permission = "index:recover"
	PermIndexDelete  Permission = "index:delete"
	// PermIndexSettingsWrite covers editing per-index settings.
	PermIndexSettingsWrite Permission = "index:settings:write"
	// PermShardRelocate covers moving a shard between nodes and cancelling
	// an in-flight allocation.
	PermShardRelocate Permission = "shard:relocate"

	// PermIndexTemplateRead covers listing and viewing composable index
	// templates and component templates - the same permission for both, since
	// a component template only exists to be referenced by an index
	// template's composed_of and isn't a separate concern to gate.
	PermIndexTemplateRead Permission = "index:template:read"
	// PermIndexTemplateWrite covers creating, editing and deleting index
	// templates and component templates - separate from PermIndexSettingsWrite
	// since a template shapes every future index matching its pattern, not
	// one existing index.
	PermIndexTemplateWrite Permission = "index:template:write"

	// PermSnapshotRead covers listing repositories, snapshots and their
	// contents, plus snapshot/restore progress.
	PermSnapshotRead Permission = "snapshot:read"
	// PermSnapshotWrite covers creating snapshots, restoring them and
	// editing snapshot throughput settings.
	PermSnapshotWrite Permission = "snapshot:write"
	// PermSnapshotRestoreGlobalState also requires PermSnapshotWrite on restore.
	PermSnapshotRestoreGlobalState Permission = "snapshot:restore:global-state"
	// PermSnapshotDelete covers deleting snapshots (separate from
	// PermSnapshotWrite, like index:delete).
	PermSnapshotDelete Permission = "snapshot:delete"
)

// AllPermissions lists every permission cerebra knows about, in the order
// they're documented. Used to validate config and to build the built-in
// admin role.
var AllPermissions = []Permission{
	PermClusterRead,
	PermClusterSettingsWrite,
	PermIndexWrite,
	PermIndexRecover,
	PermIndexDelete,
	PermIndexSettingsWrite,
	PermShardRelocate,
	PermIndexTemplateRead,
	PermIndexTemplateWrite,
	PermSnapshotRead,
	PermSnapshotWrite,
	PermSnapshotRestoreGlobalState,
	PermSnapshotDelete,
}

// Built-in role names (viewer, admin); both can be redefined under auth.customRoles.
const (
	RoleViewer = "viewer"
	RoleAdmin  = "admin"
)

// builtinRoles returns the default roles when auth.customRoles doesn't define them.
func builtinRoles() map[string][]Permission {
	admin := make([]Permission, len(AllPermissions))
	copy(admin, AllPermissions)
	return map[string][]Permission{
		RoleViewer: {PermClusterRead, PermIndexTemplateRead, PermSnapshotRead},
		RoleAdmin:  admin,
	}
}

// Roles resolves a role name to the set of permissions it grants.
type Roles map[string]map[Permission]bool

// Has reports whether role grants perm. An unknown role grants nothing,
// so a typo in a group mapping denies access rather than widening it.
func (r Roles) Has(role string, perm Permission) bool {
	return r[role][perm]
}

// Known reports whether role is defined.
func (r Roles) Known(role string) bool {
	_, ok := r[role]
	return ok
}

// Permissions returns role's permissions, in AllPermissions order so the
// output is stable for the frontend and for tests.
func (r Roles) Permissions(role string) []Permission {
	granted := r[role]
	out := make([]Permission, 0, len(granted))
	for _, p := range AllPermissions {
		if granted[p] {
			out = append(out, p)
		}
	}
	return out
}

// BuildRoles merges configured roles over built-in ones and validates all
// permissions are known. Load calls it to populate AuthConfig.Roles.
func BuildRoles(configured map[string][]Permission) (Roles, error) {
	merged := builtinRoles()
	for name, perms := range configured {
		if name == "" {
			return nil, fmt.Errorf("auth.customRoles: role name must not be empty")
		}
		merged[name] = perms
	}

	valid := make(map[Permission]bool, len(AllPermissions))
	for _, p := range AllPermissions {
		valid[p] = true
	}

	out := make(Roles, len(merged))
	for name, perms := range merged {
		set := make(map[Permission]bool, len(perms))
		for _, p := range perms {
			if !valid[p] {
				return nil, fmt.Errorf("auth.customRoles: role %q grants unknown permission %q", name, p)
			}
			set[p] = true
		}
		out[name] = set
	}
	return out, nil
}
