import { expect, test } from "@playwright/test";
import { matchingTemplate } from "../src/templateMatch";
import type { IndexTemplateSummary } from "../src/api/types";

function template(name: string, indexPatterns: string[], priority: number): IndexTemplateSummary {
  return { name, indexPatterns, priority };
}

test("matchingTemplate picks the only template whose pattern matches", () => {
  const templates = [template("logs", ["logs-*"], 100), template("metrics", ["metrics-*"], 100)];
  expect(matchingTemplate(templates, "logs-app-2026.12.04")?.name).toBe("logs");
});

test("matchingTemplate picks the higher-priority template when two patterns both match", () => {
  const templates = [template("low", ["app-*"], 50), template("high", ["app-*"], 200)];
  expect(matchingTemplate(templates, "app-events-000123")?.name).toBe("high");
});

test("matchingTemplate is order-independent - priority decides, not list position", () => {
  const first = [template("high", ["app-*"], 200), template("low", ["app-*"], 50)];
  const reversed = [template("low", ["app-*"], 50), template("high", ["app-*"], 200)];
  expect(matchingTemplate(first, "app-events")?.name).toBe("high");
  expect(matchingTemplate(reversed, "app-events")?.name).toBe("high");
});

test("matchingTemplate returns undefined when no pattern matches", () => {
  const templates = [template("logs", ["logs-*"], 100)];
  expect(matchingTemplate(templates, "metrics-cpu")).toBeUndefined();
});

test("matchingTemplate returns undefined for an empty template list", () => {
  expect(matchingTemplate([], "anything")).toBeUndefined();
});

test("matchingTemplate matches any one of a template's several index_patterns", () => {
  const templates = [template("logs", ["logs-*", "filebeat-*"], 100)];
  expect(matchingTemplate(templates, "filebeat-7.17.0-2026.11.17")?.name).toBe("logs");
});

test("matchingTemplate treats * as a glob, not a literal character", () => {
  const templates = [template("wild", ["a*b"], 100)];
  expect(matchingTemplate(templates, "aXYZb")?.name).toBe("wild");
  expect(matchingTemplate(templates, "aXYZc")).toBeUndefined();
});

test("matchingTemplate escapes regex metacharacters in a pattern, matching them literally", () => {
  // "logs.prod-*" must not match "logsXprod-1"; . is literal, not "any char".
  const templates = [template("dotted", ["logs.prod-*"], 100)];
  expect(matchingTemplate(templates, "logs.prod-2026.12.04")?.name).toBe("dotted");
  expect(matchingTemplate(templates, "logsXprod-2026.12.04")).toBeUndefined();
});

test("matchingTemplate requires a full match, not a substring", () => {
  // No "*" = must match exactly; not a substring.
  const templates = [template("exact", ["my-index"], 100)];
  expect(matchingTemplate(templates, "my-index")?.name).toBe("exact");
  expect(matchingTemplate(templates, "my-index-2")).toBeUndefined();
  expect(matchingTemplate(templates, "prefix-my-index")).toBeUndefined();
});

test("matchingTemplate: on priority tie, keeps the first entry seen", () => {
  const templates = [template("first", ["app-*"], 100), template("second", ["app-*"], 100)];
  expect(matchingTemplate(templates, "app-1")?.name).toBe("first");
});
