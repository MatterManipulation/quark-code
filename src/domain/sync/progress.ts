// How far a clone has got, read from the lines `git clone --progress` prints.
import * as Option from "effect/Option";

export interface CloneProgress {
  /** Git's own name for what it is doing ("Receiving objects"). */
  readonly stage: string;
  readonly completed: number;
  readonly total: number;
}

const LINE =
  /^(?:remote: )?(Counting objects|Compressing objects|Receiving objects|Resolving deltas|Updating files):\s+\d+% \((\d+)\/(\d+)\)/;

/** The progress a line of Git's names, none for any other line. */
export const cloneProgress = (line: string): Option.Option<CloneProgress> => {
  const found = LINE.exec(line);
  if (found === null) return Option.none();
  const [, stage = "", completed = "", total = ""] = found;
  return Option.some({ stage, completed: Number(completed), total: Number(total) });
};
