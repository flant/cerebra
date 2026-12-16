import { useMemo } from "react";
import type { IndexSummary, ShardInfo } from "../api/types";
import { isUnparsed } from "../unparsed";
import { HealthBadge } from "./HealthBadge";
import { TruncatedName } from "./TruncatedName";
import { UnparsedValue } from "./UnparsedValue";
import matrix from "./ShardBoard.module.css";
import styles from "./IndexCardList.module.css";

interface Props {
  indexNames: string[];
  indicesByName: Map<string, IndexSummary>;
  shards: ShardInfo[];
  /** Index whose details panel is open. */
  activeIndex: string | null;
  onSelectIndex: (name: string) => void;
}

interface Problems {
  unassigned: number;
  relocating: number;
  initializing: number;
}

/** A count led by a swatch in the style of the matching shard chips, as in the status line above the list. */
function StateNote({ cls, text }: { cls: string; text: string }) {
  return (
    <span className={`${matrix.stateNote} ${cls}`}>
      <span className={matrix.stateSwatch} aria-hidden="true" />
      {text}
    </span>
  );
}

/** The phone form of the Table: one card per index; a tap opens the details, which hold the actions and the shards per node. */
export function IndexCardList({ indexNames, indicesByName, shards, activeIndex, onSelectIndex }: Props) {
  const problems = useMemo(() => {
    const out = new Map<string, Problems>();
    for (const s of shards) {
      if (s.state === "STARTED") continue;
      const p = out.get(s.index) ?? { unassigned: 0, relocating: 0, initializing: 0 };
      if (!s.node || s.state === "UNASSIGNED") p.unassigned += 1;
      else if (s.state === "RELOCATING") p.relocating += 1;
      else if (s.state === "INITIALIZING") p.initializing += 1;
      out.set(s.index, p);
    }
    return out;
  }, [shards]);

  if (indexNames.length === 0) return <div className={styles.empty}>No indices match the current filters.</div>;

  return (
    <ul className={styles.list} data-e2e="index-cards">
      {indexNames.map((name) => {
        const info = indicesByName.get(name);
        const p = problems.get(name);
        const closed = info?.status === "close";
        return (
          <li key={name} className={`${styles.card} ${name === activeIndex ? styles.active : ""}`} aria-current={name === activeIndex ? "true" : undefined}>
            <button type="button" className={styles.cardButton} onClick={() => onSelectIndex(name)} data-index-label={name}>
              <span className={styles.name}>
                <TruncatedName name={name} />
              </span>
              <span className={styles.facts}>
                {info?.serviceIndex && <span className={matrix.serviceBadge}>Cerebra</span>}
                {info && <HealthBadge status={closed ? "close" : info.health} label={closed ? "closed" : info.health} />}
                {info && (
                  <>
                    <span className={styles.fact}>
                      <span className={styles.label}>Size</span>{" "}
                      {closed ? "-" : isUnparsed(info.unparsed, "storeSizeBytes") ? <UnparsedValue /> : info.storeSize}
                    </span>
                    <span className={styles.fact}>
                      <span className={styles.label}>P/R</span> {info.primary}P/{info.replica}R
                    </span>
                    <span
                      className={info.hasSnapshot ? styles.backedUp : styles.noBackup}
                      data-e2e="backup-marker"
                      data-tooltip={info.hasSnapshot ? "Backed up - open the card for the snapshots" : "No snapshot"}
                    >
                      {info.hasSnapshot ? "✓ Backed up" : "No backup"}
                    </span>
                  </>
                )}
                {p && p.unassigned > 0 && <StateNote cls={matrix.stateUnassigned} text={`${p.unassigned} unassigned`} />}
                {p && p.relocating > 0 && <StateNote cls={matrix.stateRelocating} text={`${p.relocating} relocating`} />}
                {p && p.initializing > 0 && <StateNote cls={matrix.stateInitializing} text={`${p.initializing} initializing`} />}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
