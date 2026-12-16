import { useMemo, useState } from "react";
import type { RestoreSnapshotRequest, SnapshotInfo } from "../api/types";
import { formatBytesShort } from "../format";
import { useMe } from "../hooks/useMeContext";
import { useSnapshotSizes } from "../hooks/useSnapshotSizes";
import { BreakableName } from "./BreakableName";
import { Modal } from "./Modal";
import { TogglePill } from "./TogglePill";
import styles from "./RestoreSnapshotModal.module.css";

/** Past this many colliding names, the rest collapse into a "+N more" line. */
const WARNING_NAMES_SHOWN = 5;

interface Props {
  host: string;
  repo: string;
  snapshot: SnapshotInfo;
  busy: boolean;
  progressLimit: number;
  trackedCount: number;
  // Existing indices on the cluster; warns about name collisions.
  existingIndices: string[];
  onRestore: (body: RestoreSnapshotRequest) => void;
  onClose: () => void;
}

export function RestoreSnapshotModal({
  host, repo, snapshot, busy, progressLimit, trackedCount, existingIndices, onRestore, onClose,
}: Props) {
  const { can } = useMe();
  const canRestoreGlobalState = can("snapshot:restore:global-state");
  const [includeGlobalState, setIncludeGlobalState] = useState(false);
  const [selected, setSelected] = useState<string[]>(snapshot.indices);
  const [filter, setFilter] = useState("");
  const [rename, setRename] = useState(true);
  const [prefix, setPrefix] = useState("restored");
  const [replicas, setReplicas] = useState("");
  const [includeAliases, setIncludeAliases] = useState(true);

  const visibleIndices = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle ? snapshot.indices.filter((i) => i.toLowerCase().includes(needle)) : snapshot.indices;
  }, [snapshot.indices, filter]);

  const sizes = useSnapshotSizes(host, repo, snapshot.name, snapshot.state);
  const existing = useMemo(() => new Set(existingIndices), [existingIndices]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const targetName = (index: string) => (rename ? `${prefix}-${index}` : index);
  // Warn if target name exists; with renaming on, original being on cluster is OK.
  const colliding = selected.filter((i) => existing.has(targetName(i)));
  const collidingSet = new Set(colliding);
  const selectedBytes = sizes
    ? selected.reduce((sum, i) => sum + (sizes.byIndex[i] ?? 0), 0)
    : selected.length === snapshot.indices.length
      ? snapshot.totalBytes
      : undefined;
  const restoreLabel = `Restore ${selected.length} ${selected.length === 1 ? "index" : "indices"}${
    selectedBytes !== undefined ? ` (${formatBytesShort(selectedBytes)})` : ""
  }`;
  const invalidPrefix = rename && (!prefix || /[$\\]/.test(prefix));
  const canRestore = !busy && selected.length > 0 && colliding.length === 0 && !invalidPrefix;

  function toggle(index: string): void {
    setSelected((prev) => (prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index]));
  }

  function selectVisible(): void {
    setSelected((prev) => Array.from(new Set([...prev, ...visibleIndices])));
  }

  function submit(): void {
    const body: RestoreSnapshotRequest = {
      indices: selected,
      includeAliases,
      includeGlobalState: canRestoreGlobalState && includeGlobalState,
    };
    if (rename) {
      // Pattern captures whole name; hyphen is ours (prefix field is just the word).
      body.renamePattern = "(.+)";
      body.renameReplacement = `${prefix}-$1`;
    }
    if (replicas.trim() !== "") {
      body.numberOfReplicas = Number(replicas);
    }
    onRestore(body);
  }

  return (
    <Modal
      title={
        <>
          Restore <BreakableName name={snapshot.name} />
        </>
      }
      width="auto"
      onClose={() => { if (!busy) onClose(); }}
      footer={
        <>
          <button type="button" className={styles.secondaryButton} disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={styles.primaryButton} disabled={!canRestore} onClick={submit}>
            {restoreLabel}
          </button>
        </>
      }
    >
      <div className={styles.section}>
        <div className={styles.listToolbar}>
          <div className={styles.sectionLabel} style={{ marginBottom: 0 }}>
            Indices ({selected.length} of {snapshot.indices.length}
            {filter.trim() !== "" && ` · ${visibleIndices.length} shown`})
          </div>
          {snapshot.indices.length > 1 && (
            <div className={styles.listActions}>
              {selected.length < snapshot.indices.length && (
                <button type="button" className={styles.listActionButton} onClick={selectVisible}>
                  {filter.trim() === "" ? "Select all" : "Select shown"}
                </button>
              )}
              {selected.length > 0 && (
                <button type="button" className={styles.listActionButton} onClick={() => setSelected([])}>
                  Clear
                </button>
              )}
            </div>
          )}
        </div>
        {snapshot.indices.length > 8 && (
          <input
            className={`${styles.input} ${styles.filterInput}`}
            placeholder="Filter indices…"
            aria-label="Filter indices"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        )}
        <div className={styles.indexList}>
          {visibleIndices.length === 0 && <div className={styles.emptyNote}>No indices match.</div>}
          {visibleIndices.map((index) => (
            <TogglePill
              key={index}
              variant="row"
              pressed={selectedSet.has(index)}
              onToggle={() => toggle(index)}
            >
              <span className={styles.indexName} data-e2e="restore-index-name">
                <BreakableName name={index} />
              </span>
              <span className={styles.indexSize}>
                {sizes?.byIndex[index] !== undefined ? formatBytesShort(sizes.byIndex[index]) : ""}
              </span>
              {collidingSet.has(index) && (
                <span className={styles.existsMark} data-e2e="restore-exists-mark">
                  exists
                </span>
              )}
            </TogglePill>
          ))}
        </div>
      </div>

      <div className={styles.section}>
        <TogglePill
          pressed={rename}
          onToggle={() => setRename((v) => !v)}
          e2e="restore-rename-toggle"
        >
          Restore under a new name
        </TogglePill>
        {rename && (
          <>
            <div className={styles.field}>
              <label className={styles.fieldLabel} htmlFor="restore-prefix">
                Prefix
              </label>
              <input
                id="restore-prefix"
                className={styles.input}
                value={prefix}
                aria-invalid={invalidPrefix}
                onChange={(e) => setPrefix(e.target.value)}
                placeholder="restored"
              />
            </div>
            {invalidPrefix && <div className={styles.warning}>Enter a prefix without dollar signs or backslashes.</div>}
            <div className={styles.preview}>
              <span className={styles.previewPart}>indexName</span> →{" "}
              <span className={styles.previewPart}>{prefix || "prefix"}</span>-
              <span className={styles.previewPart}>indexName</span>
            </div>
          </>
        )}
      </div>

      <div className={styles.section}>
        <div className={styles.field}>
          <label className={styles.fieldLabel} htmlFor="restore-replicas">
            Replicas
          </label>
          <input
            id="restore-replicas"
            className={styles.input}
            inputMode="numeric"
            value={replicas}
            onChange={(e) => setReplicas(e.target.value.replace(/[^0-9]/g, ""))}
            placeholder="keep from snapshot"
          />
        </div>
        <TogglePill
          pressed={includeAliases}
          onToggle={() => setIncludeAliases((v) => !v)}
          className={styles.afterField}
        >
          Include aliases
        </TogglePill>
        <div className={styles.globalState}>
          <TogglePill
            pressed={canRestoreGlobalState && includeGlobalState}
            disabled={!canRestoreGlobalState}
            onToggle={() => setIncludeGlobalState((v) => !v)}
          >
            Restore global cluster state
          </TogglePill>
          <p>
            Can replace cluster settings, templates, pipelines, and policies.
            <br />
            Elasticsearch may also restore security settings.
          </p>
          {!canRestoreGlobalState && <p>Requires the snapshot:restore:global-state permission.</p>}
        </div>
      </div>

      {trackedCount + selected.length > progressLimit && (
        <div className={styles.trackingNote} role="status">
          This page tracks up to {progressLimit} {progressLimit === 1 ? "index" : "indices"} across all restores.
          {trackedCount > 0 && ` Currently tracking ${trackedCount} of ${progressLimit}.`}
          {" "}The restore includes all selected indices.
        </div>
      )}

      {colliding.length > 0 && (
        <div className={styles.warning}>
          <div className={styles.warningNames}>
            {colliding.slice(0, WARNING_NAMES_SHOWN).map((index) => (
              // BreakableName returns a bare Fragment (text + <wbr>), so each
              // one needs its own block wrapper - otherwise every name's text
              // runs into the next with no break between them at all.
              <div key={index}>
                <BreakableName name={targetName(index)} />
              </div>
            ))}
            {colliding.length > WARNING_NAMES_SHOWN && <div>+{colliding.length - WARNING_NAMES_SHOWN} more</div>}
          </div>
          {colliding.length === 1 ? "This target already exists." : "These targets already exist."}{" "}
          {rename ? "Choose a different prefix." : "Enable renaming to use a new name."}
        </div>
      )}
    </Modal>
  );
}
