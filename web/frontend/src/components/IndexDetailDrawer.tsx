import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiRequestError } from "../api/client";
import type { IndexSnapshotCoverage, IndexSummary, IndexTemplateSummary, RecoveryPlan } from "../api/types";
import { useIndexShards } from "../hooks/overviewShardsContext";
import { useMe } from "../hooks/useMeContext";
import { useRecoveryPlan } from "../hooks/useRecoveryPlan";
import { useViewportClass } from "../styles/breakpoints";
import { matchingTemplate } from "../templateMatch";
import { ConfirmDialog } from "./ConfirmDialog";
import { Modal } from "./Modal";
import { SnapshotCoveragePopover } from "./SnapshotCoveragePopover";
import { HealthBadge } from "./HealthBadge";
import { RecoverUnassignedModal } from "./RecoverUnassignedModal";
import { isUnparsed } from "../unparsed";
import { UnparsedValue } from "./UnparsedValue";
import { TruncatedName } from "./TruncatedName";
import { BreakableName } from "./BreakableName";
import type { ShardInfo } from "../api/types";
import matrix from "./ShardBoard.module.css";
import styles from "./IndexDetailDrawer.module.css";

interface Props {
  host: string;
  index: IndexSummary;
  onClose: () => void;
  onCloseIndex: (index: string) => void;
  onOpenIndex: (index: string) => void;
  onDeleteIndex: (index: string, overrideMissingSnapshot: boolean) => Promise<void>;
  onRefreshIndex: (index: string) => void;
  onFlushIndex: (index: string) => void;
  onForceMergeIndex: (index: string) => void;
  onClearCacheIndex: (index: string) => void;
  onRecoverUnassigned: (revision: string, index?: string) => void;
  // Avoids stacked backdrops; no return path needed
  onOpenSettings: () => void;
}

type RiskConfirm = "close" | "flush" | "forcemerge";

const RISK_CONFIRM: Record<RiskConfirm, { title: string; confirmLabel: string; message: (name: string) => string }> = {
  close: {
    title: "Close index",
    confirmLabel: "Close index",
    message: (name) =>
      `"${name}" will be closed: indexing and search on it stop until it is opened again. Shards stay on disk.`,
  },
  flush: {
    title: "Flush index",
    confirmLabel: "Flush",
    message: (name) =>
      `Flush "${name}"? It writes the in-memory buffers and the translog to disk, which adds I/O load on every node holding its shards.`,
  },
  forcemerge: {
    title: "Force merge index",
    confirmLabel: "Force merge",
    message: (name) =>
      `Force merge "${name}"? It rewrites the index's segments: heavy on disk I/O and CPU, and can run for a long time on a large index.`,
  },
};

function ShardsByNode({ shards }: { shards: ShardInfo[] }) {
  const byNode = new Map<string, ShardInfo[]>();
  for (const s of shards) {
    const key = s.node || "";
    const list = byNode.get(key) ?? [];
    list.push(s);
    byNode.set(key, list);
  }
  const nodes = [...byNode.keys()].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));
  if (nodes.length === 0) return <div className={styles.aliases}>—</div>;
  return (
    <ul className={styles.shardList} data-e2e="details-shards">
      {nodes.map((node) => (
        <li key={node} className={styles.shardNode}>
          <span className={styles.shardNodeName}>
            {node ? <TruncatedName name={node} /> : <span className={styles.shardUnassigned}>Unassigned</span>}
          </span>
          <span className={styles.shardChips}>
            {(byNode.get(node) ?? [])
              .slice()
              .sort((a, b) => a.shard - b.shard || Number(b.primary) - Number(a.primary))
              .map((s) => {
                const kind = s.primary ? "P" : "R";
                const label = `${kind}${s.shard} ${s.state}${s.relocatingTo ? ` to ${s.relocatingTo}` : ""}`;
                const cls = !s.node
                  ? matrix.shardChipUnassigned
                  : s.state === "RELOCATING"
                    ? matrix.shardChipRelocating
                    : s.state === "INITIALIZING"
                      ? matrix.shardChipInitializing
                      : s.primary
                        ? styles.shardChipPrimary
                        : styles.shardChipReplica;
                return (
                  <span key={`${s.shard}${kind}`} className={`${styles.shardChip} ${cls}`} aria-label={label}>
                    <b>{kind}{s.shard}</b>
                    {s.state !== "STARTED" && <span>{s.state.toLowerCase()}</span>}
                  </span>
                );
              })}
          </span>
        </li>
      ))}
    </ul>
  );
}

