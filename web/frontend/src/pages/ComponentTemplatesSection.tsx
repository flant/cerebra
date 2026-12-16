import { api } from "../api/client";
import type { ComponentTemplateSummary } from "../api/types";
import { ComponentTemplateModal } from "../components/ComponentTemplateModal";
import { TemplateSection } from "./TemplateSection";
import styles from "./TemplatesPage.module.css";

function deleteMessage(name: string, template?: ComponentTemplateSummary) {
  const usedBy = template?.usedBy;
  return usedBy?.length
    ? `"${name}" is used by ${usedBy.join(", ")}. The cluster refuses to delete a component template still referenced by an index template's "Composed of".`
    : `"${name}" will be removed. Deleting a component template still referenced by an index template's "Composed of" is refused by the cluster.`;
}

export function ComponentTemplatesSection({ host }: { host: string }) {
  return (
    <TemplateSection
      host={host}
      kind="component"
      list={api.listComponentTemplates}
      remove={api.deleteComponentTemplate}
      deleteMessage={deleteMessage}
      Editor={ComponentTemplateModal}
      columns={["Used by", "Version"]}
    >
      {({ usedBy, version }) => (
        <>
          <span className={styles.composedOf}>{usedBy?.length ? usedBy.join(", ") : "—"}</span>
          <span className={styles.priority}>{String(version ?? "—")}</span>
        </>
      )}
    </TemplateSection>
  );
}
