import { useContext } from "react";
import { MeContext } from "./meContext";

/** Returns the user's identity and permission state. */
export function useMe() {
  return useContext(MeContext);
}
