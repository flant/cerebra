// WCAG contrast of the colour tokens in src/styles/tokens.css, both themes.
// Runs on plain Node (type stripping), so imports carry the .ts extension.
// Exit code is non-zero only with E2E_STRICT=1; otherwise it reports.
import fs from "node:fs";
import path from "node:path";
import { E2E_DIR, OUT_DIR } from "./paths.ts";

const TEXT_MIN = 4.5;
const UI_MIN = 3;

type Theme = "dark" | "light";
type Kind = "text" | "border" | "decorative";

interface Pair {
  group: string;
  kind: Kind;
  fg: string;
  bg: string;      // `tint`: composite status -bg over card
  tint?: boolean;
}

// Surfaces a control or text can sit on: page, card, table header.
const SURFACES: [string, string][] = [
  ["page", "--color-bg"],
  ["card", "--color-bg-raised"],
  ["table header", "--color-bg-sunken"],
];
const STATUS = ["green", "yellow", "red"];

function buildPairs(): Pair[] {
  const pairs: Pair[] = [];
  const onSurfaces = (group: string, kind: Kind, fg: string) => {
    for (const [, bg] of SURFACES) pairs.push({ group, kind, fg, bg });
  };
  onSurfaces("body text", "text", "--color-text");
  onSurfaces("muted text", "text", "--color-text-muted");
  onSurfaces("faint text", "text", "--color-text-faint");
  onSurfaces("link/accent text", "text", "--color-accent");
  onSurfaces("link/accent text", "text", "--color-accent-strong");
  for (const s of STATUS) {
    onSurfaces("status text", "text", `--color-${s}`);
    pairs.push({ group: "status text", kind: "text", fg: `--color-${s}`, bg: `--color-${s}-bg`, tint: true });
  }
  pairs.push({ group: "tooltip text", kind: "text", fg: "--color-tooltip-text", bg: "--color-tooltip-bg" });

  // Interactive elements use --color-border-interactive (3:1).
  onSurfaces("control border", "border", "--color-border-interactive");
  // Card/dialog/table borders (WCAG 1.4.11 exempt); a control must not use them.
  onSurfaces("decorative border", "decorative", "--color-border");
  onSurfaces("decorative border", "decorative", "--color-border-subtle");
  for (const c of ["accent", ...STATUS]) onSurfaces("chip border", "border", `--color-${c}`);
  return pairs;
}

type Rgba = [number, number, number, number];

function parseColor(v: string): Rgba {
  const value = v.trim();
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (m) {
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(value);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  throw new Error(`unsupported colour "${v}"`);
}

const over = (top: Rgba, base: Rgba): Rgba => [0, 1, 2].map((i) => top[i] * top[3] + base[i] * (1 - top[3])).concat(1) as Rgba;
const hex = (c: Rgba) => `#${[0, 1, 2].map((i) => Math.round(c[i]).toString(16).padStart(2, "0")).join("")}`;

function luminance(c: Rgba): number {
  const [r, g, b] = [0, 1, 2].map((i) => {
    const s = c[i] / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Token map of one rule block: the first `:root {` is dark, `:root[data-theme="light"] {` is light. */
function readTokens(css: string, theme: Theme): Map<string, string> {
  const open = theme === "dark" ? /(^|\n):root\s*\{/ : /:root\[data-theme="light"\]\s*\{/;
  const m = open.exec(css);
  if (!m) throw new Error(`tokens.css: no ${theme} block`);
  const body = css.slice(m.index + m[0].length, css.indexOf("\n}", m.index));
  const out = new Map<string, string>();
  for (const [, name, value] of body.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(name, value.trim());
  return out;
}

interface Result {
  group: string;
  kind: Kind;
  fg: string;
  bg: string;
  fgHex: string;
  bgHex: string;
  ratio: number;
  min: number;
  pass: boolean;
}

function evaluate(tokens: Map<string, string>): Result[] {
  const get = (name: string) => {
    const v = tokens.get(name);
    if (v === undefined) throw new Error(`token ${name} missing`);
    return parseColor(v);
  };
  return buildPairs().map((p) => {
    const card = get("--color-bg-raised");
    const bg = p.tint ? over(get(p.bg), card) : get(p.bg);
    const fg = over(get(p.fg), bg);
    const min = p.kind === "text" ? TEXT_MIN : p.kind === "border" ? UI_MIN : 0;
    const r = Math.round(ratio(fg, bg) * 100) / 100;
    return { group: p.group, kind: p.kind, fg: p.fg, bg: p.tint ? `${p.bg} over --color-bg-raised` : p.bg, fgHex: hex(fg), bgHex: hex(bg), ratio: r, min, pass: r >= min };
  });
}

function summarize(results: Record<Theme, Result[]>): string {
  const lines = ["## Contrast (src/styles/tokens.css)", ""];
  lines.push(`Minimums: ${TEXT_MIN}:1 for text, ${UI_MIN}:1 for control and chip borders; decorative borders are listed, not held to a minimum. Full list in contrast.json.`, "");
  for (const theme of ["dark", "light"] as Theme[]) {
    const fails = results[theme].filter((r) => !r.pass);
    lines.push(`### ${theme}: ${fails.length} failures of ${results[theme].length} pairs`, "");
    if (fails.length === 0) {
      lines.push("None.", "");
      continue;
    }
    lines.push("| group | foreground | background | ratio | min |", "|---|---|---|---:|---:|");
    for (const f of fails) lines.push(`| ${f.group} | \`${f.fg}\` ${f.fgHex} | \`${f.bg}\` ${f.bgHex} | ${f.ratio.toFixed(2)} | ${f.min} |`);
    lines.push("");
  }
  return lines.join("\n");
}

function main(): void {
  const css = fs.readFileSync(path.join(E2E_DIR, "..", "src", "styles", "tokens.css"), "utf8");
  const results = { dark: evaluate(readTokens(css, "dark")), light: evaluate(readTokens(css, "light")) };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, "contrast.json"), `${JSON.stringify({ textMin: TEXT_MIN, uiMin: UI_MIN, ...results }, null, 2)}\n`);

  // summary.md is written by the render run; a contrast-only run starts a fresh one.
  const summary = path.join(OUT_DIR, "summary.md");
  const section = summarize(results);
  const existing = fs.existsSync(summary) ? fs.readFileSync(summary, "utf8").replace(/\n## Contrast \(src[\s\S]*$/, "") : "# cerebra UI render report\n";
  fs.writeFileSync(summary, `${existing.trimEnd()}\n\n${section}\n`);

  const failures = { dark: results.dark.filter((r) => !r.pass).length, light: results.light.filter((r) => !r.pass).length };
  console.log(`contrast: dark ${failures.dark} failures, light ${failures.light} failures -> ${path.join(OUT_DIR, "contrast.json")}`);
  if (process.env.E2E_STRICT === "1" && failures.dark + failures.light > 0) process.exit(1);
}

main();
