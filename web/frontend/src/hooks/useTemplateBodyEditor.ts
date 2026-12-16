import { useState } from "react";
import { stringify } from "lossless-json";
import type { IndexTemplateBody } from "../api/types";
import { flattenMappings, isDescendantOf, unflattenMappings, type MappingField } from "../mappings";
import type { SettingRow } from "../components/TemplateBodyEditor";

function settingText(value: unknown): string {
  return typeof value === "string" ? value : stringify(value) ?? "";
}

function settingsToRows(settings: Record<string, unknown> | undefined): SettingRow[] {
  if (!settings) return [];
  return Object.entries(settings)
    .map(([key, value]) => ({ key, value: settingText(value) }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

function rowsToSettings(rows: SettingRow[], original: IndexTemplateBody["settings"]): Record<string, unknown> {
  const values = new Map(Object.entries(original ?? {}));
  return Object.fromEntries(rows.flatMap(({ key, value }) => {
    const name = key.trim();
    if (!name) return [];
    const previous = values.get(name);
    return [[name, values.has(name) && settingText(previous) === value ? previous : value]];
  }));
}

// Do not collapse duplicate keys or silently lose an unfinished row when switching to JSON.
function bodyError(rows: SettingRow[], fields: MappingField[]): string | null {
  const keys = new Set<string>();
  for (const { key } of rows) {
    const name = key.trim();
    if (!name) return "Enter a key for each setting.";
    if (keys.has(name)) return `Duplicate setting ${name}.`;
    keys.add(name);
  }
  if (fields.some((field) => !field.path.trim())) return "Enter a path for each mapping field.";
  return null;
}

export function useTemplateBodyEditor(onDirty: () => void) {
  const [settingsRows, setSettingsRows] = useState<SettingRow[]>([]);
  const [mappingFields, setMappingFields] = useState<MappingField[]>([]);
  const [initialFields, setInitialFields] = useState(mappingFields);

  function load(settings: Record<string, unknown> | undefined, mappings: Record<string, unknown> | undefined): void {
    setSettingsRows(settingsToRows(settings));
    const fields = flattenMappings(mappings);
    setInitialFields(fields);
    setMappingFields(fields);
  }

  function reset(): void {
    load(undefined, undefined);
  }

  function updateSettingRow(index: number, patch: Partial<SettingRow>): void {
    setSettingsRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
    onDirty();
  }

  function addSettingRow(): void {
    setSettingsRows((prev) => [...prev, { key: "", value: "" }]);
    onDirty();
  }

  function removeSettingRow(index: number): void {
    setSettingsRows((prev) => prev.filter((_, i) => i !== index));
    onDirty();
  }

  function updateMappingField(path: string, patch: Partial<MappingField>): void {
    setMappingFields((prev) => prev.map((f) => (f.path === path ? { ...f, ...patch } : f)));
    onDirty();
  }

  function removeMappingField(path: string): void {
    // Removing a branch drops descendants to prevent orphaned children re-creating the parent on save
    setMappingFields((prev) => prev.filter((f) => f.path !== path && !isDescendantOf(f.path, path)));
    onDirty();
  }

  function nextFieldPath(prefix: string): string {
    let n = 1;
    while (mappingFields.some((f) => f.path === `${prefix}field${n}`)) n++;
    return `${prefix}field${n}`;
  }

  function addMappingField(): void {
    const path = nextFieldPath("");
    setMappingFields((prev) => [...prev, { path, type: "keyword", extra: {} }]);
    onDirty();
  }

  function addChildMappingField(parentPath: string): string {
    const childPath = nextFieldPath(parentPath + ".");
    setMappingFields((prev) => {
      // Insert after the parent's descendants to keep them grouped
      let insertAt = prev.findIndex((f) => f.path === parentPath) + 1;
      while (insertAt < prev.length && isDescendantOf(prev[insertAt].path, parentPath)) insertAt++;
      const next = [...prev];
      next.splice(insertAt, 0, { path: childPath, type: "keyword", extra: {} });
      return next;
    });
    onDirty();
    return childPath;
  }

  function renameMappingField(oldPath: string, newPath: string): void {
    // Refuse rename to a path that already exists (would collapse on save)
    if (newPath !== oldPath && mappingFields.some((f) => f.path === newPath)) return;
    setMappingFields((prev) =>
      prev.map((f) => {
        if (f.path === oldPath) return { ...f, path: newPath };
        if (isDescendantOf(f.path, oldPath)) return { ...f, path: newPath + f.path.slice(oldPath.length) };
        return f;
      }),
    );
    onDirty();
  }

  function toTemplateBody(original?: IndexTemplateBody): IndexTemplateBody {
    const settings = rowsToSettings(settingsRows, original?.settings);
    return {
      ...original,
      settings: Object.keys(settings).length > 0 ? settings : undefined,
      mappings: mappingFields === initialFields
        ? original?.mappings
        : unflattenMappings(mappingFields, original?.mappings),
    };
  }

  return {
    error: bodyError(settingsRows, mappingFields),
    settingsRows,
    mappingFields,
    load,
    reset,
    addSettingRow,
    updateSettingRow,
    removeSettingRow,
    addMappingField,
    addChildMappingField,
    updateMappingField,
    removeMappingField,
    renameMappingField,
    toTemplateBody,
  };
}
