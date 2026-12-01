import { CodedError } from "@matter/sdk";
import * as Schema from "effect/Schema";
export class MergeOriginStale extends CodedError<MergeOriginStale>()("MERGE_ORIGIN_STALE", {
  message: "The branch changed since you looked; no merge was started.",
  guidance: "Read Git again.",
}) {}
export class MergeOriginFailed extends CodedError<MergeOriginFailed>()("MERGE_ORIGIN_FAILED", {
  fields: { output: Schema.String },
  message: "Git could not finish the merge.",
  guidance: "Read Git’s output. Resolve any conflicts in the worktree, then commit the merge.",
}) {}
