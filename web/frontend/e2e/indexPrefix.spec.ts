import { expect, test } from "@playwright/test";
import { extractIndexPrefix } from "../src/indexPrefix";

test("extractIndexPrefix groups a daily series under one prefix", () => {
  // The Group toggle collapses a series only if every member yields one prefix.
  expect(extractIndexPrefix("logs-2026.11.01")).toBe("logs-*");
  expect(extractIndexPrefix("logs-2026.11.30")).toBe("logs-*");
});

test("extractIndexPrefix accepts the date separators ES index names use", () => {
  expect(extractIndexPrefix("filebeat-2026.12.02")).toBe("filebeat-*");
  expect(extractIndexPrefix("filebeat-2026-12-02")).toBe("filebeat-*");
  expect(extractIndexPrefix("filebeat-2026_12_02")).toBe("filebeat-*");
  expect(extractIndexPrefix("filebeat-20261202")).toBe("filebeat-*");
});

test("extractIndexPrefix accepts a year-month series without a day", () => {
  expect(extractIndexPrefix("k8s-site-2026.11")).toBe("k8s-site-*");
  expect(extractIndexPrefix("k8s-site-202611")).toBe("k8s-site-*");
});

test("extractIndexPrefix groups a rollover counter series", () => {
  expect(extractIndexPrefix("logs-000042")).toBe("logs-*");
  expect(extractIndexPrefix("app-logs-000123")).toBe("app-logs-*");
});

test("extractIndexPrefix needs at least six digits for a counter", () => {
  // Five digits is ambiguous with a version or shard number, so it is not a series.
  expect(extractIndexPrefix("logs-00042")).toBeNull();
  expect(extractIndexPrefix("logs-000042")).toBe("logs-*");
});

test("extractIndexPrefix separates different series", () => {
  expect(extractIndexPrefix("logs-2026.11.01")).not.toBe(extractIndexPrefix("metrics-2026.11.01"));
});

test("extractIndexPrefix normalises an underscore separator to a dash", () => {
  // The prefix is a display label, so one series reads the same either way.
  expect(extractIndexPrefix("logs_2026.11.01")).toBe("logs-*");
});

test("extractIndexPrefix splits at the earliest suffix when a name has several", () => {
  // The capture is lazy: "filebeat-7.17.0-2026.11.19" keeps the version in the series.
  expect(extractIndexPrefix("filebeat-7.17.0-2026.11.19")).toBe("filebeat-7.17.0-*");
});

test("extractIndexPrefix returns null for a name with no series suffix", () => {
  expect(extractIndexPrefix("kibana")).toBeNull();
  expect(extractIndexPrefix("kibana_sample_data_logs")).toBeNull();
  expect(extractIndexPrefix("my-index")).toBeNull();
});

test("extractIndexPrefix returns null when the date is the whole name", () => {
  // Nothing is left to name the series, so there is no group to collapse into.
  expect(extractIndexPrefix("2026.11.19")).toBeNull();
});
