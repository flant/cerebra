import path from "node:path";
import { fileURLToPath } from "node:url";

export const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
export const OUT_DIR = path.join(E2E_DIR, "out");
export const PARTS_DIR = path.join(OUT_DIR, ".parts");
