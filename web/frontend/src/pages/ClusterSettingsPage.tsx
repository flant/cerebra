import { Fragment, useEffect, useMemo, useState } from "react";
import { api, ApiRequestError } from "../api/client";
import { SettingsDialog } from "../components/SettingsDialog";
import type { Change } from "../components/PendingChanges";
import { diffEdits, filterKeys, groupKeysBySegment } from "../settings";
import { useMe } from "../hooks/useMeContext";
import styles from "./IndexSettingsPage.module.css";

type Scope = "persistent" | "transient";

interface PinnedSettingMeta {
  hint: string;
  options?: readonly string[];
}

const PINNED_META: Record<string, PinnedSettingMeta> = {
  "cluster.routing.allocation.enable": {
    hint: "Controls which shard types the cluster may allocate",
    options: ["all", "primaries", "new_primaries", "none"],
  },
  "cluster.routing.allocation.disk.threshold_enabled": {
    hint: "Enforce disk watermark thresholds during shard allocation",
    options: ["true", "false"],
  },
  "indices.recovery.max_bytes_per_sec": {
    hint: "Max per-node recovery throughput (e.g. 40mb, 100mb)",
  },
  "cluster.routing.allocation.cluster_concurrent_rebalance": {
    hint: "Max concurrent shard rebalances cluster-wide",
  },
  "cluster.routing.allocation.disk.watermark.low": {
    hint: "Stop allocating new shards to a node above this disk usage (e.g. 80%)",
  },
  "cluster.routing.allocation.disk.watermark.high": {
    hint: "Relocate existing shards away from a node above this disk usage (e.g. 85%)",
  },
  "cluster.routing.allocation.node_concurrent_incoming_recoveries": {
    hint: "Concurrent incoming shard recoveries allowed per node",
  },
  "cluster.routing.allocation.node_concurrent_outgoing_recoveries": {
    hint: "Concurrent outgoing shard recoveries allowed per node",
  },
  "cluster.routing.allocation.node_concurrent_recoveries": {
    hint: "Total concurrent recoveries (incoming + outgoing) per node",
  },
  "cluster.routing.allocation.node_initial_primaries_recoveries": {
    hint: "Concurrent primary recoveries from local disk on node start",
  },
};

// High-priority settings shown first (disk fill, recovery speed) even when showing defaults.
const PINNED_KEYS = Object.keys(PINNED_META);

interface SettingRow {
  key: string;
  scope: Scope;
  value: string;
  isDefault: boolean;
}

