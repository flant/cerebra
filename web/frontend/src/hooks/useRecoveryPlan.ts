import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { RecoveryPlan } from "../api/types";

export function useRecoveryPlan(host: string, index?: string, epoch = 0) {
  const [loaded, setLoaded] = useState<{
    host: string;
    index?: string;
    epoch: number;
    plan: RecoveryPlan;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.recoveryPlan(host, index)
      .then((plan) => {
        if (!cancelled) setLoaded({ host, index, epoch, plan });
      })
      .catch(() => {
        // Keep destructive recovery unavailable without a verified preview.
      });
    return () => {
      cancelled = true;
    };
  }, [host, index, epoch]);

  return loaded?.host === host && loaded.index === index && loaded.epoch === epoch ? loaded.plan : null;
}
