import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { type MappingField } from "../mappings";
import { TEMPLATE_SETTING_HINTS } from "../templateSettings";
import { FieldTypePicker } from "./FieldTypePicker";
import styles from "./TemplateBodyEditor.module.css";

const SETTINGS_DATALIST_ID = "template-setting-keys";
const SETTING_HINTS_BY_KEY = new Map(TEMPLATE_SETTING_HINTS.map((hint) => [hint.key, hint]));

export interface SettingRow {
  key: string;
  value: string;
  custom?: boolean;
}

interface Props {
  canEdit: boolean;
  settingsRows: SettingRow[];
  onAddSettingRow: () => void;
  onUpdateSettingRow: (index: number, patch: Partial<SettingRow>) => void;
  onRemoveSettingRow: (index: number) => void;
  mappingFields: MappingField[];
  onAddMappingField: () => void;
  onAddChildMappingField: (parentPath: string) => string;
  onRenameMappingField: (oldPath: string, newPath: string) => void;
  onUpdateMappingField: (path: string, patch: Partial<MappingField>) => void;
  onRemoveMappingField: (path: string) => void;
}

// :last-of-type matches among siblings, and each row's input is an only
// child - so every row would qualify and the first would win.
function focusLast(container: HTMLElement | null, selector: string): void {
  const matches = container?.querySelectorAll<HTMLInputElement>(selector);
  if (matches?.length) focusRow(matches[matches.length - 1]);
}

function focusRow(input: HTMLInputElement | null) {
  input?.focus({ preventScroll: true });
  input?.scrollIntoView({ block: "center" });
}

// A child is spliced in after its parent's descendants, not appended, so
// focusLast would land on the wrong row. data-path, not React's value prop,
// which a CSS attribute selector cannot rely on reflecting.
function focusPath(container: HTMLElement | null, path: string): void {
  if (container) focusRow(container.querySelector<HTMLInputElement>(`[data-path="${CSS.escape(path)}"]`));
}

/**
 * The settings and mappings editors, shared by the index and component
 * template modals - both save a "template" object of the same shape.
 */