// <wbr> after dots and underscores enables wrapping between segments (overflow-wrap breaks mid-word).
function BreakableKey({ name }: { name: string }) {
  return (
    <>
      {name.split(/(?<=[._])/).map((part, i) => (
        <Fragment key={i}>
          {i > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </>
  );
}

function SettingRowView({
  row,
  changed,
  value,
  onChange,
  readOnly,
  meta,
}: {
  row: SettingRow;
  changed: boolean;
  value: string;
  onChange: (value: string) => void;
  readOnly: boolean;
  meta?: PinnedSettingMeta;
}) {
  const options = meta?.options;
  const useSelect = !readOnly && options && (value === "" || options.includes(value));

  return (
    <div className={styles.row}>
      <div className={styles.keyStack}>
        <span className={`${styles.key} ${changed ? styles.keyChanged : ""}`}>
          <BreakableKey name={row.key} />
          {!row.isDefault && <span className={styles.scopeTag}>{row.scope}</span>}
        </span>
        {meta?.hint && <span className={styles.keyHint}>{meta.hint}</span>}
      </div>
      {readOnly ? (
        <span className={styles.readOnlyValue}>{value}</span>
      ) : useSelect ? (
        <select
          className={`${styles.valueInput} ${changed ? styles.valueInputChanged : ""}`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label={row.key}
        >
          {value === "" && <option value="">(default)</option>}
          {options.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      ) : (
        <input
          className={`${styles.valueInput} ${changed ? styles.valueInputChanged : ""}`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label={row.key}
        />
      )}
    </div>
  );
}

export function ClusterSettingsModal({ host, onClose }: { host: string; onClose: () => void }) {
  const { can } = useMe();
  const canEdit = can("cluster:settings:write");

  const [persistent, setPersistent] = useState<Record<string, string>>({});
  const [transient, setTransient] = useState<Record<string, string>>({});
  const [defaults, setDefaults] = useState<Record<string, string>>({});
  const [pinnedDefaults, setPinnedDefaults] = useState<Record<string, string>>({});
  const [edited, setEdited] = useState<Record<string, string>>({});
  const [showDefaults, setShowDefaults] = useState(false);
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!host) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    api
      .getClusterSettings(host, showDefaults)
      .then((data) => {
        if (cancelled) return;
        setPersistent(data.persistent ?? {});
        setTransient(data.transient ?? {});
        setDefaults(data.defaults ?? {});
      })
      .catch((err) => !cancelled && setLoadError(err instanceof ApiRequestError ? err.message : "Failed to load"))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [host, showDefaults]);

  // Pinned rows need their default even when "Show defaults" is off and the
  // main request didn't ask ES for any. Skipped once it's on, since that
  // request's `defaults` already covers every pinned key.
  useEffect(() => {
    if (!host || showDefaults) {
      return;
    }
    let cancelled = false;
    api
      .getClusterSettings(host, true)
      .then((data) => {
        if (cancelled) return;
        const pinned: Record<string, string> = {};
        for (const key of PINNED_KEYS) {
          if (data.defaults?.[key] !== undefined) {
            pinned[key] = data.defaults[key];
          }
        }
        setPinnedDefaults(pinned);
      })
      .catch(() => {
        // Non-critical: pinned rows with no explicit value just won't show
        // a default until "Show defaults" is turned on.
      });
    return () => {
      cancelled = true;
    };
  }, [host, showDefaults]);

  // Match the cluster's effective precedence when displaying and editing a key.
  const rows = useMemo<SettingRow[]>(() => {
    const map = new Map<string, SettingRow>();
    if (showDefaults) {
      Object.entries(defaults).forEach(([key, value]) => {
        map.set(key, { key, scope: "persistent", value, isDefault: true });
      });
    }
    Object.entries(persistent).forEach(([key, value]) => {
      map.set(key, { key, scope: "persistent", value, isDefault: false });
    });
    Object.entries(transient).forEach(([key, value]) => {
      map.set(key, { key, scope: "transient", value, isDefault: false });
    });
    return Array.from(map.values()).sort((a, b) => a.key.localeCompare(b.key));
  }, [persistent, transient, defaults, showDefaults]);

  const rowsByKey = useMemo(() => new Map(rows.map((r) => [r.key, r])), [rows]);

  // Pinned rows, independent of the main table's filter/showDefaults state. A
  // pinned key with an explicit value reuses that row's value and scope, so
  // editing it here and in the table below stay in sync; one without falls
  // back to pinnedDefaults (or defaults, once showDefaults has loaded them).
  // Several (exclude/include/require._ip etc.) have no ES default at all —
  // unset, not empty — and still show here with an empty input, since setting
  // them from blank is the point of pinning them.
  const pinnedRows = useMemo<SettingRow[]>(() => {
    return PINNED_KEYS.map((key) => {
      const existing = rowsByKey.get(key);
      if (existing) return existing;
      const fallback = defaults[key] ?? pinnedDefaults[key];
      return { key, scope: "persistent" as Scope, value: fallback ?? "", isDefault: true };
    });
  }, [rowsByKey, defaults, pinnedDefaults]);

  const pinnedKeySet = useMemo(() => new Set(PINNED_KEYS), []);

  // Pinned keys are shown once, in the Quick access section above — left in
  // here too they'd just show the same row twice.
  const filteredKeys = useMemo(
    () =>
      filterKeys(
        rows.filter((r) => !pinnedKeySet.has(r.key)).map((r) => r.key),
        filter,
      ),
    [rows, filter, pinnedKeySet],
  );

  const groups = useMemo(() => groupKeysBySegment(filteredKeys, 0), [filteredKeys]);

  const pinnedRowsByKey = useMemo(() => new Map(pinnedRows.map((r) => [r.key, r])), [pinnedRows]);

  const changes = useMemo<Change[]>(
    () => diffEdits(edited, (key) => (rowsByKey.get(key) ?? pinnedRowsByKey.get(key))?.value),
    [rowsByKey, pinnedRowsByKey, edited],
  );
  const changedKeys = useMemo(() => new Set(changes.map((c) => c.path)), [changes]);

  async function handleSave() {
    const persistentPayload: Record<string, string> = {};
    const transientPayload: Record<string, string> = {};
    for (const change of changes) {
      const row = rowsByKey.get(change.path) ?? pinnedRowsByKey.get(change.path);
      const scope: Scope = row?.isDefault ? "persistent" : (row?.scope ?? "persistent");
      if (scope === "persistent") persistentPayload[change.path] = change.newValue;
      else transientPayload[change.path] = change.newValue;
    }

    await api.updateClusterSettings(host, { persistent: persistentPayload, transient: transientPayload });
    setPersistent((prev) => ({ ...prev, ...persistentPayload }));
    setTransient((prev) => ({ ...prev, ...transientPayload }));
  }

  return (
    <SettingsDialog
      title="Cluster settings"
      loading={loading}
      loadError={loadError}
      filter={filter}
      onFilter={setFilter}
      showDefaults={showDefaults}
      onToggleDefaults={() => setShowDefaults((v) => !v)}
      changes={changes}
      onSave={host ? handleSave : undefined}
      onClose={onClose}
    >
      {/* Hidden while filtering: Quick access is a shortcut to frequently
          used settings, and leaving it up during a search put rows on screen
          that didn't match — next to a "no settings match" message. */}
      {!loading && !loadError && !filter.trim() && pinnedRows.length > 0 && (
        <div className={styles.table}>
          <div className={styles.group}>
            <div className={styles.groupHeader}>Quick access — watermarks &amp; recovery</div>
            {pinnedRows.map((row) => (
              <SettingRowView
                key={row.key}
                row={row}
                changed={changedKeys.has(row.key)}
                value={edited[row.key] ?? row.value}
                onChange={(value) => setEdited((prev) => ({ ...prev, [row.key]: value }))}
                readOnly={!canEdit}
                meta={PINNED_META[row.key]}
              />
            ))}
          </div>
        </div>
      )}

      {!loading && !loadError && groups.size === 0 && (
        <p className={styles.noResults}>
          {filter.trim()
            ? `No settings match "${filter}".`
            : showDefaults
              ? "No settings found."
              : "No explicitly set settings — turn on \"Show defaults\" to see every setting."}
        </p>
      )}

      {!loading && !loadError && groups.size > 0 && (
        <div className={styles.table}>
          {Array.from(groups.entries()).map(([group, keys]) => (
            <div key={group} className={styles.group}>
              <div className={styles.groupHeader}>{group}</div>
              {keys.map((key) => {
                const row = rowsByKey.get(key)!;
                return (
                  <SettingRowView
                    key={key}
                    row={row}
                    changed={changes.some((c) => c.path === key)}
                    value={edited[key] ?? row.value}
                    onChange={(value) => setEdited((prev) => ({ ...prev, [key]: value }))}
                    readOnly={!canEdit}
                  />
                );
              })}
            </div>
          ))}
        </div>
      )}
    </SettingsDialog>
  );
}
