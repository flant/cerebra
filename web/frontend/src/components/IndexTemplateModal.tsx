import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { IndexTemplateDetail } from "../api/types";
import { useTemplateEditor, type TemplateModalProps } from "../hooks/useTemplateEditor";
import { decodeIndexTemplate, encodeIndexTemplate, templateInteger } from "../templateDefinition";
import { ComposedOfEditor } from "./ComposedOfEditor";
import { PatternChipsEditor } from "./PatternChipsEditor";
import { SimulatePreview } from "./SimulatePreview";
import { TemplateModal } from "./TemplateModal";
import styles from "./IndexTemplateModal.module.css";

export function IndexTemplateModal(props: TemplateModalProps) {
  const { host } = props;
  const [patterns, setPatterns] = useState<string[]>([]);
  const [priorityText, setPriorityText] = useState("100");
  const [composedOf, setComposedOf] = useState<string[]>([]);
  const [componentNames, setComponentNames] = useState<string[]>([]);

  useEffect(() => {
    api.listComponentTemplates(host)
      .then((list) => setComponentNames(list.map((c) => c.name).sort()))
      .catch(() => {
        // Missing picker options must not block editing.
      });
  }, [host]);

  const priority = templateInteger(priorityText);
  const state = useTemplateEditor<IndexTemplateDetail>(props, {
    get: api.getIndexTemplate,
    put: api.putIndexTemplate,
    encode: encodeIndexTemplate,
    decode: decodeIndexTemplate,
    applyFields(detail) {
      setPatterns(detail ? detail.indexPatterns : []);
      setPriorityText(detail ? String(detail.priority) : "100");
      setComposedOf(detail?.composedOf ?? []);
    },
    build: priority && ((base, template) => ({
      ...base,
      indexPatterns: patterns,
      priority,
      composedOf: composedOf.length > 0 ? composedOf : undefined,
      template,
    })),
    valid: (draft) => draft.indexPatterns.length > 0,
  });
  const { editable, markDirty, name, nameValid, editor } = state;
  const draft = editor.value;

  return (
    <TemplateModal
      kind="index"
      state={state}
      onClose={props.onClose}
      preview={draft && draft.indexPatterns.length > 0 && !editor.importing && (
        <SimulatePreview host={host} templateName={name} draft={draft} disabled={name.trim() !== "" && !nameValid} />
      )}
    >
      <PatternChipsEditor
        canEdit={editable}
        value={patterns}
        onChange={(next) => {
          setPatterns(next);
          markDirty();
        }}
      />

      <ComposedOfEditor
        canEdit={editable}
        value={composedOf}
        options={componentNames}
        onChange={(next) => {
          setComposedOf(next);
          markDirty();
        }}
      />

      <label className={styles.fieldRow}>
        <span className={styles.label}>Priority</span>
        <span className={styles.field}>
          <input
            type="text"
            inputMode="numeric"
            className={`${styles.input} ${styles.priorityInput}`}
            value={priorityText}
            aria-invalid={!priority}
            onChange={(e) => {
              setPriorityText(e.target.value);
              markDirty();
            }}
            disabled={!editable}
          />
          <span className={styles.fieldHint}>Higher wins when patterns overlap.</span>
          {!priority && <span className={styles.saveError} role="alert">Enter a 64-bit integer.</span>}
        </span>
      </label>
    </TemplateModal>
  );
}
