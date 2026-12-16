import { useMemo, useState } from "react";
import type { CreateSnapshotRequest } from "../api/types";
import { Modal } from "./Modal";
import { TogglePill } from "./TogglePill";
import styles from "./RestoreSnapshotModal.module.css";

interface Props {
  // Index names available on the cluster.
  indices: string[];
  existingSnapshotNames: string[];
  onCreate: (name: string, body: CreateSnapshotRequest) => void;
  onClose: () => void;
}

function defaultName(): string {
  // ES snapshot names are lowercase only; flatten timestamp to digits.
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
  return `snapshot-${stamp}`;
}

export function CreateSnapshotModal({ indices, existingSnapshotNames, onCreate, onClose }: Props) {
  const [name, setName] = useState(defaultName);
  const [filter, setFilter] = useState("");
  const [showSystem, setShowSystem] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [includeGlobalState, setIncludeGlobalState] = useState(false);

  const hasSystemIndices = useMemo(() => indices.some((i) => i.startsWith(".")), [indices]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return indices.filter((i) => {
      if (!showSystem && i.startsWith(".") && !selectedSet.has(i)) return false;
      return needle ? i.toLowerCase().includes(needle) : true;
    });
  }, [indices, filter, showSystem, selectedSet]);

  const nameTaken = existingSnapshotNames.includes(name);
  // Client-side validation gives a better message than the API's rejection.
  const nameValid = /^[a-z0-9][a-z0-9_.-]*$/.test(name);
  const canCreate = name.length > 0 && nameValid && !nameTaken;

  function toggle(index: string): void {
    setSelected((prev) => (prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index]));
  }

  function selectVisible(): void {
    setSelected((prev) => Array.from(new Set([...prev, ...visible])));
  }

  return (
    <Modal
      title="Create snapshot"
      width="auto"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={styles.secondaryButton} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={styles.primaryButton}
            disabled={!canCreate}
            onClick={() => onCreate(name, { indices: selected, includeGlobalState })}
          >
            Create
          </button>
        </>
      }
    >
      <div className={styles.section}>
        <label className={styles.sectionLabel} htmlFor="snapshot-name">
          Name
        </label>
        <input
          id="snapshot-name"
          className={`${styles.input} ${styles.inputFull}`}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {!nameValid && name.length > 0 && (
          <div className={styles.warning}>
            Snapshot names must be lowercase and may contain only letters, digits, <code>-</code>,{" "}
            <code>_</code> and <code>.</code>
          </div>
        )}
        {nameTaken && <div className={styles.warning}>A snapshot with this name already exists.</div>}
      </div>

      <div className={styles.section}>
        <div className={styles.sectionLabel}>
          Indices{" "}
          {selected.length > 0 ? `(${selected.length} selected)` : "(all — selecting nothing snapshots every index)"}
        </div>
        <input
          className={`${styles.input} ${styles.filterInput}`}
          placeholder="Filter indices…"
          aria-label="Filter indices"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {(hasSystemIndices || visible.length > 0 || selected.length > 0) && (
          <div className={styles.listToolbar}>
            {hasSystemIndices ? (
              <TogglePill pressed={showSystem} onToggle={() => setShowSystem((v) => !v)}>
                Show system indices
              </TogglePill>
            ) : (
              <span />
            )}
            <div className={styles.listActions}>
              {visible.length > 0 && (
                <button type="button" className={styles.listActionButton} onClick={selectVisible}>
                  Select all
                </button>
              )}
              {selected.length > 0 && (
                <button type="button" className={styles.listActionButton} onClick={() => setSelected([])}>
                  Clear
                </button>
              )}
            </div>
          </div>
        )}
        <div className={styles.indexList}>
          {visible.length === 0 && <div className={styles.emptyNote}>No indices match.</div>}
          {visible.map((index) => (
            <TogglePill
              key={index}
              variant="row"
              pressed={selectedSet.has(index)}
              onToggle={() => toggle(index)}
            >
              <span className={styles.indexName}>{index}</span>
            </TogglePill>
          ))}
        </div>
      </div>

      <div className={styles.section}>
        <TogglePill pressed={includeGlobalState} onToggle={() => setIncludeGlobalState((v) => !v)}>
          Include global cluster state
        </TogglePill>
      </div>
    </Modal>
  );
}
