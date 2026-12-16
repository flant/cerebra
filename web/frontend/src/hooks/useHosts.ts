import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { HostInfo } from "../api/types";

export function useHosts() {
  const [hosts, setHosts] = useState<HostInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    api
      .hosts()
      .then((data) => {
        if (cancelled) return;
        setHosts(data);
        setError(null);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err.message);
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return { hosts, loading, error };
}
