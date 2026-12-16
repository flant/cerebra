import type { IndexTemplateSummary } from "./api/types";

/**
 * Index pattern glob: "*" matches any run of characters, every other
 * character is literal. The only wildcard composable templates use
 * (index_patterns), so nothing fancier (?, character classes) is needed.
 */
function patternMatches(pattern: string, name: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(name);
}

/**
 * The template an index was created under, by ES's own rule: matching
 * index_patterns, highest priority wins. Mirrored client-side because no API
 * names the winning template - _simulate_index returns only the losers.
 */
export function matchingTemplate(
  templates: IndexTemplateSummary[],
  indexName: string,
): IndexTemplateSummary | undefined {
  let best: IndexTemplateSummary | undefined;
  for (const t of templates) {
    if (!t.indexPatterns.some((p) => patternMatches(p, indexName))) continue;
    if (!best || BigInt(String(t.priority)) > BigInt(String(best.priority))) best = t;
  }
  return best;
}