export function TemplateBodyEditor({
  canEdit,
  settingsRows,
  onAddSettingRow,
  onUpdateSettingRow,
  onRemoveSettingRow,
  mappingFields,
  onAddMappingField,
  onAddChildMappingField,
  onRenameMappingField,
  onUpdateMappingField,
  onRemoveMappingField,
}: Props) {
  const settingsTableRef = useRef<HTMLDivElement>(null);
  const mappingsTableRef = useRef<HTMLDivElement>(null);
  const prevSettingsCount = useRef(settingsRows.length);
  const prevMappingsCount = useRef(mappingFields.length);
  // Set by "+" before the parent re-renders: the effect below focuses this
  // path, since a child is spliced in rather than appended.
  const focusChildPath = useRef<string | null>(null);

  // Focuses the row the add buttons just made, on a genuine grow only - a
  // removal would otherwise steal focus from elsewhere in the form.
  useLayoutEffect(() => {
    if (settingsRows.length > prevSettingsCount.current) {
      focusLast(settingsTableRef.current, '[aria-label="Setting key"]');
    }
    prevSettingsCount.current = settingsRows.length;
  }, [settingsRows.length]);

  useLayoutEffect(() => {
    if (mappingFields.length > prevMappingsCount.current) {
      if (focusChildPath.current) {
        focusPath(mappingsTableRef.current, focusChildPath.current);
        focusChildPath.current = null;
      } else {
        focusLast(mappingsTableRef.current, '[aria-label="Field path"]');
      }
    }
    prevMappingsCount.current = mappingFields.length;
  }, [mappingFields.length]);

  return (
    <>
      <section className={styles.section}>
        <div className={`${styles.sectionHeader} ${canEdit ? styles.stickyHeader : ""}`}>
          <span className={styles.sectionTitle}>Settings</span>
          {canEdit && (
            <button type="button" className={styles.addButton} onClick={onAddSettingRow}>
              + Add setting
            </button>
          )}
        </div>
        {settingsRows.length === 0 && <p className={styles.sectionEmpty}>No explicit settings.</p>}
        {settingsRows.length > 0 && (
          <div className={styles.settingsTable} ref={settingsTableRef}>
            {settingsRows.map((row, i) => {
              const known = SETTING_HINTS_BY_KEY.get(row.key);
              const isKnownValue = known?.enum?.includes(row.value) ?? false;
              const isCustom = Boolean(row.custom) || (!isKnownValue && row.value !== "");
              return (
                <div key={i} className={styles.settingRow}>
                  <div className={styles.settingKeyStack}>
                    <input
                      className={styles.settingKeyInput}
                      list={SETTINGS_DATALIST_ID}
                      value={row.key}
                      onChange={(e) => onUpdateSettingRow(i, { key: e.target.value, custom: false })}
                      placeholder="index.number_of_shards"
                      disabled={!canEdit}
                      aria-label="Setting key"
                    />
                    {known && (
                      <span className={styles.settingHint}>
                        {known.hint} <span className={styles.settingKind}>({known.kind})</span>
                      </span>
                    )}
                  </div>
                  {known?.enum ? (
                    <>
                      <select
                        className={styles.settingValueInput}
                        value={isCustom ? "__other__" : row.value}
                        onChange={(e) => {
                          if (e.target.value === "__other__") {
                            onUpdateSettingRow(i, { value: isKnownValue ? "" : row.value, custom: true });
                          } else {
                            onUpdateSettingRow(i, { value: e.target.value, custom: false });
                          }
                        }}
                        disabled={!canEdit}
                        aria-label="Setting value"
                      >
                        <option value="" disabled>
                          Select…
                        </option>
                        {known.enum.map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))}
                        <option value="__other__">Other…</option>
                      </select>
                      {isCustom && (
                        <input
                          className={styles.settingValueInput}
                          value={row.value}
                          onChange={(e) => onUpdateSettingRow(i, { value: e.target.value, custom: true })}
                          placeholder="value"
                          disabled={!canEdit}
                          aria-label="Custom setting value"
                        />
                      )}
                    </>
                  ) : (
                    <input
                      className={styles.settingValueInput}
                      value={row.value}
                      onChange={(e) => onUpdateSettingRow(i, { value: e.target.value })}
                      disabled={!canEdit}
                      aria-label="Setting value"
                    />
                  )}
                  {canEdit && (
                    <div className={styles.rowButtons}>
                      <button
                        type="button"
                        className={styles.removeRowButton}
                        onClick={() => onRemoveSettingRow(i)}
                        aria-label={`Remove setting ${row.key || i}`}
                      >
                        ×
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className={styles.section}>
        <div className={`${styles.sectionHeader} ${canEdit ? styles.stickyHeader : ""}`}>
          <span className={styles.sectionTitle}>Mappings</span>
          {canEdit && (
            <button type="button" className={styles.addButton} onClick={onAddMappingField}>
              + Add field
            </button>
          )}
        </div>
        {mappingFields.length === 0 && <p className={styles.sectionEmpty}>No explicit mappings.</p>}
        {mappingFields.length > 0 && (
          <div className={styles.settingsTable} ref={mappingsTableRef}>
            {mappingFields.map((field, i) => {
              const depth = field.path.split(".").length - 1;
              return (
                // i, not field.path: the first input edits the path, so
                // keying on it remounted the input and dropped focus on every
                // keystroke - same reason settingRow keys on its index.
                <div key={i} className={styles.mappingRow} style={{ "--indent": `${depth * 16}px` } as CSSProperties}>
                  <input
                    className={styles.settingKeyInput}
                    data-path={field.path}
                    value={field.path}
                    onChange={(e) => onRenameMappingField(field.path, e.target.value)}
                    placeholder="field.path"
                    disabled={!canEdit}
                    aria-label="Field path"
                  />
                  <FieldTypePicker
                    value={field.type}
                    disabled={!canEdit}
                    onChange={(type) => onUpdateMappingField(field.path, { type })}
                  />
                  {canEdit && (
                    <div className={styles.rowButtons}>
                      {(field.type === "object" || field.type === "nested") && (
                        <button
                          type="button"
                          className={styles.addChildButton}
                          onClick={() => {
                            focusChildPath.current = onAddChildMappingField(field.path);
                          }}
                          aria-label={`Add field under ${field.path}`}
                          data-tooltip="Add a field under this one"
                        >
                          +
                        </button>
                      )}
                      <button
                        type="button"
                        className={styles.removeRowButton}
                        onClick={() => onRemoveMappingField(field.path)}
                        aria-label={`Remove field ${field.path}`}
                      >
                        ×
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <datalist id={SETTINGS_DATALIST_ID}>
        {TEMPLATE_SETTING_HINTS.map((h) => (
          <option key={h.key} value={h.key}>
            {h.hint}
          </option>
        ))}
      </datalist>
    </>
  );
}
