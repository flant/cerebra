import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, type AllocationExclusionChange } from "../api/client";
import { NodesTable } from "../components/NodesTable";
import { NodesTableSkeleton } from "../components/NodesTableSkeleton";
import { StaleBanner, UnavailableOverviewDetails } from "../components/StaleBanner";
import { Toast } from "../components/Toast";
import { useOverview } from "../hooks/useOverview";

export function NodesPage() {
  const { host } = useParams<{ host: string }>();
  const { overview, loading, error, lastSuccessAt } = useOverview(host);
  const [excluded, setExcluded] = useState<string[] | null>(null);
  const [exclusionsError, setExclusionsError] = useState<string | null>(null);
  const [reloadExclusions, setReloadExclusions] = useState(0);
  const [savingExclusions, setSavingExclusions] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    if (!host) return;
    const request = new AbortController();
    api
      .getAllocationExclusions(host, request.signal)
      .then((names) => {
        if (!request.signal.aborted) setExcluded(names);
      })
      .catch((err) => {
        if (!request.signal.aborted) setExclusionsError(err instanceof Error ? err.message : String(err));
      });
    return () => request.abort();
  }, [host, reloadExclusions]);

  function reload(): void {
    setExcluded(null);
    setExclusionsError(null);
    setReloadExclusions((attempt) => attempt + 1);
  }

  async function updateExclusions(change: AllocationExclusionChange): Promise<void> {
    if (!host || excluded === null || savingExclusions) return;
    setSavingExclusions(true);
    try {
      setExcluded(await api.updateAllocationExclusions(host, change));
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
      reload();
    } finally {
      setSavingExclusions(false);
    }
  }

  if (loading && !overview) return <NodesTableSkeleton />;
  if (error && !overview) return <p>Failed to load nodes: {error}</p>;
  if (!overview || !host) return null;

  return (
    <div>
      {error && lastSuccessAt !== null && <StaleBanner lastSuccessAt={lastSuccessAt} error={error} />}
      <UnavailableOverviewDetails fields={overview.unavailable} />
      {exclusionsError && (
        <p role="status">Could not load allocation exclusions. {exclusionsError} <button type="button" onClick={reload}>Retry</button></p>
      )}
      <NodesTable
        host={host}
        nodes={overview.nodes}
        health={overview.health}
        excludedNodes={excluded ?? []}
        exclusionsUnavailable={excluded === null || savingExclusions}
        onSetExcluded={(node, exclude) => void updateExclusions({ action: exclude ? "exclude" : "include", node })}
        onClearExcludes={() => excluded && void updateExclusions({ action: "clear", expected: excluded })}
      />
      {toast && <Toast message={toast} onDismiss={() => setToast(null)} />}
    </div>
  );
}
