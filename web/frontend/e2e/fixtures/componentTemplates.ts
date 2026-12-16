// Component template fixtures - "logs-mappings" is the one logs-template
// (templates.ts) lists under composed_of, so the two line up the way a real
// cluster's would.
import type { Scenario } from "./types";

export function buildComponentTemplates(): Scenario["componentTemplates"] {
  return [
    {
      name: "logs-mappings",
      version: 3,
      usedBy: ["logs-template"],
      template: {
        version: 3,
        template: {
          settings: { "index.refresh_interval": "30s" },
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
      name: "bare-component",
      template: {
        template: {},
      },
    },
  ];
}
