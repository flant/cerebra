// Index template fixtures: a handful of composable templates, deliberately
// varied (flat settings, nested mappings, a composed_of reference, one with
// no explicit settings/mappings at all) so the list and detail/edit renders
// exercise more than the trivial single-field case.
import type { Scenario } from "./types";

export function buildIndexTemplates(): Scenario["indexTemplates"] {
  return [
    {
      name: "app-events-template",
      indexPatterns: ["app-events-*"],
      priority: 100,
      template: {
        indexPatterns: ["app-events-*"],
        priority: 100,
        version: 7,
        meta: { owner: "platform" },
        extra: { data_stream: {} },
        template: {
          aliases: { "app-events-current": {} },
          settings: { "index.number_of_shards": "1", "index.number_of_replicas": "1" },
          mappings: {
            dynamic: "strict",
            properties: {
              event_type: { type: "keyword" },
              timestamp: { type: "date" },
            },
          },
        },
      },
    },
    {
      name: "logs-template",
      indexPatterns: ["logs-*", "filebeat-*"],
      priority: 200,
      composedOf: ["logs-mappings"],
      version: 3,
      template: {
        indexPatterns: ["logs-*", "filebeat-*"],
        priority: 200,
        composedOf: ["logs-mappings"],
        version: 3,
        template: {
          settings: {
            "index.number_of_shards": "2",
            "index.number_of_replicas": "1",
            "index.refresh_interval": "30s",
          },
          mappings: {
            properties: {
              message: { type: "text" },
              host: {
                properties: {
                  name: { type: "keyword" },
                  ip: { type: "ip" },
                },
              },
            },
          },
        },
      },
    },
    {
      name: "bare-template",
      indexPatterns: ["bare-*"],
      priority: 10,
      template: {
        indexPatterns: ["bare-*"],
        priority: 10,
        template: {},
      },
    },
  ];
}
