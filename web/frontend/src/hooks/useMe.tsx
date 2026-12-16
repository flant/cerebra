import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { api } from "../api/client";
import type { Me } from "../api/types";
import { MeContext, type MeContextValue } from "./meContext";

/**
 * Fetches global identity and polling settings. Layout supplies the
 * current cluster's role and permissions from /api/hosts.
 */
export function MeProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .me()
      .then((data) => {
        if (!cancelled) setMe({ ...data, permissions: [] });
      })
      .catch(() => {
        // a 401 here already triggers client.ts's hard-navigation handling
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const value = useMemo<MeContextValue>(
    () => ({
      me,
      can: () => false,
    }),
    [me],
  );

  return <MeContext.Provider value={value}>{children}</MeContext.Provider>;
}
