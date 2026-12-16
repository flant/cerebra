import { useState } from "react";
import type { UnassignedPrimaryShard } from "../api/types";
import { AffectedShardsModal } from "./AffectedShardsModal";
import { ConfirmDialog } from "./ConfirmDialog";
import styles from "./RecoverUnassignedModal.module.css";

const CONFIRM_PHRASE = "I understand the risks and want to continue";

interface Props {
  // "cluster" = every shard has its index; "index" = single index.
  scope: "index" | "cluster";
  // Index name, only meaningful when scope is "index".
  indexName?: string;
  shards: UnassignedPrimaryShard[];
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function RecoverUnassignedModal({ scope, indexName, shards, busy, onConfirm, onCancel }: Props) {
  const [showList, setShowList] = useState(false);
  const showIndexColumn = scope === "cluster";
  const filenameBase = scope === "cluster" ? "unassigned-shards" : `unassigned-shards-${indexName}`;
  const affectedIndexCount = new Set(shards.map((s) => s.index ?? indexName)).size;

  const message = (
    <>
      <p className={styles.intro}>
        {shards.length} primary shard{shards.length === 1 ? "" : "s"}
        {showIndexColumn ? ` across ${affectedIndexCount} index${affectedIndexCount === 1 ? "" : "es"}` : ` of "${indexName}"`}{" "}
        {shards.length === 1 ? "has" : "have"} no live copy on any node. Each will be re-allocated as a new, empty
        primary on a data node that matches the tier preference and node-name exclusions. This discards the data held by
        those primaries, including any copy on an offline node that later rejoins.
      </p>

      <button type="button" className={styles.viewListButton} onClick={() => setShowList(true)}>
        View {shards.length} affected shard{shards.length === 1 ? "" : "s"} →
      </button>
    </>
  );

  return (
    <>
      <ConfirmDialog
        title="Recover unassigned shards"
        message={message}
        confirmLabel="Recover (accept data loss)"
        danger
        busy={busy}
        confirmText={CONFIRM_PHRASE}
        width={440}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
      {showList && (
        <AffectedShardsModal
          showIndexColumn={showIndexColumn}
          filenameBase={filenameBase}
          shards={shards}
          onClose={() => setShowList(false)}
        />
      )}
    </>
  );
}
