// Adapted from T3 Code (MIT, © T3 Tools Inc.): components/sidebar/SidebarThreadRow.tsx
// (the snooze menu's Custom…)
// Snooze's Custom…: a day and time of the person's choosing, tomorrow at
// nine to start with, refused once it has passed (T3's words for it).
import { Button, ModalBackdrop, ModalPanel, ProblemNotice, TextField } from "@matter/ui";
import { useId, useState } from "react";

/** A time as a `datetime-local` field holds it, in the person's own day. */
const fieldValue = (at: number): string => {
  const day = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}T${two(day.getHours())}:${two(day.getMinutes())}`;
};

/** Tomorrow at nine, in the person's own day. */
const tomorrowAtNine = (now: number): number => {
  const day = new Date(now);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, 9).getTime();
};

export function SnoozeDialog({
  what,
  onClose,
  onSnooze,
}: {
  /** What is snoozed, as the heading names it: a thread's title, or "3 threads". */
  what: string;
  onClose: () => void;
  /** Snoozes until the time chosen, already checked to be ahead. */
  onSnooze: (until: number) => void;
}) {
  const heading = useId();
  const [value, setValue] = useState(() => fieldValue(tomorrowAtNine(Date.now())));
  const [problem, setProblem] = useState<{ message: string; guidance?: string }>();
  return (
    <ModalBackdrop onClose={onClose} label="Cancel">
      <ModalPanel
        as="form"
        width="narrow"
        aria-labelledby={heading}
        className="code-snooze-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          const until = new Date(value).getTime();
          if (Number.isNaN(until)) return setProblem({ message: "Choose a day and a time." });
          // Checked as it is chosen: a time can pass while the dialog is open.
          if (until <= Date.now())
            return setProblem({
              message: "That snooze time has passed.",
              guidance: "Choose another time.",
            });
          onSnooze(until);
          onClose();
        }}
      >
        <h2 id={heading} className="code-truncate">
          Snooze {what}
        </h2>
        <p className="code-hint">It comes back to your list then, marked Woke.</p>
        <TextField
          type="datetime-local"
          aria-label="Snooze until"
          value={value}
          invalid={problem !== undefined}
          onChange={(event) => {
            setValue(event.currentTarget.value);
            setProblem(undefined);
          }}
        />
        <ProblemNotice problem={problem} />
        <div className="code-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">
            Snooze
          </Button>
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
