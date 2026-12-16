import { createContext } from "react";
import type { Me, Permission } from "../api/types";

export interface MeContextValue {
  me: Me | null;
  // False outside a cluster context.
  can: (perm: Permission) => boolean;
}

export const MeContext = createContext<MeContextValue>({ me: null, can: () => false });
