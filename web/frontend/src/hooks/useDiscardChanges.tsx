import { useState } from "react";
import { DiscardChangesDialog } from "../components/DiscardChangesDialog";

export function useDiscardChanges(count: number, onClose: () => void) {
  const [confirm, setConfirm] = useState(false);

  function requestClose() {
    if (count > 0) setConfirm(true);
    else onClose();
  }

  const dialog = confirm && (
    <DiscardChangesDialog
      count={count}
      onDiscard={() => {
        setConfirm(false);
        onClose();
      }}
      onCancel={() => setConfirm(false)}
    />
  );

  return { requestClose, dialog };
}
