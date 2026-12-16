import { createContext, useContext } from "react";
import type { ShardInfo } from "../api/types";

/** Every shard of the last overview poll, for panels (the phone details) that
 *  sit below ShardBoard and would otherwise need it threaded through props. */
export const OverviewShardsContext = createContext<ShardInfo[]>([]);

export function useIndexShards(index: string): ShardInfo[] {
  const shards = useContext(OverviewShardsContext);
  return shards.filter((s) => s.index === index);
}
