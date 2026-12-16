/** Nav order, shared by the top bar, the phone menu and the command palette. */
export const NAV_ITEMS = [
  { to: "overview", label: "Overview", hint: "Shard allocation", permission: "cluster:read" },
  { to: "nodes", label: "Nodes", hint: "Node health & thread pools", permission: "cluster:read" },
  { to: "templates", label: "Templates", hint: "Index & component templates", permission: "index:template:read" },
  { to: "snapshots", label: "Snapshots", hint: "Backups & restores", permission: "snapshot:read" },
] as const;
