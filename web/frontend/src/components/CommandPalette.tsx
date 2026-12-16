import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { Overview } from "../api/types";
import { useMe } from "../hooks/useMeContext";
import { Modal } from "./Modal";
import { NAV_ITEMS } from "./navItems";
import styles from "./CommandPalette.module.css";

interface Props {
  host: string;
  onOpenClusterSettings: () => void;
  onClose: () => void;
}

interface CommandItem {
  id: string;
  group: "Actions" | "Indices" | "Nodes";
  label: string;
  meta?: string;
  run: () => void;
}

export function CommandPalette({ host, onOpenClusterSettings, onClose }: Props) {
  const navigate = useNavigate();
  const { can } = useMe();
  const canReadCluster = can("cluster:read");
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [overview, setOverview] = useState<Overview | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!canReadCluster) return;
    let cancelled = false;
    api
      .overview(host)
      .then((data) => {
        if (!cancelled) setOverview(data);
      })
      .catch(() => {
        // Navigation works even if overview lookup fails.
      });
    return () => {
      cancelled = true;
    };
  }, [host, canReadCluster]);

  const items = useMemo<CommandItem[]>(() => {
    const base = `/${encodeURIComponent(host)}`;
    const list: CommandItem[] = [
      // Pages in the nav are automatically reachable here too.
      ...NAV_ITEMS.filter(({ permission }) => can(permission)).map((item) => ({
        id: `nav-${item.to}`,
        group: "Actions" as const,
        label: `Go to ${item.label}`,
        meta: item.hint,
        run: () => void navigate(`${base}/${item.to}`),
      })),
    ];
    if (canReadCluster) {
      list.push({
        id: "action-settings",
        group: "Actions",
        label: "Open cluster settings",
        meta: "Watermarks & recovery",
        run: () => onOpenClusterSettings(),
      });
    }

    if (overview) {
      for (const node of overview.nodes) {
        list.push({
          id: `node:${node.name}`,
          group: "Nodes",
          label: node.name,
          meta: `${Math.round(node.diskUsedPercent)}% disk · ${node.shards} shards`,
          run: () => void navigate(`${base}/overview?node=${encodeURIComponent(node.name)}`),
        });
      }
      const sortedIndices = [...overview.indices].sort((a, b) => b.storeSizeBytes - a.storeSizeBytes);
      for (const idx of sortedIndices) {
        list.push({
          id: `index:${idx.name}`,
          group: "Indices",
          label: idx.name,
          meta: `${idx.storeSize} · ${idx.primary}P/${idx.replica}R`,
          run: () => void navigate(`${base}/overview?index=${encodeURIComponent(idx.name)}`),
        });
      }
    }
    return list;
  }, [host, navigate, onOpenClusterSettings, overview, can, canReadCluster]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return items.slice(0, 14);
    return items
      .filter((item) => item.label.toLowerCase().includes(needle) || item.meta?.toLowerCase().includes(needle))
      .slice(0, 20);
  }, [items, query]);

  const clampedIndex = Math.min(activeIndex, Math.max(0, filtered.length - 1));

  function execute(item: CommandItem) {
    onClose();
    item.run();
  }

  return (
    <Modal width={560} onClose={onClose}>
      <div className={styles.palette}>
        <div className={styles.inputRow}>
          <input
            ref={inputRef}
            className={styles.input}
            placeholder="Jump to index, node, or action…"
            aria-label="Command palette search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((i) => (filtered.length === 0 ? 0 : (i + 1) % filtered.length));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((i) => (filtered.length === 0 ? 0 : (i - 1 + filtered.length) % filtered.length));
              } else if (e.key === "Enter" && filtered[clampedIndex]) {
                e.preventDefault();
                execute(filtered[clampedIndex]);
              }
            }}
          />
          <button type="button" className={styles.escButton} onClick={onClose} aria-label="Close">
            Esc
          </button>
        </div>
        <div className={styles.list} role="listbox" aria-label="Search results">
          {filtered.length === 0 && <div className={styles.empty}>No matching commands, indices, or nodes.</div>}
          {filtered.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={idx === clampedIndex}
              className={`${styles.item} ${idx === clampedIndex ? styles.itemActive : ""}`}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => execute(item)}
            >
              <span className={styles.groupBadge}>{item.group}</span>
              <span className={styles.label}>{item.label}</span>
              {item.meta && <span className={styles.meta}>{item.meta}</span>}
              <span className={styles.enter} aria-hidden="true">
                ↵
              </span>
            </button>
          ))}
        </div>
        <div className={styles.hint}>↑↓ navigate · ↵ select · esc close</div>
      </div>
    </Modal>
  );
}
