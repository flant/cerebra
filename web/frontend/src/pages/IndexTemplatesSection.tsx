import { api } from "../api/client";
import { IndexTemplateModal } from "../components/IndexTemplateModal";
import { TemplateSection } from "./TemplateSection";
import styles from "./TemplatesPage.module.css";

interface Props {
  host: string;
  initialEdit: string | null;
}

export function IndexTemplatesSection({ host, initialEdit }: Props) {
  return (
    <TemplateSection
      host={host}
      kind="index"
      initialEdit={initialEdit}
      list={api.listIndexTemplates}
      remove={api.deleteIndexTemplate}
      deleteMessage={(name) => `"${name}" will stop applying to any future index matching its pattern. Indices created from it already keep their settings and mappings.`}
      matchesPattern={(template, needle) => template.indexPatterns.some((pattern) => pattern.toLowerCase().includes(needle))}
      Editor={IndexTemplateModal}
      columns={["Index patterns", "Composed of", "Priority"]}
    >
      {({ indexPatterns, composedOf, priority }) => (
        <>
          <span className={styles.patterns}>{indexPatterns.join(", ")}</span>
          <span className={styles.composedOf}>{composedOf?.join(", ") || "—"}</span>
          <span className={styles.priority}>{String(priority)}</span>
        </>
      )}
    </TemplateSection>
  );
}
