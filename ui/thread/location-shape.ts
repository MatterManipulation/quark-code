// The thread view's saved place: what this window shows, as the person or an
// agent's matter_window_open chose it. A param left out shows the default
// (the newest turn, the newest commit, the thread's first panel) and stays
// out: a default is never written, or it would pin. What is the thread's, not
// the window's (the details card's repository, the terminal drawer), Code keeps
// once for every window. Schemas only, also read by the build.

import * as Schema from "effect/Schema";
import { ObjectId } from "../../src/domain/object-id.ts";
import { MembershipId, RepositoryId, ThreadId } from "../../src/stored/ids.ts";

export const ThreadParams = Schema.Struct({
  id: ThreadId,
  panel: Schema.optionalKey(
    Schema.Literals(["changes", "pr", "files", "add", "held"]).annotate({
      description:
        "The tab beside the thread: pr is its pull requests; add is where an item is added; held shows `held`.",
    }),
  ),
  pr: Schema.optionalKey(
    MembershipId.annotate({
      description:
        "With panel pr, in a thread with several: the repository whose pull request shows; left out, the list.",
    }),
  ),
  prTab: Schema.optionalKey(
    Schema.Literals(["summary", "guide", "timeline", "code"]).annotate({
      description: "With panel pr: the pull request's Summary, Guide, Timeline or Code.",
    }),
  ),
  prCommit: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,64}$/)).annotate({
      description: "With prTab code: one of the pull request's commits; left out, all of them.",
    }),
  ),
  held: Schema.optionalKey(
    Schema.String.check(Schema.isBetweenCodePoints(1, 2048)).annotate({
      description:
        "With panel held: which item the thread holds, by its gluon key or video:<path>.",
    }),
  ),
  repository: Schema.optionalKey(
    RepositoryId.annotate({
      description: "The repository the file or commit is in, where the thread has several.",
    }),
  ),
  file: Schema.optionalKey(
    Schema.String.check(Schema.isBetweenCodePoints(1, 4096)).annotate({
      description:
        "In Changes, a repository-relative path; in Files, a path inside the thread's folder.",
    }),
  ),
  line: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000_000 }))),
  comparison: Schema.optionalKey(Schema.Literals(["thread", "turn", "commit", "since", "history"])),
  point: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description: "The checkpoint point of the turn shown.",
    }),
  ),
  commit: Schema.optionalKey(
    ObjectId.annotate({ description: "One of this thread's branch commits, as history lists it." }),
  ),
});
export type ThreadParams = typeof ThreadParams.Type;
