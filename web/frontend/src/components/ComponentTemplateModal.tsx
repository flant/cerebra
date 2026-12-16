import { api } from "../api/client";
import { useTemplateEditor, type TemplateModalProps } from "../hooks/useTemplateEditor";
import { decodeComponentTemplate, encodeComponentTemplate } from "../templateDefinition";
import { TemplateModal } from "./TemplateModal";
import styles from "./IndexTemplateModal.module.css";

export function ComponentTemplateModal(props: TemplateModalProps) {
  const state = useTemplateEditor(props, {
    get: api.getComponentTemplate,
    put: api.putComponentTemplate,
    encode: encodeComponentTemplate,
    decode: decodeComponentTemplate,
    build: (base, template) => ({ ...base, template }),
  });

  return (
    <TemplateModal kind="component" state={state} onClose={props.onClose}>
      <p className={styles.fieldHint}>
        Not applied to any index on its own — reference its name from an index template's "Composed of".
      </p>
    </TemplateModal>
  );
}
