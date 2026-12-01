// What a restore can be asked to put back, as it travels from the window:
// a thread or one repository to a point, one file to a side it had, one hunk
// of a diff taken back. Each names its repository by id and its sides by
// object id. No Node here: the window imports these.
import * as Schema from "effect/Schema";
import { Comparison, Hunk, Whitespace } from "../diffs/shapes.ts";
import { ObjectId } from "../thread.ts";

/** Files one restore writes at most. */
export const RESTORE_AT_MOST = 5_000;

const Point = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
  description: "Point from read_thread_history.",
});
const GitPath = Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(4096));

export const RestoreTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("thread"), point: Point }),
  Schema.Struct({ kind: Schema.Literal("repository"), repository: Schema.String, point: Point }),
  Schema.Struct({
    kind: Schema.Literal("file"),
    repository: Schema.String,
    source: ObjectId.annotate({
      description: "Source tree or commit. Use comparison.to for a turn's final file.",
    }),
    path: GitPath,
  }),
  Schema.Struct({
    kind: Schema.Literal("hunk"),
    comparison: Comparison,
    path: GitPath,
    renamedFrom: Schema.NullOr(GitPath),
    /** The hunk the person pointed at, by its id in the diff they were
     * shown, read with this whitespace setting. */
    hunk: Hunk.fields.id,
    whitespace: Whitespace,
  }),
]);
export type RestoreTarget = typeof RestoreTarget.Type;
