import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";
import { RepositoryId } from "../src/stored/ids.ts";
import { LineReplyAt, LineReplyInput } from "../src/stored/review.ts";

import { PullParams, PullsParams } from "./pulls/place.ts";
import { ThreadParams } from "./thread/location-shape.ts";

export const views = defineViews({
  /** The start: a draft for a new thread, in a repository or none. */
  start: {
    title: "New thread",
    params: Schema.Struct({
      repository: Schema.optionalKey(RepositoryId),
      /** Opened on no repository (New thread with no repository). */
      scratch: Schema.optionalKey(Schema.Literal(true)),
    }),
  },
  thread: { title: "Thread", params: ThreadParams },
  repositories: {
    title: "Repositories",
    params: Schema.Struct({
      /** The repository to bring into view. */
      repository: Schema.optionalKey(RepositoryId),
      /** Opens Settings → Connections for a sign-in waiting there. */
      connections: Schema.optionalKey(Schema.Literal(true)),
    }),
  },
  worktrees: { title: "Worktrees", params: Schema.Struct({}) },
  /** The open pull requests that involve the person, in Code's repositories. */
  pulls: { title: "Pull requests", params: PullsParams },
  /** On a phone, one pull request whole, Back going to the list as it was left. */
  pull: { title: "Pull request", params: PullParams, parent: "pulls" },
  /** A thread as a gluon: held by another quark or a conversation, drawn
   * live there, and opened at its place. */
  "thread-gluon": { title: "Code thread", gluon: { place: "thread" } },
  /** The agent's reply on a line, as one line in its conversation. */
  replied: { title: "Reply on lines", card: { input: LineReplyInput, result: LineReplyAt } },
});
