import { useCallback, useMemo, useState, type ReactElement } from "react";
import { api } from "../api/client";
import type { SnapshotRateSetting, SnapshotRepository } from "../api/types";
import { useMe } from "../hooks/useMeContext";
import { useDiscardChanges } from "../hooks/useDiscardChanges";
import { Modal } from "./Modal";
import type { Change } from "./PendingChanges";
import styles from "./SnapshotSettingsModal.module.css";

/**
 * Per-repository throttles. These are repository settings, not cluster
 * settings — writing them at cluster level is rejected as "not recognized" —
 * so they're saved by updating the repository itself.
 */
const REPOSITORY_SETTINGS = [
  { key: "max_snapshot_bytes_per_sec", hint: "Per-node snapshot rate, e.g. 40mb" },
  { key: "max_restore_bytes_per_sec", hint: "Per-node restore rate, e.g. 40mb" },
  { key: "chunk_size", hint: "Split big files into chunks, e.g. 1g" },
  { key: "max_retries", hint: "Retries on S3 errors (default 3)" },
  { key: "compress", hint: "true / false" },
  { key: "server_side_encryption", hint: "AES256 encryption: true / false" },
] as const;

const CLUSTER_SETTING_HINTS: Record<string, string> = {
  "indices.recovery.max_bytes_per_sec": "Caps shard recovery — a restore runs as one",
  "indices.recovery.max_concurrent_file_chunks": "File chunks sent in parallel",
  "snapshot.max_concurrent_operations": "Concurrent snapshot operations cluster-wide",
  "snapshot.repository.max_outstanding_ops": "Outstanding repository operations per node",
  "cluster.snapshot.info.max_concurrent_fetches": "Concurrent fetches of snapshot metadata",
};

interface Props {
  host: string;
  repository: SnapshotRepository | undefined;
  clusterSettings: SnapshotRateSetting[];
  /** Called after a successful save so the caller can refetch. */
  onSaved: () => Promise<void>;
  onClose: () => void;
}

