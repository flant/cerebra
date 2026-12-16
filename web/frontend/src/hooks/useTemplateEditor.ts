import { useEffect, useState } from "react";
import { ApiRequestError } from "../api/client";
import type { ComponentTemplateDetail, IndexTemplateBody } from "../api/types";
import { useDefinitionEditor } from "../components/DefinitionEditor";
import { useMe } from "./useMeContext";
import { useTemplateBodyEditor } from "./useTemplateBodyEditor";

export interface TemplateModalProps {
  host: string;
  templateName: string | null;
  onClose: () => void;
  onSaved: () => void;
}

interface Options<T extends ComponentTemplateDetail> {
  get: (host: string, name: string) => Promise<T>;
  put: (host: string, name: string, draft: T, revision: string | null) => Promise<unknown>;
  encode: (detail: T) => string;
  decode: (text: string) => T;
  build: ((base: T | null, template: IndexTemplateBody) => T) | null;
  applyFields?: (detail: T | null) => void;
  valid?: (draft: T) => boolean;
}

export function useTemplateEditor<T extends ComponentTemplateDetail>(
  { host, templateName, onSaved }: TemplateModalProps,
  { get, put, encode, decode, build, applyFields, valid }: Options<T>,
) {
  const { can } = useMe();
  const canEdit = can("index:template:write");
  const isNew = templateName === null;

  const [name, setName] = useState(templateName ?? "");
  const [loading, setLoading] = useState(!isNew);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Import replaces the editable definition, never the precondition for this target.
  const [revision, setRevision] = useState<string | null | undefined>(isNew ? null : undefined);
  const [base, setBase] = useState<T | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [editCount, setEditCount] = useState(0);
  const body = useTemplateBodyEditor(markDirty);

  function markDirty() {
    setDirty(true);
    setEditCount((count) => count + 1);
    setSaveError(null);
  }

  function apply(detail: T) {
    setBase(detail);
    applyFields?.(detail);
    body.load(detail.template.settings, detail.template.mappings);
  }

  useEffect(() => {
    if (templateName === null) {
      applyFields?.(null);
      body.reset();
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    get(host, templateName)
      .then((detail) => {
        if (cancelled) return;
        setRevision(detail.revision);
        apply(detail);
      })
      .catch((err) => !cancelled && setLoadError(err instanceof ApiRequestError ? err.message : "Failed to load"))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // Only changing the target should replace an in-progress draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, templateName, get]);

  const editor = useDefinitionEditor({
    form: !build || body.error ? null : build(base, body.toTemplateBody(base?.template)),
    encode,
    decode,
    apply,
    markDirty,
    editCount,
    name: name.trim(),
    canEdit,
    busy: saving,
    maxImportBytes: 1 * 1024 * 1024,
  });
  const draft = editor.value;
  const busy = saving || editor.importing;
  const editable = canEdit && !busy;
  const nameValid = !isNew || /^[a-z0-9][a-z0-9_.-]*$/.test(name);
  const canSave = editable && nameValid && !loading && !loadError && revision !== undefined
    && draft !== null && (!valid || valid(draft));

  async function save() {
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      await put(host, name.trim(), draft, revision);
      onSaved();
    } catch (err) {
      setSaveError(err instanceof ApiRequestError ? err.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  }

  return {
    templateName, name, setName, nameValid, dirty, markDirty, loading, loadError,
    body, editor, busy, editable, canSave, save, saving, saveError,
  };
}
