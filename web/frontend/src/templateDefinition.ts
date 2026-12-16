import { LosslessNumber, parse, stringify } from "lossless-json";
import type { ComponentTemplateDetail, IndexTemplateBody, IndexTemplateDetail } from "./api/types";

type Definition = Record<string, unknown>;

function isObject(value: unknown): value is Definition {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof LosslessNumber);
}

function object(value: unknown, label: string): Definition {
  if (!isObject(value)) throw new Error(`${label} must be a JSON object.`);
  return value;
}

function strings(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string" && item.trim())) {
    throw new Error(`${label} must be an array of non-empty strings.`);
  }
  if (new Set(value).size !== value.length) throw new Error(`${label} contains a duplicate entry.`);
  return value;
}

// Both fields are int64 in the API. Converting the input through Number would round large priorities.
export function templateInteger(text: string): LosslessNumber | null {
  if (!/^-?(0|[1-9]\d{0,18})$/.test(text)) return null;
  const value = BigInt(text);
  return value >= -(1n << 63n) && value < (1n << 63n) ? new LosslessNumber(text) : null;
}

function integer(value: unknown, label: string): LosslessNumber {
  if (!(value instanceof LosslessNumber) || !templateInteger(value.toString())) {
    throw new Error(`${label} must be a 64-bit integer.`);
  }
  return value;
}

// Match the dotted setting names returned by Cerebra's template readers.
function flattenSettings(settings: Definition): Definition {
  const entries = new Map<string, unknown>();
  function collect(value: Definition, prefix: string) {
    for (const [key, nested] of Object.entries(value)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (!key.trim() || key.trim() !== key) throw new Error("Enter a non-empty setting key without surrounding spaces.");
      if (isObject(nested) && Object.keys(nested).length) collect(nested, path);
      else if (entries.has(path)) throw new Error(`Duplicate setting ${path}.`);
      else entries.set(path, nested);
    }
  }
  collect(settings, "");
  return Object.fromEntries(entries);
}

// The mapping editor walks properties recursively, so validate the tree before replacing the draft.
function checkProperties(value: unknown): void {
  if (value === undefined) return;
  for (const [name, node] of Object.entries(object(value, "Mapping properties"))) {
    const field = object(node, `Mapping for "${name}"`);
    if (field.type !== undefined && typeof field.type !== "string") {
      throw new Error(`Mapping type for "${name}" must be a string.`);
    }
    checkProperties(field.properties);
  }
}

function readBody(value: unknown): IndexTemplateBody {
  const { settings, mappings, aliases, ...extra } = object(value, "template");
  const fields = mappings === undefined ? undefined : object(mappings, "template.mappings");
  checkProperties(fields?.properties);
  return {
    ...(settings === undefined ? {} : { settings: flattenSettings(object(settings, "template.settings")) }),
    ...(fields && { mappings: fields }),
    ...(aliases === undefined ? {} : { aliases: object(aliases, "template.aliases") }),
    ...(Object.keys(extra).length ? { extra } : {}),
  };
}

function readComponent({ template, _meta, version, ...extra }: Definition): ComponentTemplateDetail {
  for (const key of ["name", "revision", "index_templates", "component_templates", "index_patterns", "priority", "composed_of"]) {
    if (Object.hasOwn(extra, key)) throw new Error(`Unexpected "${key}". Enter a single template definition.`);
  }
  return {
    template: readBody(template),
    ...(version === undefined ? {} : { version: integer(version, "version") }),
    ...(_meta === undefined ? {} : { meta: object(_meta, "_meta") }),
    ...(Object.keys(extra).length ? { extra } : {}),
  };
}

export function decodeComponentTemplate(text: string): ComponentTemplateDetail {
  return readComponent(object(parse(text), "Component template"));
}

export function decodeIndexTemplate(text: string): IndexTemplateDetail {
  const { index_patterns, composed_of, priority, template = {}, ...rest } = object(parse(text), "Index template");
  const optional = rest.ignore_missing_component_templates;
  if (optional !== undefined) strings(optional, "ignore_missing_component_templates");
  return {
    ...readComponent({ template, ...rest }),
    indexPatterns: strings(index_patterns, "index_patterns"),
    priority: priority === undefined ? 0 : integer(priority, "priority"),
    ...(composed_of === undefined ? {} : { composedOf: strings(composed_of, "composed_of") }),
  };
}

// Files contain the cluster PUT body. The URL and the original revision belong to the open dialog.
function nativeComponent({ template, meta, version, extra }: ComponentTemplateDetail): Definition {
  const { extra: bodyExtra, ...body } = template;
  return { ...extra, version, _meta: meta, template: { ...bodyExtra, ...body } };
}

export function encodeComponentTemplate(detail: ComponentTemplateDetail): string {
  return stringify(nativeComponent(detail), null, 2)!;
}

export function encodeIndexTemplate(detail: IndexTemplateDetail): string {
  return stringify({
    index_patterns: detail.indexPatterns,
    priority: detail.priority,
    composed_of: detail.composedOf,
    ...nativeComponent(detail),
  }, null, 2)!;
}
