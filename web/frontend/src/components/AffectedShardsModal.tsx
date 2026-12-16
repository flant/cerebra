import type { UnassignedPrimaryShard } from "../api/types";
import { Modal } from "./Modal";
import styles from "./AffectedShardsModal.module.css";

function downloadFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function toJSON(shards: UnassignedPrimaryShard[]) {
  return JSON.stringify(shards, null, 2);
}

function csvCell(raw: string | number): string {
  const original = String(raw);
  const safe = /^[=+\-@\t\r]/.test(original) ? `'${original}` : original;
  if (/[",\r\n]/.test(safe) || safe !== original) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

function toCSV(shards: UnassignedPrimaryShard[], showIndex: boolean) {
  const header = showIndex ? "index,shard,unassignedReason" : "shard,unassignedReason";
  const rows = shards.map((s) => {
    const cells = showIndex
      ? [csvCell(s.index ?? ""), csvCell(s.shard), csvCell(s.unassignedReason ?? "")]
      : [csvCell(s.shard), csvCell(s.unassignedReason ?? "")];
    return cells.join(",");
  });
  return [header, ...rows].join("\n");
}

interface Props {
  showIndexColumn: boolean;
  filenameBase: string;
  shards: UnassignedPrimaryShard[];
  onClose: () => void;
}

// Lists all affected shards in a modal; cluster-wide recovery can affect
// hundreds of shards, so showing them separately keeps the confirmation concise.
export function AffectedShardsModal({ showIndexColumn, filenameBase, shards, onClose }: Props) {
  return (
    <Modal title={`Affected shards (${shards.length})`} width={560} onClose={onClose}>
      <div className={styles.downloadButtons}>
        <button
          type="button"
          className={styles.downloadButton}
          onClick={() => downloadFile(`${filenameBase}.json`, toJSON(shards), "application/json")}
        >
          Download JSON
        </button>
        <button
          type="button"
          className={styles.downloadButton}
          onClick={() => downloadFile(`${filenameBase}.csv`, toCSV(shards, showIndexColumn), "text/csv")}
        >
          Download CSV
        </button>
      </div>

      <div className={styles.list}>
        <div className={`${styles.row} ${showIndexColumn ? "" : styles.rowNoIndex} ${styles.rowHeader}`}>
          {showIndexColumn && <span>Index</span>}
          <span>Shard</span>
          <span>Reason</span>
        </div>
        {shards.map((s) => (
          <div key={`${s.index ?? ""}/${s.shard}`} className={`${styles.row} ${showIndexColumn ? "" : styles.rowNoIndex}`}>
            {showIndexColumn && <span className={styles.indexCell}>{s.index}</span>}
            <span>{s.shard}</span>
            <span className={styles.reasonCell}>{s.unassignedReason || "—"}</span>
          </div>
        ))}
      </div>
    </Modal>
  );
}
