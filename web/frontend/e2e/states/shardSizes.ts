import { click, pill, type StateDef } from "./types";

/** Shard sizes inside the chips, in both views: the chips grow, and the Matrix sizes its columns for them. */
export const shardSizesStates: StateDef[] = [
  {
    id: "overview-shard-sizes", page: "overview", state: "shard-sizes", route: "overview", skipOnPhone: true,
    act: async ({ page }) => {
      await click(pill(page, "Shard sizes"), "Shard sizes switch");
    },
  },
  {
    id: "overview-matrix-shard-sizes", page: "overview", state: "matrix-shard-sizes", route: "overview", skipOnPhone: true,
    act: async ({ page }) => {
      await click(pill(page, "Matrix"), "Matrix view switch");
      await click(pill(page, "Shard sizes"), "Shard sizes switch");
    },
  },
];
