import styles from "./UnparsedValue.module.css";

// Shown for unparseable numeric values; distinguishable from a real 0.
export function UnparsedValue() {
  return (
    <span className={styles.marker} data-tooltip="Couldn't read this value from the cluster">
      ?
    </span>
  );
}
