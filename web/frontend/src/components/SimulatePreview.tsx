import { useState } from "react";
import { stringify } from "lossless-json";
import { api, ApiRequestError } from "../api/client";
import type { IndexTemplateDetail, SimulateIndexTemplateResult } from "../api/types";
import { flattenMappings } from "../mappings";
import styles from "./SimulatePreview.module.css";

interface Props {
  host: string;
  /** The name to simulate under - the template being edited, or its typed-so-far name while creating one. */
  templateName: string;
  /** The current in-editor draft, unsaved changes included. */
  draft: IndexTemplateDetail;
  /** Disable preview when a typed template name is invalid. */
  disabled?: boolean;
}

function formatSettingValue(value: unknown): string {
  return typeof value === "string" ? value : stringify(value) ?? String(value);
}

/**
 * What _index_template/_simulate resolves the draft to: the settings and
 * mappings a matching index would get once composed_of merges, without
 * saving. Each click re-simulates, since the draft may have changed.
 */
export function SimulatePreview({ host, templateName, draft, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SimulateIndexTemplateResult | null>(null);

  async function runPreview(): Promise<void> {
    setOpen(true);
    setLoading(true);
    setError(null);
    try {
      const data = await api.simulateIndexTemplate(host, templateName.trim() || "preview-template", draft);
      setResult(data);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "Failed to simulate");
      setResult(null);
    } finally {
      setLoading(false);
    }
  }

  const settingsEntries = Object.entries(result?.template.settings ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const mappingFields = flattenMappings(result?.template.mappings as Record<string, unknown> | undefined);

  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <span className={styles.sectionTitle}>Preview</span>
        <button type="button" className={styles.previewButton} onClick={runPreview} disabled={loading || disabled}>
          {loading ? "Simulating…" : open ? "Re-run preview" : "Preview effective settings"}
        </button>
      </div>

      {open && (
        <div className={styles.result} data-e2e="simulate-preview-result">
          {error && <p className={styles.error}>{error}</p>}

          {!error && result && (
            <>
              <p className={styles.note}>
                Effective settings and mappings for a matching index, with composed_of merges.
              </p>

              <div className={styles.subsection}>
                <span className={styles.subsectionTitle}>Settings</span>
                {settingsEntries.length === 0 ? (
                  <p className={styles.empty}>No effective settings.</p>
                ) : (
                  <div className={styles.rows}>
                    {settingsEntries.map(([key, value]) => (
                      <div key={key} className={styles.row}>
                        <span className={styles.key}>{key}</span>
                        <span className={styles.value}>{formatSettingValue(value)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className={styles.subsection}>
                <span className={styles.subsectionTitle}>Mappings</span>
                {mappingFields.length === 0 ? (
                  <p className={styles.empty}>No effective mappings.</p>
                ) : (
                  <div className={styles.rows}>
                    {mappingFields.map((f) => (
                      <div key={f.path} className={styles.row}>
                        <span className={styles.key}>{f.path}</span>
                        <span className={styles.value}>{f.type}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {result.overlapping && result.overlapping.length > 0 && (
                <div className={styles.subsection}>
                  <span className={styles.subsectionTitle}>Overlapping templates</span>
                  <p className={styles.note}>
                    These existing templates also match the same patterns.
                  </p>
                  <div className={styles.rows}>
                    {result.overlapping.map((o) => (
                      <div key={o.name} className={styles.row}>
                        <span className={styles.key}>{o.name}</span>
                        <span className={styles.value}>{o.indexPatterns.join(", ")}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
