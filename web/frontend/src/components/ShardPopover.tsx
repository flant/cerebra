import { useEffect, useState } from "react";
import { api, ApiRequestError } from "../api/client";
import type { ShardInfo } from "../api/types";
import { formatBytesShort } from "../format";
import { useMe } from "../hooks/useMeContext";
import { ConfirmDialog } from "./ConfirmDialog";
import { Modal } from "./Modal";
import styles from "./ShardPopover.module.css";

interface Props {
  host: string;
  shard: ShardInfo;
  serviceIndex?: boolean;
  onClose: () => void;
  onCancelled: () => void;
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

// Label 'store' (ES sends unformatted bytes); every other pinned field displays as-is.
const FIELD_LABELS: Record<string, string> = {
  store: "store size",
};

function formatPinnedValue(key: string, value: unknown): string {
  if (key === "store" && typeof value === "string" && /^\d+$/.test(value)) {
    return `${value} (${formatBytesShort(Number(value))})`;
  }
  return formatValue(value);
}

// _cat/shards returns many counters; only these identifying fields are shown by default.
const PRIMARY_FIELDS = [
  "prirep",
  "node",
  "ip",
  "docs",
  "store",
  "unassigned.reason",
  "unassigned.details",
];

// Wide fields avoid wrapping long index names against paired single-digit cells.
const WIDE_FIELDS = ["index", "shard"];

function FieldGrid({ row }: { row: Record<string, unknown> }) {
  const wide = WIDE_FIELDS.filter((k) => k in row).map((k) => [k, row[k]] as const);
  const pinned = PRIMARY_FIELDS.filter((k) => k in row).map((k) => [k, row[k]] as const);

  const renderField = ([key, value]: readonly [string, unknown]) => {
    const text = formatPinnedValue(key, value);
    return (
      <div key={key} className={styles.field}>
        <span className={styles.fieldKey}>{FIELD_LABELS[key] ?? key}</span>
        <span className={`${styles.fieldValue} ${text === "—" ? styles.fieldValueEmpty : ""}`}>{text}</span>
      </div>
    );
  };

  return (
    <>
      {wide.length > 0 && <div className={styles.wideFields}>{wide.map(renderField)}</div>}
      <div className={styles.fieldGrid}>{pinned.map(renderField)}</div>
    </>
  );
}

interface ExplainDecision {
  nodeName: string;
  decision: string;
  reason?: string;
}

interface ParsedExplain {
  summary?: string;
  unassignedReason?: string;
  decisions: ExplainDecision[];
}

function parseAllocationExplain(raw: Record<string, unknown>): ParsedExplain {
  const summary =
    typeof raw.allocate_explanation === "string"
      ? raw.allocate_explanation
      : typeof raw.explanation === "string"
        ? raw.explanation
        : undefined;
  const unassignedInfo = raw.unassigned_info as Record<string, unknown> | undefined;
  const unassignedReason = typeof unassignedInfo?.reason === "string" ? unassignedInfo.reason : undefined;
  const decisionsRaw = Array.isArray(raw.node_allocation_decisions)
    ? (raw.node_allocation_decisions as Record<string, unknown>[])
    : [];
  const decisions: ExplainDecision[] = [];
  for (const entry of decisionsRaw) {
    const nodeName = typeof entry.node_name === "string" ? entry.node_name : "unknown";
    const decision = typeof entry.node_decision === "string" ? entry.node_decision : "";
    const deciders = Array.isArray(entry.deciders) ? (entry.deciders as Record<string, unknown>[]) : [];
    const failing = deciders.find((d) => d.decision === "NO" || d.decision === "THROTTLE");
    const reason =
      typeof failing?.explanation === "string"
        ? failing.explanation
        : typeof entry.store === "object" && entry.store !== null && typeof (entry.store as Record<string, unknown>).matching_size_in_bytes === "number"
          ? undefined
          : undefined;
    decisions.push({ nodeName, decision, reason });
  }
  return { summary, unassignedReason, decisions };
}

const CANCELLABLE_STATES = new Set(["RELOCATING", "INITIALIZING"]);

export function ShardPopover({ host, shard, serviceIndex, onClose, onCancelled }: Props) {
  const { can } = useMe();
  const [detail, setDetail] = useState<{
    shard: Record<string, unknown> | null;
    stats?: Record<string, unknown> | null;
    recovery?: Record<string, unknown> | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statsExpanded, setStatsExpanded] = useState(false);

  const [explain, setExplain] = useState<Record<string, unknown> | null>(null);
  const [explainError, setExplainError] = useState<string | null>(null);
  const [explainExpanded, setExplainExpanded] = useState(false);
  const [explainRawOpen, setExplainRawOpen] = useState(false);
  const [explainLoading, setExplainLoading] = useState(false);

  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getShardDetail(host, shard.index, shard.shard, shard.primary)
      .then((data) => !cancelled && setDetail(data))
      .catch((err) => !cancelled && setError(err instanceof ApiRequestError ? err.message : "Failed to load"));
    return () => {
      cancelled = true;
    };
  }, [host, shard.index, shard.shard, shard.primary]);

  function loadExplain() {
    if (explain || explainLoading) {
      setExplainExpanded((v) => !v);
      return;
    }
    setExplainLoading(true);
    setExplainError(null);
    api
      .explainAllocation(host, shard.index, shard.shard, shard.primary)
      .then((data) => {
        setExplain(data);
        setExplainExpanded(true);
      })
      .catch((err) => setExplainError(err instanceof ApiRequestError ? err.message : "Failed to load"))
      .finally(() => setExplainLoading(false));
  }

  function confirmCancel() {
    setCancelBusy(true);
    setCancelError(null);
    api
      .cancelShardAllocation(host, shard.index, shard.shard, shard.node)
      .then(() => {
        setShowCancelConfirm(false);
        onCancelled();
        onClose();
      })
      .catch((err) => setCancelError(err instanceof ApiRequestError ? err.message : "Failed to cancel"))
      .finally(() => setCancelBusy(false));
  }

  return (
    <>
      <Modal
        title={
          // State stacked above name prevents long index names from wrapping.
          <span className={styles.titleStack}>
            <span className={styles.state}>
              {shard.state}
              {shard.relocatingTo && ` → ${shard.relocatingTo}`}
            </span>
            <span className={styles.titleRow}>
              <span className={shard.primary ? styles.primaryDot : styles.replicaDot} />
              <span className={styles.title}>
                {shard.index}[{shard.shard}] {shard.primary ? "primary" : "replica"}
              </span>
            </span>
          </span>
        }
        width={580}
        variant="details"
        titleAlign="start"
        e2e="shard-details"
        onClose={onClose}
      >
        {error && <div className={styles.loading}>{error}</div>}
        {!error && !detail && <div className={styles.loading}>Loading…</div>}

        {detail && (
          <>
            <div className={styles.recoverySection}>
              <div className={styles.recoveryLabel}>Shard state</div>
              {detail.shard ? (
                <FieldGrid row={detail.shard} />
              ) : (
                <div className={styles.loading}>No data found.</div>
              )}
            </div>

            {detail.stats && (
              <div className={styles.recoverySection}>
                <button
                  type="button"
                  className={styles.statsToggle}
                  onClick={() => setStatsExpanded((v) => !v)}
                >
                  {statsExpanded ? "▾" : "▸"} Full shard stats
                </button>
                {statsExpanded && <pre className={styles.statsJson}>{JSON.stringify(detail.stats, null, 2)}</pre>}
              </div>
            )}

            {detail.recovery && (
              <div className={styles.recoverySection}>
                <div className={styles.recoveryLabel}>Recovery status</div>
                <FieldGrid row={detail.recovery} />
              </div>
            )}

            <div className={styles.recoverySection}>
              <button type="button" className={styles.statsToggle} onClick={loadExplain} disabled={explainLoading}>
                {explainLoading
                  ? "Loading…"
                  : `${explainExpanded ? "▾" : "▸"} ${
                      shard.state === "UNASSIGNED" ? "Why is this unassigned?" : "Why is this allocated where it is?"
                    }`}
              </button>
              {explainError && <div className={styles.loading}>{explainError}</div>}
              {explainExpanded && explain && (() => {
                const parsed = parseAllocationExplain(explain);
                return (
                  <div className={styles.explainCard}>
                    {parsed.unassignedReason && (
                      <div className={styles.explainReason}>Reason: {parsed.unassignedReason}</div>
                    )}
                    {parsed.summary && <div className={styles.explainSummary}>{parsed.summary}</div>}
                    {parsed.decisions.length > 0 && (
                      <div className={styles.decisionList}>
                        {parsed.decisions.map((d) => (
                          <div key={d.nodeName} className={styles.decisionRow}>
                            <span className={styles.decisionNode}>{d.nodeName}</span>
                            <span
                              className={`${styles.decisionBadge} ${
                                d.decision === "YES"
                                  ? styles.decisionYes
                                  : d.decision === "NO"
                                    ? styles.decisionNo
                                    : styles.decisionWarn
                              }`}
                            >
                              {d.decision || "INFO"}
                            </span>
                            {d.reason && <span className={styles.decisionDetail}>{d.reason}</span>}
                          </div>
                        ))}
                      </div>
                    )}
                    <button
                      type="button"
                      className={styles.rawToggle}
                      onClick={() => setExplainRawOpen((v) => !v)}
                    >
                      {explainRawOpen ? "▾" : "▸"} Raw explain JSON
                    </button>
                    {explainRawOpen && <pre className={styles.statsJson}>{JSON.stringify(explain, null, 2)}</pre>}
                  </div>
                );
              })()}
            </div>

            {!serviceIndex && CANCELLABLE_STATES.has(shard.state) && (
              <div className={styles.recoverySection}>
                <button
                  type="button"
                  className={styles.cancelButton}
                  onClick={() => setShowCancelConfirm(true)}
                  disabled={!can("shard:relocate")}
                  data-tooltip={
                    can("shard:relocate")
                      ? "Stop this shard partway through\nES will re-decide where it belongs."
                      : "Requires the shard:relocate permission"
                  }
                  data-tooltip-align="start"
                >
                  Cancel {shard.state.toLowerCase()}
                </button>
              </div>
            )}
          </>
        )}
      </Modal>

      {!serviceIndex && showCancelConfirm && (
        <ConfirmDialog
          title={`Cancel ${shard.state.toLowerCase()}`}
          message={
            `This stops shard ${shard.index}[${shard.shard}] partway through its ${shard.state.toLowerCase()} on ${shard.node}. ` +
            `ES will re-decide where it belongs afterwards, per its usual allocation rules.` +
            (cancelError ? ` ${cancelError}` : "")
          }
          confirmLabel="Cancel shard"
          danger
          busy={cancelBusy}
          onConfirm={confirmCancel}
          onCancel={() => setShowCancelConfirm(false)}
        />
      )}
    </>
  );
}
