import type { Me, Permission } from "../api/types";
import { displayName, initials } from "../identity";
import { Modal } from "./Modal";
import styles from "./IdentityPopover.module.css";

interface Props {
  me: Me;
  onClose: () => void;
}

const PERMISSION_DESCRIPTIONS: Record<Permission, string> = {
  "cluster:read": "View cluster, nodes and shards",
  "cluster:settings:write": "Edit cluster settings and allocation",
  "index:write": "Close, open, refresh, flush, merge",
  "index:recover": "Allocate empty primaries (data loss)",
  "index:delete": "Delete indices",
  "index:settings:write": "Edit index settings",
  "shard:relocate": "Move shards and cancel allocations",
  "index:template:read": "View index and component templates",
  "index:template:write": "Create, edit and delete index and component templates",
  "snapshot:read": "View snapshots and repositories",
  "snapshot:write": "Create and restore snapshots",
  "snapshot:restore:global-state": "Restore global cluster state",
  "snapshot:delete": "Delete snapshots",
};

/** Opened from the account in the top bar: who you are, what your role lets
 *  you do, which build this is, and the way out. */
export function IdentityPopover({ me, onClose }: Props) {
  const username = me.username ?? "";
  return (
    <Modal
      title={
        <span className={styles.who}>
          <span className={styles.avatar} aria-hidden="true">
            {initials(username)}
          </span>
          <span className={styles.names}>
            <span className={styles.name}>{displayName(username)}</span>
            <span className={styles.title}>{username}</span>
          </span>
        </span>
      }
      headerExtra={me.role ? <span className={styles.role}>{me.role}</span> : undefined}
      width={520}
      onClose={onClose}
      footer={
        <div className={styles.footerRow}>
          {me.version && <span className={styles.version}>Cerebra {me.version}</span>}
          <a className={styles.logout} href="/auth/logout">
            Log out
          </a>
        </div>
      }
    >
      <div className={styles.sectionLabel}>Permissions</div>

      {me.permissions.length === 0 ? (
        <div className={styles.note}>This role grants no permissions.</div>
      ) : (
        <div className={styles.list}>
          {me.permissions.map((perm) => (
            <div key={perm} className={styles.item}>
              <span className={styles.perm}>{perm}</span>
              <span className={styles.permDescription}>{PERMISSION_DESCRIPTIONS[perm]}</span>
            </div>
          ))}
        </div>
      )}

      <div className={styles.footer}>Roles are configured in cerebra's config.yml.</div>
    </Modal>
  );
}
