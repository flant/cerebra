import fs from "node:fs";
import path from "node:path";
import { OUT_DIR, PARTS_DIR } from "./paths";

export default function globalSetup(): void {
  // E2E_KEEP=1 preserves earlier PNGs; report.json is always fresh.
  // The local Docker runner mounts the directory itself.
  if (process.env.E2E_KEEP !== "1" && fs.existsSync(OUT_DIR)) {
    for (const name of fs.readdirSync(OUT_DIR)) {
      fs.rmSync(path.join(OUT_DIR, name), { recursive: true, force: true });
    }
  }
  fs.rmSync(PARTS_DIR, { recursive: true, force: true });
  fs.mkdirSync(PARTS_DIR, { recursive: true });
  fs.writeFileSync(`${PARTS_DIR}/.start`, String(Date.now()));
}
