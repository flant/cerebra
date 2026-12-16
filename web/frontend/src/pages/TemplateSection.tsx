import { useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { ApiRequestError } from "../api/client";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Toast } from "../components/Toast";
import { useMe } from "../hooks/useMeContext";
import type { TemplateModalProps } from "../hooks/useTemplateEditor";
import styles from "./TemplatesPage.module.css";

interface Props<T> {
  host: string;
  kind: "index" | "component";
  initialEdit?: string | null;
  list: (host: string) => Promise<T[]>;
  remove: (host: string, name: string) => Promise<unknown>;
  deleteMessage: (name: string, template?: T) => string;
  matchesPattern?: (template: T, needle: string) => boolean;
  Editor: ComponentType<TemplateModalProps>;
  columns: string[];
  children: (template: T) => ReactNode;
}

export function TemplateSection<T extends { name: string }>({
  host, kind, initialEdit = null, list, remove, deleteMessage, matchesPattern, Editor, columns, children,
}: Props<T>) {
  const component = kind === "component";
  const label = component ? "component template" : "template";
  const prefix = component ? "component-template" : "template";
  const { can } = useMe();
  const canWrite = can("index:template:write");

  const [templates, setTemplates] = useState<T[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [editing, setEditing] = useState<string | null>(initialEdit);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; kind: "error" | "success" } | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    list(host)
      .then(setTemplates)
      .catch((err) => setLoadError(err instanceof ApiRequestError ? err.message : "Failed to load"))
      .finally(() => setLoading(false));
  }, [host, list]);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    if (!templates) return null;
    const needle = filter.trim().toLowerCase();
    if (!needle) return templates;
    return templates.filter((t) => t.name.toLowerCase().includes(needle) || matchesPattern?.(t, needle));
  }, [templates, filter, matchesPattern]);

  async function handleDelete(name: string) {
    try {
      await remove(host, name);
      setDeleting(null);
      setToast({ text: `Deleted ${label} "${name}".`, kind: "success" });
      load();
    } catch (err) {
      setToast({ text: err instanceof ApiRequestError ? err.message : "Failed to delete", kind: "error" });
    }
  }

  function closeEditor() {
    setEditing(null);
    setCreating(false);
  }

  return (
    <div>
      <div className={styles.toolbar}>
        <input
          className={styles.filterInput}
          placeholder={component ? "Filter component templates…" : "Filter templates or patterns…"}
          aria-label={`Filter ${kind} templates`}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {canWrite && (
          <button type="button" className={styles.newButton} onClick={() => setCreating(true)}>
            New {label}
          </button>
        )}
      </div>

      {loading && <p className={styles.loading}>Loading {label}s…</p>}
      {loadError && <p className={styles.error}>{loadError}</p>}

      {!loading && !loadError && filtered && filtered.length === 0 && (
        <p className={styles.noResults}>
          {filter.trim() ? `No ${label}s match "${filter}".` : `No ${kind} templates on this cluster.`}
        </p>
      )}

      {!loading && !loadError && filtered && filtered.length > 0 && (
        <div className={styles.table}>
          <div className={component ? styles.componentHeaderRow : styles.headerRow}>
            <span>Name</span>
            {columns.map((column) => <span key={column}>{column}</span>)}
            <span />
          </div>
          {filtered.map((t) => (
            <div key={t.name} className={component ? styles.componentRow : styles.row} data-e2e={`${prefix}-row`}>
              <button type="button" className={styles.nameButton} onClick={() => setEditing(t.name)}>
                {t.name}
              </button>
              {children(t)}
              <span className={styles.rowActions}>
                {canWrite && (
                  <button
                    type="button"
                    className={styles.deleteButton}
                    data-e2e={`${prefix}-delete`}
                    onClick={() => setDeleting(t.name)}
                    aria-label={`Delete ${t.name}`}
                  >
                    Delete
                  </button>
                )}
              </span>
            </div>
          ))}
        </div>
      )}

      {(editing || creating) && (
        <Editor
          key={host}
          host={host}
          templateName={editing}
          onClose={closeEditor}
          onSaved={() => {
            closeEditor();
            setToast({ text: component ? "Component template saved." : "Template saved.", kind: "success" });
            load();
          }}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete ${kind} template`}
          message={deleteMessage(deleting, templates?.find((t) => t.name === deleting))}
          confirmLabel={`Delete ${label}`}
          danger
          confirmText={deleting}
          onConfirm={() => handleDelete(deleting)}
          onCancel={() => setDeleting(null)}
        />
      )}

      {toast && (
        <Toast
          message={toast.text}
          kind={toast.kind}
          autoHideMs={toast.kind === "success" ? 3000 : undefined}
          onDismiss={() => setToast(null)}
        />
      )}
    </div>
  );
}
