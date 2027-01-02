// One file the commit dialog lists: drawn by the diff's own part, read once it
// nears the view, between the two sides the dialog shows (its capture, or what
// a hook changed), with a box to pick it where the dialog asks.
import { useRead, useSetting } from "@matter/sdk/window";
import { useInHand } from "@matter/ui";
import { useState } from "react";
import type { DiffFile } from "../../src/domain/diffs/shapes.ts";
import { gitService } from "../../src/git/service.ts";
import { settings } from "../../src/service.ts";
import type { MembershipId, ThreadId } from "../../src/stored/ids.ts";
import { FileDiff } from "../diff/FileDiff.tsx";

export function DialogFile({
  at,
  from,
  to,
  file,
  picked,
  disabled,
  onPick,
}: {
  at: { readonly threadId: ThreadId; readonly membershipId: MembershipId };
  from: string;
  to: string;
  file: DiffFile;
  /** With `onPick`, the file has a box: whether it is picked. */
  picked?: boolean;
  /** Its box can't be changed (a commit runs): set here, as the list sits in no fieldset. */
  disabled?: boolean;
  onPick?: (picked: boolean) => void;
}) {
  const [layout] = useSetting(settings.diffLayout);
  const [wrap] = useSetting(settings.diffWrap);
  const [colors] = useSetting(settings.diffColors);
  const hand = useInHand();
  const [near, setNear] = useState(false);
  const read = useRead(gitService.file, near ? { ...at, from, to, file } : undefined);
  return (
    <div className="code-git-file">
      {onPick !== undefined && (
        <input
          type="checkbox"
          className="matter-checkbox"
          aria-label={`Commit ${file.path}`}
          checked={picked === true}
          disabled={disabled === true}
          onChange={(event) => onPick(event.target.checked)}
        />
      )}
      <FileDiff
        foldedWhen={onPick === undefined ? undefined : true}
        file={file}
        diff={read}
        again={read.again}
        layout={hand ? "stacked" : layout}
        plain={hand}
        wrap={wrap}
        colors={colors}
        onNear={
          near
            ? undefined
            : (isNear) => {
                if (isNear) setNear(true);
              }
        }
      />
    </div>
  );
}
