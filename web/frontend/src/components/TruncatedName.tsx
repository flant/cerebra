import { splitName } from "../nameTail";
import styles from "./TruncatedName.module.css";

interface Props {
  name: string;
  /** Tooltip text. Defaults to the full name; false when an ancestor already carries one. */
  tooltip?: string | false;
  /** Tail wraps under the head when the name does not fit on one line. */
  stacked?: boolean;
}

/**
 * An index, snapshot or node name that loses its head when the space runs out
 * but never its tail (the date or counter that tells it apart). Pure CSS: the
 * head ellipsizes, the tail does not shrink. data-identity marks it as a name
 * that identifies an object, which render checks hold to a higher standard.
 */
export function TruncatedName({ name, tooltip, stacked }: Props) {
  const { head, tail } = splitName(name);
  return (
    <span
      className={stacked ? `${styles.root} ${styles.stacked}` : styles.root}
      // Block-level flex items in aria-label read as a single name, not two words
      aria-label={name}
      data-identity=""
      data-tooltip={tooltip === false ? undefined : (tooltip ?? name)}
    >
      <span className={styles.head}>{head}</span>
      {tail && <span className={styles.tail}>{tail}</span>}
    </span>
  );
}
