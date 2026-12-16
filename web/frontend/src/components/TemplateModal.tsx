import { useState, type ReactNode } from "react";
import type { useTemplateEditor } from "../hooks/useTemplateEditor";
import { ConfirmDialog } from "./ConfirmDialog";
import { Modal } from "./Modal";
import { TemplateBodyEditor } from "./TemplateBodyEditor";
import styles from "./IndexTemplateModal.module.css";

interface Props {
  kind: "index" | "component";
  state: ReturnType<typeof useTemplateEditor>;
  onClose: () => void;
  children: ReactNode;
  preview?: ReactNode;
}

export function TemplateModal({ kind, state, onClose, children, preview }: Props) {
  const {
    templateName, name, setName, nameValid, dirty, markDirty, loading, loadError,
    body, editor, busy, editable, canSave, save, saving, saveError,
  } = state;
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  function requestClose(): void {
    if (busy) return;
    if (dirty) setConfirmDiscard(true);
    else onClose();
  }

  return (
    <>
      <Modal
        title={templateName === null ? `New ${kind} template` : <span className={styles.templateName}>{templateName}</span>}
        width={760}
        variant="editor"
        disableBackdropClose={dirty || busy}
        onClose={requestClose}
        footer={
          <div className={styles.footer}>
            <button type="button" className={styles.cancelButton} disabled={busy} onClick={requestClose}>
              Cancel
            </button>
            <button type="button" className={styles.saveButton} disabled={!canSave} onClick={save}>
              {saving ? "Saving…" : "Save"}
            </button>
            {saveError && <span className={styles.saveError}>{saveError}</span>}
          </div>
        }
      >
        {loading && <p className={styles.loading}>Loading template…</p>}
        {loadError && <p className={styles.error}>{loadError}</p>}

        {!loading && !loadError && (
          <div className={styles.form}>
            {templateName === null && (
              <label className={`${styles.field} ${styles.nameField}`}>
                <span className={styles.label}>Name</span>
                <input
                  className={styles.input}
                  value={name}
                  disabled={!editable}
                  onChange={(e) => {
                    setName(e.target.value);
                    markDirty();
                  }}
                  placeholder={kind === "index" ? "my-template" : "my-component"}
                  autoFocus
                />
                {!nameValid && name.length > 0 && (
                  <span className={styles.fieldHint}>Lowercase letters, digits, and _ . - only.</span>
                )}
              </label>
            )}

            {editor.controls}
            {!editor.isJSON && (
              <>
                {children}
                <TemplateBodyEditor
                  canEdit={editable}
                  settingsRows={body.settingsRows}
                  onAddSettingRow={body.addSettingRow}
                  onUpdateSettingRow={body.updateSettingRow}
                  onRemoveSettingRow={body.removeSettingRow}
                  mappingFields={body.mappingFields}
                  onAddMappingField={body.addMappingField}
                  onAddChildMappingField={body.addChildMappingField}
                  onRenameMappingField={body.renameMappingField}
                  onUpdateMappingField={body.updateMappingField}
                  onRemoveMappingField={body.removeMappingField}
                />
                {body.error && <span className={styles.saveError} role="alert">{body.error}</span>}
              </>
            )}
            {preview}
          </div>
        )}
      </Modal>
      {confirmDiscard && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          message={`Closing now loses the changes made to this ${kind === "index" ? "template" : "component template"}.`}
          confirmLabel="Discard"
          danger
          onConfirm={() => {
            setConfirmDiscard(false);
            onClose();
          }}
          onCancel={() => setConfirmDiscard(false)}
        />
      )}
    </>
  );
}
