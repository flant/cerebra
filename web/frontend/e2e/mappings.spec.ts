import { expect, test } from "@playwright/test";
import { flattenMappings, isDescendantOf, unflattenMappings, type MappingField } from "../src/mappings";

test("flattenMappings turns a leaf-only tree into dotted-path rows", () => {
  const fields = flattenMappings({
    properties: {
      event_type: { type: "keyword" },
      timestamp: { type: "date" },
    },
  });
  expect(fields).toEqual([
    { path: "event_type", type: "keyword", extra: {} },
    { path: "timestamp", type: "date", extra: {} },
  ]);
});

test("flattenMappings descends into nested properties and emits the parent row too", () => {
  const fields = flattenMappings({
    properties: {
      user: {
        properties: {
          name: { type: "text" },
          address: {
            properties: {
              city: { type: "keyword" },
            },
          },
        },
      },
    },
  });
  const paths = fields.map((f) => f.path);
  expect(paths).toEqual(["user", "user.address", "user.address.city", "user.name"]);
  const user = fields.find((f) => f.path === "user")!;
  expect(user.type).toBe("object");
  const address = fields.find((f) => f.path === "user.address")!;
  expect(address.type).toBe("object");
});

test("flattenMappings keeps extra mapping params (analyzer, format, fields) untouched", () => {
  const fields = flattenMappings({
    properties: {
      title: { type: "text", analyzer: "standard", fields: { raw: { type: "keyword" } } },
    },
  });
  expect(fields).toEqual([
    {
      path: "title",
      type: "text",
      extra: { analyzer: "standard", fields: { raw: { type: "keyword" } } },
    },
  ]);
});

test("flattenMappings on an empty/missing mapping returns no rows", () => {
  expect(flattenMappings(undefined)).toEqual([]);
  expect(flattenMappings({})).toEqual([]);
});

test("unflattenMappings is the inverse of flattenMappings for a leaf-only tree", () => {
  const original = {
    properties: {
      event_type: { type: "keyword" },
      timestamp: { type: "date" },
    },
  };
  const roundTripped = unflattenMappings(flattenMappings(original));
  expect(roundTripped).toEqual(original);
});

test("unflattenMappings rebuilds nested object branches from flat paths", () => {
  const fields: MappingField[] = [
    { path: "user.name", type: "text", extra: {} },
    { path: "user.address.city", type: "keyword", extra: {} },
  ];
  expect(unflattenMappings(fields)).toEqual({
    properties: {
      user: {
        type: "object",
        properties: {
          name: { type: "text" },
          address: {
            type: "object",
            properties: {
              city: { type: "keyword" },
            },
          },
        },
      },
    },
  });
});

test("unflattenMappings keeps an explicit parent type (e.g. nested) instead of defaulting to object", () => {
  const fields: MappingField[] = [
    { path: "comments", type: "nested", extra: {} },
    { path: "comments.author", type: "keyword", extra: {} },
  ];
  const tree = unflattenMappings(fields);
  const comments = (tree.properties as Record<string, { type?: string }>).comments;
  expect(comments.type).toBe("nested");
});

test("isDescendantOf matches only true descendants, not siblings sharing a prefix", () => {
  expect(isDescendantOf("user.name", "user")).toBe(true);
  expect(isDescendantOf("user.address.city", "user")).toBe(true);
  expect(isDescendantOf("username", "user")).toBe(false);
  expect(isDescendantOf("user", "user")).toBe(false);
});

test("mapping edits preserve root options and unrelated literal dotted fields", () => {
  const original = {
    dynamic: "strict",
    subobjects: false,
    dynamic_templates: [{ labels: { match: "label_*", mapping: { type: "keyword" } } }],
    properties: {
      "labels.name": { type: "keyword" },
      message: { type: "text" },
    },
  };
  const fields = flattenMappings(original).map((field) =>
    field.path === "message" ? { ...field, type: "keyword" } : field,
  );
  expect(unflattenMappings(fields, original)).toEqual({
    ...original,
    properties: { ...original.properties, message: { type: "keyword" } },
  });
});
