import styles from "./Skeleton.module.css";

export function SkeletonLine({ width }: { width?: string }) {
  return <span className={styles.line} style={width ? { width } : undefined} />;
}

export function SkeletonBlock({ height, width }: { height: string; width?: string }) {
  return <span className={styles.block} style={{ height, width }} />;
}

interface SkeletonTableProps {
  className?: string;
  columns: string[];
  rows: number;
  firstWidth: string;
  width: string;
}

export function SkeletonTable({ className, columns, rows, firstWidth, width }: SkeletonTableProps) {
  return (
    <table className={className}>
      <thead>
        <tr>
          {columns.map((label) => <th key={label}>{label}</th>)}
        </tr>
      </thead>
      <tbody>
        {Array.from({ length: rows }, (_, i) => (
          <tr key={i}>
            {columns.map((label, column) => (
              <td key={label}>
                <SkeletonLine width={column === 0 ? firstWidth : width} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