export function SnapshotSettingsModal({ host, repository, clusterSettings, onSaved, onClose }: Props) {
  const { can } = useMe();
  const canWrite = can("snapshot:write");
  const [edited, setEdited] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ text: string; ok: boolean } | null>(null);

  const repoValues = useMemo(() => {
    const values: Record<string, string> = {};
    for (const { key } of REPOSITORY_SETTINGS) {
      const raw = repository?.settings?.[key];
      values[key] = raw == null ? "" : String(raw);
    }
    return values;
  }, [repository]);

  const currentValue = useCallback(
    (scope: string, key: string) =>
      scope === "repository" ? repoValues[key] : (clusterSettings.find((s) => s.key === key)?.value ?? ""),
    [repoValues, clusterSettings],
  );

  const changes = useMemo<Change[]>(() => {
    const out: Change[] = [];
    for (const [id, newValue] of Object.entries(edited)) {
      const sep = id.indexOf(":");
      const scope = id.slice(0, sep);
      const key = id.slice(sep + 1);
      const oldValue = currentValue(scope, key);
      if (newValue !== oldValue) {
        out.push({
          path: scope === "repository" ? `${repository?.name}.${key}` : key,
          oldValue,
          newValue,
        });
      }
    }
    return out;
  }, [edited, repository, currentValue]);

  const transientConflict = clusterSettings.some(({ key, source, value }) =>
    source === "transient" && edited[`cluster:${key}`] !== undefined && edited[`cluster:${key}`] !== value,
  );

  async function handleSave() {
    if (!canWrite || saving || transientConflict || changes.length === 0) return;
    setSaving(true);
    setSaveMessage(null);

    const repoPayload: Record<string, string | null> = {};
    const clusterPayload: Record<string, string | null> = {};
    for (const [id, value] of Object.entries(edited)) {
      const sep = id.indexOf(":");
      const scope = id.slice(0, sep);
      const key = id.slice(sep + 1);
      if (value === currentValue(scope, key)) continue;
      // Empty means "reset"; the backend turns that into the explicit null ES
      // needs to actually clear a setting.
      const payloadValue = value === "" ? null : value;
      if (scope === "repository") repoPayload[key] = payloadValue;
      else clusterPayload[key] = payloadValue;
    }

    // Both endpoints acquire the same cluster lease. Keep only the failed
    // scope in the draft when the second write conflicts on another replica.
    let repositorySaved = false;
    try {
      if (Object.keys(repoPayload).length > 0) {
        if (!repository) throw new Error("Repository unavailable.");
        await api.updateRepositorySettings(host, repository.name, repoPayload);
        repositorySaved = true;
        setEdited((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => id.startsWith("cluster:"))));
      }
      if (Object.keys(clusterPayload).length > 0) {
        await api.updateSnapshotRateSettings(host, clusterPayload);
      }
      setEdited({});
      setSaveMessage({ text: `Saved ${changes.length} setting(s).`, ok: true });
    } catch (err) {
      const prefix = repositorySaved ? "Repository saved. Cluster settings failed. " : "";
      setSaveMessage({ text: prefix + (err instanceof Error ? err.message : "Could not save settings."), ok: false });
    } finally {
      await onSaved();
      setSaving(false);
    }
  }

  const { requestClose, dialog } = useDiscardChanges(changes.length, onClose);

  function renderRow(scope: string, key: string, hint: string | undefined, source: string): ReactElement {
    const id = `${scope}:${key}`;
    const current = currentValue(scope, key);
    const transient = source === "transient";
    return (
      <div key={id} className={styles.row}>
        <div className={styles.rowKey}>
          <span className={styles.keyName}>{key}</span>
          {hint && <span className={styles.keyHint}>{hint}</span>}
          {transient && <span className={styles.keyHint}>Edit this transient override in Cluster settings.</span>}
        </div>
        <span className={styles.rowSource}>{source}</span>
        <input
          className={`${styles.input} ${edited[id] !== undefined && edited[id] !== current ? styles.inputEdited : ""}`}
          value={transient ? current : (edited[id] ?? current)}
          placeholder="default"
          aria-label={key}
          disabled={!canWrite || saving || transient}
          onChange={(e) => setEdited((prev) => ({ ...prev, [id]: e.target.value }))}
        />
      </div>
    );
  }

  return (
    <>
      <Modal
        title="Snapshot settings"
        width={620}
        disableBackdropClose={saving || changes.length > 0}
        onClose={() => { if (!saving) requestClose(); }}
        footer={
          // PendingChanges' position:fixed would land wrong inside a dialog
          <div className={styles.footerInner} data-fills-footer>
            {changes.length > 0 && (
              <div className={styles.diffList}>
                <div className={styles.diffTitle}>Pending changes ({changes.length})</div>
                {changes.map((change) => (
                  <div key={change.path} className={styles.diffRow}>
                    <span className={styles.diffKey}>{change.path}</span>
                    <span className={styles.diffOld}>{change.oldValue || "(unset)"}</span>
                    <span className={styles.diffArrow}>→</span>
                    <span className={styles.diffNew}>{change.newValue || "(unset)"}</span>
                  </div>
                ))}
              </div>
            )}
            <div className={styles.footerActions}>
              {saveMessage && (
                <span className={saveMessage.ok ? styles.saveOk : styles.saveError}>
                  {saveMessage.text}
                </span>
              )}
              <button type="button" className={styles.secondaryButton} disabled={saving} onClick={requestClose}>
                Close
              </button>
              <button
                type="button"
                className={styles.primaryButton}
                disabled={changes.length === 0 || saving || !canWrite || transientConflict}
                data-tooltip={canWrite ? undefined : "Requires the snapshot:write permission"}
                data-tooltip-align="end"
                onClick={handleSave}
              >
                {saving ? "Saving…" : `Save${changes.length > 0 ? ` (${changes.length})` : ""}`}
              </button>
            </div>
          </div>
        }
      >
        <div>
          {repository && (
            <div className={styles.section}>
              <div className={styles.sectionLabel}>Repository · {repository.name}</div>
              <p className={styles.sectionHint}>
                Applies to this repository only. Where it points — bucket, endpoint, region and
                credentials — is deliberately not editable.
              </p>
              {REPOSITORY_SETTINGS.map(({ key, hint }) =>
                renderRow("repository", key, hint, repoValues[key] === "" ? "default" : "set"),
              )}
            </div>
          )}

          <div className={styles.section}>
            <div className={styles.sectionLabel}>Cluster</div>
            <p className={styles.sectionHint}>
              Cluster-wide, so these affect every repository.
            </p>
            {clusterSettings.map((setting) =>
              renderRow("cluster", setting.key, CLUSTER_SETTING_HINTS[setting.key], setting.source),
            )}
          </div>

          <p className={styles.footerHint}>
            {canWrite
              ? "Leave a value empty to reset it to its default."
              : "Read-only: editing these requires the snapshot:write permission."}
          </p>
        </div>
      </Modal>
      {dialog}
    </>
  );
}
