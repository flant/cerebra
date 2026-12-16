import { ConfirmDialog } from "./ConfirmDialog";

interface Props {
  count: number;
  onDiscard: () => void;
  onCancel: () => void;
}

/** The "you have unsaved changes" guard every settings dialog closes through. */
export function DiscardChangesDialog({ count, onDiscard, onCancel }: Props) {
  const one = count === 1;
  return (
    <ConfirmDialog
      title="Discard unsaved changes?"
      message={`${count} change${one ? "" : "s"} ${one ? "has" : "have"} not been saved. Closing now loses ${
        one ? "it" : "them"
      }.`}
      confirmLabel="Discard"
      danger
      onConfirm={onDiscard}
      onCancel={onCancel}
    />
  );
}
