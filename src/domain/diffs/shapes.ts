// What a diff is as it travels: the two sides compared, the files changed and
// one file drawn. The backend reads them from Git (`diffs.ts`, `parse.ts`) and
// the window draws them (`ui/diff/`), so each shape has one owner, here. No
// Node here: the window imports these.
import * as Schema from "effect/Schema";
import { ObjectId } from "../thread.ts";

/** One repository's two sides: commits or trees, as Git names them. */
export class Comparison extends Schema.Class<Comparison>("Comparison")({
  /** The repository's id. */
  repository: Schema.String,
  from: ObjectId,
  to: ObjectId,
  /** Both sides are points, each a commit on the HEAD it was taken on (a
   * turn's): what a pull or merge brought in is left out of its files. */
  points: Schema.optionalKey(Schema.Literal(true)),
}) {}

/** One commit of a thread's branch, as its list shows it. */
export const BranchCommit = Schema.Struct({
  sha: ObjectId,
  subject: Schema.String,
  /** When it was committed, in ms. */
  at: Schema.Finite,
});
export type BranchCommit = typeof BranchCommit.Type;

/** Commits a branch's list holds at most: the newest. */
export const BRANCH_COMMITS = 100;

/** Files a page lists. */
export const PAGE = 200;
/** Past this, a side of a file isn't drawn as a diff. */
export const SHOWN_BYTES = 1024 * 1024;
/** Characters of a line the window shows at most: a minified bundle's one
 * line, drawn whole, would freeze its layout. Prose and data fit. */
export const LINE_SHOWN = 5_000;

/** A path as Git lists it: bounded, since one comes back from the window. */
const GitPath = Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(4096));
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const FileStatus = Schema.Literals([
  "added",
  "modified",
  "deleted",
  "renamed",
  "type_changed",
]);
export type FileStatus = typeof FileStatus.Type;

export const DiffFile = Schema.Struct({
  path: GitPath,
  /** Where a renamed file was. */
  from: Schema.NullOr(GitPath),
  status: FileStatus,
  kind: Schema.Literals(["text", "binary", "symlink", "submodule"]),
  additions: Count,
  deletions: Count,
  /** Both sides as Git names them: a Viewed mark holds for exactly this pair. */
  pair: Schema.String.check(Schema.isMaxCodePoints(300)),
  /** Hidden when the panel hides tests. */
  test: Schema.Boolean,
});
export type DiffFile = typeof DiffFile.Type;

export const DiffLine = Schema.Struct({
  kind: Schema.Literals(["context", "add", "del"]),
  text: Schema.String,
  old: Schema.NullOr(Count),
  new: Schema.NullOr(Count),
});
export type DiffLine = typeof DiffLine.Type;

export const Hunk = Schema.Struct({
  /** What it is in the diff it was read from: its place on each side and
   * its lines, digested. An Undo names it by this, so a diff read another
   * way (whitespace shown, or hidden) or changed since has no such hunk. */
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(64)),
  /** Unchanged lines folded before it, counted on the old side. */
  folded: Count,
  lines: Schema.Array(DiffLine),
});
export type Hunk = typeof Hunk.Type;

/** Whether a comparison's whitespace changes are shown, or left out of its
 * lines and counts. */
export const Whitespace = Schema.Literals(["shown", "hidden"]);
export type Whitespace = typeof Whitespace.Type;

export const FileDiff = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("text"), hunks: Schema.Array(Hunk) }),
  /** Its sides differ only in whitespace, which is hidden. */
  Schema.Struct({ kind: Schema.Literal("whitespace") }),
  /** Over `SHOWN_BYTES` on a side: listed, not drawn. */
  Schema.Struct({ kind: Schema.Literal("large"), bytes: Count }),
  Schema.Struct({ kind: Schema.Literals(["binary", "symlink", "submodule"]) }),
]);
export type FileDiff = typeof FileDiff.Type;

const cutAt = (text: string, most: number): string => {
  if (text.length <= most) return text;
  // Never between the two halves of one character.
  const start = text.slice(0, most).replace(/[\uD800-\uDBFF]$/, "");
  return `${start} … ${(text.length - start.length).toLocaleString("en")} more characters`;
};

/** A line as the window shows it: past `LINE_SHOWN` cut, saying how much was. */
export const lineCut = (text: string): string => cutAt(text, LINE_SHOWN);

/** A file's diff as the window shows it, its lines past `most` cut. Its hunks
 * keep their ids, which are of the whole lines, so an Undo finds them. */
export const linesCut = (diff: FileDiff, most = LINE_SHOWN): FileDiff =>
  diff.kind !== "text"
    ? diff
    : {
        ...diff,
        hunks: diff.hunks.map((hunk) => ({
          ...hunk,
          lines: hunk.lines.map((line) =>
            line.text.length <= most ? line : { ...line, text: cutAt(line.text, most) },
          ),
        })),
      };
