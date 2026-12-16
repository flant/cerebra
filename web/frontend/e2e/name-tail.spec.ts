import { expect, test } from "@playwright/test";
import { splitName } from "../src/nameTail";

// Tail is the part that never cuts; it distinguishes indices with common prefixes.
const CASES: [name: string, tail: string][] = [
  ["nginx-ingress-controller-access-logs-2026.11.10", "-2026.11.10"],
  ["logs-2026-11-19-0001", "-2026-11-19-0001"],
  ["k8s-site-2026.11", "-2026.11"],
  ["logs-2026.11.19-app", "-2026.11.19-app"],
  ["filebeat-7.17.0-2026.11.19-000001", "-2026.11.19-000001"],
  [".ds-logs-nginx-2026.11.19-000123", "-2026.11.19-000123"],
  ["logs-2026.11.19-application-server-eu", "-eu"],
  ["2026.11.19", ""],
  ["kibana", ""],
  ["app-logs-000123", "-000123"],
  ["kibana_sample_data_logs", "_logs"],
];

test("splitName keeps the part that tells a name apart", () => {
  for (const [name, tail] of CASES) {
    const split = splitName(name);
    expect(split.tail, name).toBe(tail);
    expect(split.head + split.tail, name).toBe(name);
  }
});
