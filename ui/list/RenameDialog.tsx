// Renaming a thread in the hand: a sheet with the name in it, where a row's
// own field would be under the keyboard.
import { Button, ModalBackdrop, ModalPanel, TextField } from "@matter/ui";
import { useId, useState } from "react";

const TITLE_MOST = 200;

export function RenameDialog({
  title,
  onClose,
  onRename,
}: {
  title: string;
  onClose: () => void;
  onRename: (title: string) => void;
}) {
  const heading = useId();
  const [value, setValue] = useState(title);
  const name = value.trim();
  return (
    <ModalBackdrop onClose={onClose} label="Cancel">
      <ModalPanel
        as="form"
        width="narrow"
        aria-labelledby={heading}
        className="code-snooze-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (name === "") return;
          if (name !== title) onRename(name);
          onClose();
        }}
      >
        <h2 id={heading}>Rename thread</h2>
        <TextField
          aria-label="Title"
          autoFocus
          maxLength={TITLE_MOST}
          value={value}
          onChange={(event) => setValue(event.currentTarget.value)}
        />
        <div className="code-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={name === ""}>
            Rename
          </Button>
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
