import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { ComponentTemplatesSection } from "./ComponentTemplatesSection";
import { IndexTemplatesSection } from "./IndexTemplatesSection";
import { useMinWidth } from "../styles/breakpoints";
import styles from "./TemplatesPage.module.css";

type Section = "index" | "component";

// Min width for side-by-side tables without clipping Delete button (~1440-1550px clips).
// Page-specific, so useMinWidth instead of useViewportClass.
const SIDE_BY_SIDE_MIN_PX = 1560;

export function TemplatesPage() {
  const { host } = useParams<{ host: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const [section, setSection] = useState<Section>("index");
  const sideBySide = useMinWidth(SIDE_BY_SIDE_MIN_PX);

  // IndexDetailDrawer link arrives as ?edit=<name>; consumed once to avoid reopening on reload.
  const [initialEdit] = useState<string | null>(() => searchParams.get("edit"));
  useEffect(() => {
    if (searchParams.has("edit")) {
      setSearchParams((params) => {
        params.delete("edit");
        return params;
      }, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!host) return null;

  // Both sections stay mounted, CSS shows one at a time (keeps modals alive when resizing).
  return (
    <div className={`${styles.page} ${sideBySide ? styles.pageWide : ""}`}>
      {!sideBySide && (
        <div className={styles.sectionSwitcher} role="group" aria-label="Template kind">
          <button
            type="button"
            aria-pressed={section === "index"}
            className={section === "index" ? styles.sectionButtonActive : styles.sectionButton}
            onClick={() => setSection("index")}
          >
            Index templates
          </button>
          <button
            type="button"
            aria-pressed={section === "component"}
            className={section === "component" ? styles.sectionButtonActive : styles.sectionButton}
            onClick={() => setSection("component")}
          >
            Component templates
          </button>
        </div>
      )}

      <div
        className={styles.column}
        style={!sideBySide && section !== "index" ? { display: "none" } : undefined}
      >
        {sideBySide && <h2 className={styles.columnTitle}>Index templates</h2>}
        <IndexTemplatesSection host={host} initialEdit={initialEdit} />
      </div>
      <div
        className={styles.column}
        style={!sideBySide && section !== "component" ? { display: "none" } : undefined}
      >
        {sideBySide && <h2 className={styles.columnTitle}>Component templates</h2>}
        <ComponentTemplatesSection host={host} />
      </div>
    </div>
  );
}
