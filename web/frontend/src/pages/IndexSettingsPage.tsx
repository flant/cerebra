import { useEffect, useMemo, useState } from "react";
import { api, ApiRequestError } from "../api/client";
import { SettingsDialog } from "../components/SettingsDialog";
import type { Change } from "../components/PendingChanges";
import { diffEdits, filterKeys, groupKeysBySegment } from "../settings";
import { TEMPLATE_SETTING_HINTS } from "../templateSettings";
import { useMe } from "../hooks/useMeContext";
import styles from "./IndexSettingsPage.module.css";

const SETTING_HINTS: Record<string, string> = Object.fromEntries(
  TEMPLATE_SETTING_HINTS.map((h) => [h.key, `${h.hint} (${h.kind})`]),
);

const SETTING_ENUMS: Record<string, string[]> = Object.fromEntries(
  TEMPLATE_SETTING_HINTS.filter((h) => h.enum).map((h) => [h.key, h.enum as string[]]),
);

// ES static settings (hand-maintained from ES docs). Missing static settings just fail on save.
// A per-key backend flag would fix the error message.
const IMMUTABLE_KEY_SUFFIXES = [
  "uuid",
  "creation_date",
  "provided_name",
  "version.created",
  "number_of_shards",
  "legacy.version",
];

function isImmutable(key: string): boolean {
  return IMMUTABLE_KEY_SUFFIXES.some((suffix) => key.endsWith(suffix));
}

export function IndexSettingsModal({
  host,
  indexName,
  serviceIndex,
  onClose,
}: {
  host: string;
  indexName: string;
  serviceIndex?: boolean;
  onClose: () => void;
}) {
  const { can } = useMe();
  const canEdit = !serviceIndex && can("index:settings:write");

  const [original, setOriginal] = useState<Record<string, string> | null>(null);
  const [defaults, setDefaults] = useState<Record<string, string>>({});
  const [edited, setEdited] = useState<Record<string, string>>({});
  const [showDefaults, setShowDefaults] = useState(false);
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!host || !indexName) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    api
      .getIndexSettings(host, indexName, showDefaults)
      .then((data) => {
        if (cancelled) return;
        const entry = data[indexName];
        // Only user edits survive a refetch. Untouched values follow the cluster.
        setOriginal(entry?.settings ?? {});
        setDefaults(entry?.defaults ?? {});
      })
      .catch((err) => !cancelled && setLoadError(err instanceof ApiRequestError ? err.message : "Failed to load"))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [host, indexName, showDefaults]);

  const displayedSettings = useMemo(() => {
    if (!original) return null;
    if (!showDefaults) return original;
    // defaults only has keys not in original; merge with original taking precedence.
    return { ...defaults, ...original };
  }, [original, defaults, showDefaults]);

  const filteredKeys = useMemo(() => {
    if (!displayedSettings) return null;
    return filterKeys(Object.keys(displayedSettings).sort((a, b) => a.localeCompare(b)), filter);
  }, [displayedSettings, filter]);

  const groups = useMemo(
    () => (filteredKeys ? groupKeysBySegment(filteredKeys, 1) : null),
    [filteredKeys],
  );

  const changes = useMemo<Change[]>(
    () => (displayedSettings ? diffEdits(edited, (key) => displayedSettings[key]) : []),
    [displayedSettings, edited],
  );
  const changedKeys = useMemo(() => new Set(changes.map((c) => c.path)), [changes]);

  function edit(key: string, value: string) {
    setEdited((prev) => {
      const next = { ...prev };
      if (value === displayedSettings?.[key]) delete next[key];
      else next[key] = value;
      return next;
    });
  }

  async function handleSave() {
    const payload: Record<string, string> = {};
    for (const change of changes) payload[change.path] = change.newValue;

    await api.updateIndexSettings(host, indexName, payload);
    setOriginal((prev) => (prev ? { ...prev, ...payload } : prev));
  }

  return (
    <SettingsDialog
      title={<span className={styles.indexName}>{indexName}</span>}
      loading={loading}
      loadError={loadError}
      filter={displayedSettings ? filter : undefined}
      onFilter={setFilter}
      showDefaults={showDefaults}
      onToggleDefaults={() => setShowDefaults((v) => !v)}
      changes={changes}
      reserveFooter
      onSave={canEdit && host && indexName ? handleSave : undefined}
      onClose={onClose}
    >
      {groups && groups.size === 0 && <p className={styles.noResults}>No settings match "{filter}".</p>}

      {groups && groups.size > 0 && (
        <div className={styles.table}>
          {Array.from(groups.entries()).map(([group, keys]) => (
            <div key={group} className={styles.group}>
              <div className={styles.groupHeader}>{group}</div>
              {keys.map((key) => {
                const changed = changedKeys.has(key);
                const readOnly = isImmutable(key) || !canEdit;
                const hint = SETTING_HINTS[key];
                const enumValues = SETTING_ENUMS[key];
                const value = edited[key] ?? displayedSettings?.[key] ?? "";
                const isKnownValue = enumValues?.includes(value) ?? false;
                return (
                  <div key={key} className={styles.row}>
                    <div className={styles.keyStack}>
                      <span className={`${styles.key} ${changed ? styles.keyChanged : ""}`}>{key}</span>
                      {hint && <span className={styles.keyHint}>{hint}</span>}
                    </div>
                    {readOnly ? (
                      <span className={styles.readOnlyValue}>{displayedSettings?.[key]}</span>
                    ) : enumValues ? (
                      <div className={styles.valueStack}>
                        <select
                          className={`${styles.valueInput} ${changed ? styles.valueInputChanged : ""}`}
                          value={isKnownValue || value === "" ? value : "__other__"}
                          onChange={(e) => edit(key, e.target.value === "__other__" ? "" : e.target.value)}
                          aria-label={key}
                        >
                          <option value="" disabled>
                            Select…
                          </option>
                          {enumValues.map((v) => (
                            <option key={v} value={v}>
                              {v}
                            </option>
                          ))}
                          <option value="__other__">Other…</option>
                        </select>
                        {!isKnownValue && value !== "" && (
                          <input
                            className={`${styles.valueInput} ${changed ? styles.valueInputChanged : ""}`}
                            value={value}
                            onChange={(e) => edit(key, e.target.value)}
                            placeholder="value"
                            aria-label={`${key} (custom value)`}
                          />
                        )}
                      </div>
                    ) : (
                      <input
                        className={`${styles.valueInput} ${changed ? styles.valueInputChanged : ""}`}
                        value={value}
                        onChange={(e) => edit(key, e.target.value)}
                        aria-label={key}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </SettingsDialog>
  );
}
