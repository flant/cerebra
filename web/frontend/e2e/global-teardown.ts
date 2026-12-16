import fs from "node:fs";
import path from "node:path";
import { OUT_DIR, PARTS_DIR } from "./paths";
import { ALL_VIEWPORTS, vpKey } from "./matrix";
import { STATES } from "./states";
import { buildSummary, type RenderRecord } from "./report";

export default function globalTeardown(): void {
  if (!fs.existsSync(PARTS_DIR)) return;
  const start = Number(fs.readFileSync(path.join(PARTS_DIR, ".start"), "utf8"));
  const records: RenderRecord[] = fs
    .readdirSync(PARTS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(PARTS_DIR, f), "utf8")) as RenderRecord);

  const order = (xs: string[], x: string) => {
    const i = xs.indexOf(x);
    return i < 0 ? xs.length : i;
  };
  const vps = ALL_VIEWPORTS.map(vpKey);
  const ids = STATES.map((s) => `${s.page}-${s.state}`);
  records.sort(
    (a, b) =>
      order(["S", "M", "L"], a.scenario) - order(["S", "M", "L"], b.scenario) ||
      order(ids, `${a.page}-${a.state}`) - order(ids, `${b.page}-${b.state}`) ||
      order(vps, vpKey(a.viewport)) - order(vps, vpKey(b.viewport)) ||
      a.theme.localeCompare(b.theme),
  );

  fs.writeFileSync(path.join(OUT_DIR, "report.json"), `${JSON.stringify(records, null, 2)}\n`);
  fs.writeFileSync(path.join(OUT_DIR, "summary.md"), buildSummary(records, Date.now() - start));
  fs.rmSync(PARTS_DIR, { recursive: true, force: true });
  console.log(`\nrender report: ${records.length} renders -> ${path.join(OUT_DIR, "summary.md")}`);
}