// Aliases as mono runs set the modal width, so collapse for readability
const ALIAS_COLLAPSE_AFTER = 3;

function AliasList({ aliases }: { aliases: string[] }) {
  const [expanded, setExpanded] = useState(false);
  if (aliases.length === 0) return <div className={styles.aliases}>—</div>;

  const hidden = aliases.length - ALIAS_COLLAPSE_AFTER;
  const collapsed = hidden > 0 && !expanded;
  const shown = collapsed ? aliases.slice(0, ALIAS_COLLAPSE_AFTER) : aliases;

  return (
    <div className={styles.aliases}>
      <ul className={styles.aliasList}>
        {shown.map((alias) => (
          <li key={alias}>
            <BreakableName name={alias} />
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <button type="button" className={styles.aliasToggle} onClick={() => setExpanded((v) => !v)}>
          {collapsed ? `Show ${hidden} more` : "Show less"}
        </button>
      )}
    </div>
  );
}

function ActionGroup({ label, risk, children }: { label: string; risk: string; children: ReactNode }) {
  return (
    <div className={styles.actionGroup} data-risk={risk}>
      <div className={styles.groupLabel}>{label}</div>
      <div className={styles.groupButtons}>{children}</div>
    </div>
  );
}

export function IndexDetailDrawer({
  host,
  index,
  onClose,
  onCloseIndex,
  onOpenIndex,
  onDeleteIndex,
  onRefreshIndex,
  onFlushIndex,
  onForceMergeIndex,
  onClearCacheIndex,
  onRecoverUnassigned,
  onOpenSettings,
}: Props) {
  const { can } = useMe();
  const navigate = useNavigate();
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [snapshotRefusal, setSnapshotRefusal] = useState<string | null>(null);
  const [coverage, setCoverage] = useState<IndexSnapshotCoverage | null>(null);
  const [coverageError, setCoverageError] = useState<string | null>(null);
  const [confirmedPlan, setConfirmedPlan] = useState<RecoveryPlan | null>(null);
  const [showCoverage, setShowCoverage] = useState(false);
  const plan = useRecoveryPlan(host, index.name);
  const unassignedShards = plan?.revision ? plan.shards : [];
  const [riskConfirm, setRiskConfirm] = useState<RiskConfirm | null>(null);
  const [templates, setTemplates] = useState<IndexTemplateSummary[]>([]);
  const phone = useViewportClass() === "phone";
  const indexShards = useIndexShards(index.name);

  // Best-effort up-front lookup; non-critical if it fails
  const canReadTemplates = can("index:template:read");
  useEffect(() => {
    if (!canReadTemplates) return;
    let cancelled = false;
    api
      .listIndexTemplates(host)
      .then((result) => {
        if (!cancelled) setTemplates(result);
      })
      .catch(() => {
        // Link just stays hidden on error
      });
    return () => {
      cancelled = true;
    };
  }, [host, canReadTemplates]);

  const template = matchingTemplate(templates, index.name);

  // Load on open so button state is final; retryToken reruns for Retry button
  const [retryToken, setRetryToken] = useState(0);
  useEffect(() => {
    let cancelled = false;
    api
      .indexSnapshotCoverage(host, index.name)
      .then((result) => {
        if (!cancelled) setCoverage(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) setCoverageError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [host, index.name, retryToken]);

  const isClosed = index.status === "close";
  const protectedNote = index.serviceIndex ? "Cerebra storage is read-only in Overview" : undefined;
  const canWrite = !index.serviceIndex && can("index:write");
  const canRecover = !index.serviceIndex && can("index:recover");
  const canDelete = !index.serviceIndex && can("index:delete");
  const writeTooltip = canWrite ? undefined : protectedNote ?? "Requires the index:write permission";

  // Pending checks hard-block; failed checks only soft-block (overridable)
  const checking = !coverage && !coverageError;
  const unverified = coverage?.unverified ?? [];
  const backedUp = (coverage?.snapshots.length ?? 0) > 0;

  // Hard-blocked while the check is in flight (can't be overridden)
  const deleteHardBlocked = checking;

  // Soft-blocked when answer isn't "definitely backed up"; overridable by confirmation
  const missingSnapshot = !deleteHardBlocked && (!!coverageError || !backedUp || unverified.length > 0);

  // The modal answers: is this index backed up? Full list is a click away
  const snapshotCount = coverage?.snapshots.length ?? 0;
  let snapshotSummary: string;
  if (snapshotRefusal) snapshotSummary = "No verified snapshot";
  else if (checking) snapshotSummary = "Checking snapshots…";
  else if (coverageError) snapshotSummary = "Could not check snapshots";
  else if (backedUp) snapshotSummary = `Held by ${snapshotCount} snapshot${snapshotCount === 1 ? "" : "s"}`;
  else snapshotSummary = "Not held by any successful snapshot";

  const override = missingSnapshot || snapshotRefusal !== null;
  const deleteBlocked = !canDelete || deleteHardBlocked || override;

  // Two guards: permission (absolute) and snapshot (overridable)
  let deleteBlockedReason: string[] = [];
  if (!canDelete) {
    deleteBlockedReason = ["Requires the index:delete permission."];
  } else if (deleteHardBlocked) {
    deleteBlockedReason = ["Checking snapshots…"];
  } else if (snapshotRefusal) {
    deleteBlockedReason = [snapshotRefusal, "Deleting without a verified snapshot requires a new confirmation."];
  } else if (missingSnapshot) {
    if (coverageError)
      deleteBlockedReason = [
        `Could not check snapshots (${coverageError}), so a snapshot can't be confirmed to exist.`,
        "Deleting without a confirmed snapshot needs explicit confirmation below.",
      ];
    else if (unverified.length > 0)
      deleteBlockedReason = [
        "Some repositories could not be read, so a snapshot there can't be ruled out: " +
          unverified.map((u) => `${u.repository} (${u.error})`).join(", ") +
          ".",
        "Deleting without a confirmed snapshot needs explicit confirmation below.",
      ];
    else
      deleteBlockedReason = [
        "No successful snapshot of this index exists in any repository.",
        "Deleting without one needs explicit confirmation below.",
      ];
  }

  async function submitDelete() {
    if (deleting || !canDelete || deleteHardBlocked) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await onDeleteIndex(index.name, override);
      onClose();
    } catch (err) {
      // Only a refusal from the snapshot guard may offer a second confirmation.
      if (!override && err instanceof ApiRequestError && err.status === 409 && err.code === "snapshot_unverified") {
        setSnapshotRefusal(err.message || "The cluster could not confirm a successful snapshot.");
      } else {
        setShowDeleteConfirm(false);
        setDeleteError(err instanceof Error ? err.message : "Could not delete the index.");
      }
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Modal
        title={
          <span className={styles.titleStack}>
            <span className={styles.badges}>
              {index.serviceIndex && <span className={matrix.serviceBadge}>Cerebra</span>}
              <HealthBadge status={index.health} />
              <HealthBadge status={index.status} />
            </span>
            <span className={styles.indexName}>
              <BreakableName name={index.name} />
            </span>
          </span>
        }
        width={480}
        variant="details"
        e2e="details-panel"
        titleAlign="start"
        onClose={onClose}
      >
        <div>
          <div className={styles.statGrid}>
            <div>
              <div className={styles.statLabel}>Docs</div>
              <div className={styles.statValue}>
                {isUnparsed(index.unparsed, "docsCount") ? <UnparsedValue /> : index.docsCount.toLocaleString()}
              </div>
            </div>
            <div>
              <div className={styles.statLabel}>Deleted docs</div>
              <div className={styles.statValue}>
                {isUnparsed(index.unparsed, "docsDeleted") ? <UnparsedValue /> : index.docsDeleted.toLocaleString()}
              </div>
            </div>
            <div>
              <div className={styles.statLabel}>Size</div>
              <div className={styles.statValue}>
                {isUnparsed(index.unparsed, "storeSizeBytes") ? <UnparsedValue /> : index.storeSize}
              </div>
            </div>
            <div>
              <div className={styles.statLabel}>Primary shards</div>
              <div className={styles.statValue}>
                {isUnparsed(index.unparsed, "primary") ? <UnparsedValue /> : index.primary}
              </div>
            </div>
            <div>
              <div className={styles.statLabel}>Replicas per shard</div>
              <div className={styles.statValue}>
                {isUnparsed(index.unparsed, "replica") ? <UnparsedValue /> : index.replica}
              </div>
            </div>
          </div>

          <div className={styles.sectionLabel}>Aliases</div>
          <AliasList aliases={index.aliases ?? []} />

          {template && (
            <>
              <div className={styles.sectionLabel}>Template</div>
              <button
                type="button"
                className={styles.snapshotSummaryButton}
                onClick={() => {
                  onClose();
                  navigate(`/${encodeURIComponent(host)}/templates?edit=${encodeURIComponent(template.name)}`);
                }}
              >
                {template.name} →
              </button>
            </>
          )}

          <div className={styles.sectionLabel}>Snapshots</div>
          <button
            type="button"
            className={styles.snapshotSummaryButton}
            onClick={() => setShowCoverage(true)}
            disabled={checking || snapshotRefusal !== null}
          >
            {snapshotSummary}
          </button>

          {phone && (
            <>
              <div className={styles.sectionLabel}>Shards by node</div>
              <ShardsByNode shards={indexShards} />
            </>
          )}

          <div className={styles.sectionLabel}>{protectedNote ?? "Actions"}</div>
          <div className={styles.actionGroups} data-e2e="index-actions">
            {isClosed ? (
              <ActionGroup label="Safe" risk="safe">
                <button
                  type="button"
                  className={`${styles.actionButton} ${styles.riskSafe}`}
                  onClick={() => onOpenIndex(index.name)}
                  disabled={!canWrite}
                  data-tooltip={writeTooltip}
                >
                  Open
                </button>
              </ActionGroup>
            ) : (
              <>
                <ActionGroup label="Safe" risk="safe">
                  <button
                    type="button"
                    className={`${styles.actionButton} ${styles.riskSafe}`}
                    onClick={() => onRefreshIndex(index.name)}
                    disabled={!canWrite}
                    data-tooltip={writeTooltip}
                  >
                    Refresh
                  </button>
                  <button
                    type="button"
                    className={`${styles.actionButton} ${styles.riskSafe}`}
                    onClick={() => onClearCacheIndex(index.name)}
                    disabled={!canWrite}
                    data-tooltip={writeTooltip}
                  >
                    Clear cache
                  </button>
                </ActionGroup>
                <ActionGroup label="Heavy, disk I/O" risk="heavy">
                  <button
                    type="button"
                    className={`${styles.actionButton} ${styles.riskHeavy}`}
                    onClick={() => setRiskConfirm("flush")}
                    disabled={!canWrite}
                    data-tooltip={writeTooltip}
                  >
                    Flush
                  </button>
                  <button
                    type="button"
                    className={`${styles.actionButton} ${styles.riskHeavy}`}
                    onClick={() => setRiskConfirm("forcemerge")}
                    disabled={!canWrite}
                    data-tooltip={writeTooltip}
                  >
                    Force merge
                  </button>
                </ActionGroup>
                <ActionGroup label="Disruptive" risk="disruptive">
                  <button
                    type="button"
                    className={`${styles.actionButton} ${styles.riskDisruptive}`}
                    onClick={() => setRiskConfirm("close")}
                    disabled={!canWrite}
                    data-tooltip={writeTooltip}
                  >
                    Close index
                  </button>
                </ActionGroup>
              </>
            )}
            <ActionGroup label="Destructive" risk="destructive">
              {unassignedShards.length > 0 && (
                <>
                  <button
                    type="button"
                    className={`${styles.actionButton} ${styles.riskDestructive}`}
                    onClick={() => setConfirmedPlan(plan)}
                    disabled={!canRecover}
                    data-tooltip={canRecover ? undefined : protectedNote ?? "Requires the index:recover permission"}
                  >
                    Recover as empty (data loss)
                  </button>
                  <div className={styles.deleteBlockedNote}>
                    <div>
                      Shard{unassignedShards.length === 1 ? "" : "s"}{" "}
                      {unassignedShards.map((s) => s.shard).join(", ")}{" "}
                      {unassignedShards.length === 1 ? "has" : "have"} no live copy anywhere.
                    </div>
                    <div>
                      Re-allocating {unassignedShards.length === 1 ? "it" : "them"} as empty loses{" "}
                      {unassignedShards.length === 1 ? "its" : "their"} data.
                    </div>
                  </div>
                </>
              )}
              <button
                type="button"
                className={`${styles.actionButton} ${styles.riskDestructive}`}
                onClick={() => setShowDeleteConfirm(true)}
                disabled={!canDelete || deleteHardBlocked}
                data-tooltip={canDelete ? undefined : protectedNote ?? "Requires the index:delete permission"}
                data-tooltip-align="start"
              >
                Delete index
              </button>
              {deleteError && <div role="alert" className={styles.deleteBlockedNote}>{deleteError}</div>}
              {/* The permission case is covered by the button's own tooltip; the
                  snapshot guard's reasons are too long for one. */}
              {canDelete && deleteBlocked && (
                <div className={styles.deleteBlockedNote}>
                  {deleteBlockedReason.map((line, i) => (
                    <div key={i}>{line}</div>
                  ))}
                  {coverageError && (
                    <div>
                      <button
                        type="button"
                        className={styles.retryLink}
                        onClick={() => {
                          setCoverageError(null);
                          setRetryToken((t) => t + 1);
                        }}
                      >
                        Retry
                      </button>
                    </div>
                  )}
                </div>
              )}
            </ActionGroup>
          </div>

          <button type="button" className={styles.settingsLink} onClick={onOpenSettings}>
            {index.serviceIndex ? "View settings →" : "View & edit settings →"}
          </button>
        </div>
      </Modal>
      {riskConfirm && (
        <ConfirmDialog
          title={RISK_CONFIRM[riskConfirm].title}
          message={RISK_CONFIRM[riskConfirm].message(index.name)}
          confirmLabel={RISK_CONFIRM[riskConfirm].confirmLabel}
          onConfirm={() => {
            const action = riskConfirm;
            setRiskConfirm(null);
            if (action === "close") onCloseIndex(index.name);
            else if (action === "flush") onFlushIndex(index.name);
            else onForceMergeIndex(index.name);
          }}
          onCancel={() => setRiskConfirm(null)}
        />
      )}
      {showDeleteConfirm && (
        <ConfirmDialog
          key={override ? "override" : "delete"}
          title={snapshotRefusal ? "Delete without a verified snapshot?" : "Delete index"}
          message={
            override
              ? `"${index.name}" and all of its data will be removed. This cannot be undone. ${deleteBlockedReason.join(" ")}`
              : `"${index.name}" and all of its data will be removed. This cannot be undone.`
          }
          confirmLabel={snapshotRefusal ? "Delete without backup" : "Delete"}
          danger
          busy={deleting}
          confirmText={index.name}
          onConfirm={submitDelete}
          onCancel={() => { if (!deleting) setShowDeleteConfirm(false); }}
        />
      )}
      {showCoverage && (
        <SnapshotCoveragePopover host={host} index={index.name} onClose={() => setShowCoverage(false)} />
      )}
      {confirmedPlan && (
        <RecoverUnassignedModal
          scope="index"
          indexName={index.name}
          shards={confirmedPlan.shards}
          onConfirm={() => {
            setConfirmedPlan(null);
            onRecoverUnassigned(confirmedPlan.revision, index.name);
            onClose();
          }}
          onCancel={() => setConfirmedPlan(null)}
        />
      )}
    </>
  );
}
