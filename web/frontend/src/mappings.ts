// Every field type OpenSearch documents, in the docs' own categories:
// docs.opensearch.org/latest/mappings/supported-field-types/. "Derived" is
// left out - it lives in the mapping's `derived` object, not a field's type.
// A type outside this list is still accepted; see FieldTypePicker.
export const FIELD_TYPE_GROUPS = [
  { label: "Core", types: ["alias", "boolean", "binary"] },
  { label: "String", types: ["text", "match_only_text", "keyword", "constant_keyword", "icu_collation_keyword", "wildcard", "token_count", "version"] },
  { label: "Numeric", types: ["byte", "short", "integer", "long", "unsigned_long", "half_float", "float", "double", "scaled_float"] },
  { label: "Date and time", types: ["date", "date_nanos"] },
  { label: "IP", types: ["ip"] },
  { label: "Geographic", types: ["geo_point", "geo_shape"] },
  { label: "Cartesian", types: ["xy_point", "xy_shape"] },
  { label: "Range", types: ["integer_range", "long_range", "double_range", "float_range", "ip_range", "date_range"] },
  { label: "Object", types: ["object", "nested", "flat_object", "join"] },
  { label: "Autocomplete", types: ["completion", "search_as_you_type"] },
  { label: "Vector", types: ["knn_vector", "sparse_vector"] },
  { label: "Specialized search", types: ["semantic", "rank_feature", "rank_features", "percolator", "star_tree"] },
] as const;

export interface MappingField {
  /** Dotted path, e.g. "user.address.city". */
  path: string;
  type: string;
  segments?: string[];
  implicitObject?: boolean;
  /** Other mapping params beyond "type" and "properties" (analyzer, format, fields…), kept as-is. */
  extra: Record<string, unknown>;
}

interface RawMappingNode {
  type?: string;
  properties?: Record<string, RawMappingNode>;
  [key: string]: unknown;
}

/**
 * Flattens an ES mappings tree into one dotted-path row per field, the shape
 * the settings editors already use. An "object" with no explicit type keeps a
 * row of its own, so the editor can add a child under it.
 */
export function flattenMappings(mappings: Record<string, unknown> | undefined): MappingField[] {
  const root = (mappings?.properties as Record<string, RawMappingNode> | undefined) ?? {};
  const out: MappingField[] = [];
  walk(root, [], out);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function walk(properties: Record<string, RawMappingNode>, parent: string[], out: MappingField[]): void {
  for (const [name, node] of Object.entries(properties)) {
    const segments = [...parent, name];
    const path = segments.join(".");
    const { type, properties: childProps, ...extra } = node;
    const field: MappingField = { path, type: type ?? (childProps ? "object" : ""), extra };
    out.push(field);
    if (segments.some((segment) => segment.includes("."))) field.segments = segments;
    if (type === undefined && childProps !== undefined) field.implicitObject = true;
    if (childProps) walk(childProps, segments, out);
  }
}

/**
 * Rebuilds an ES mappings tree from the flat field list. An object/nested
 * field becomes a branch once a deeper path appears under it, a leaf if not.
 */
export function unflattenMappings(
  fields: MappingField[], original?: Record<string, unknown>,
): Record<string, unknown> {
  const root: Record<string, RawMappingNode> = Object.create(null);
  for (const field of fields) {
    const segments = field.segments?.join(".") === field.path ? field.segments : field.path.split(".");
    let cursor = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      cursor[seg] ??= { type: "object", properties: Object.create(null) };
      cursor[seg].properties ??= Object.create(null);
      cursor = cursor[seg].properties!;
    }
    const leaf = segments[segments.length - 1];
    const node: RawMappingNode = { ...field.extra };
    if (field.type && !(field.implicitObject && field.type === "object")) node.type = field.type;
    if (cursor[leaf]?.properties) node.properties = cursor[leaf].properties;
    cursor[leaf] = node;
  }
  const { properties: _properties, ...rootOptions } = original ?? {};
  return Object.keys(root).length > 0 ? { ...rootOptions, properties: root } : rootOptions;
}

/** A path "a.b.c" belongs under every one of "a", "a.b" as a descendant. */
export function isDescendantOf(path: string, ancestor: string): boolean {
  return path.startsWith(ancestor + ".");
}
