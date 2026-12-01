// Matter's `Copies`, served: a subagent's own worktrees planned and opened.
import { Copies as CopiesHook, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CopyId } from "../stored/ids.ts";
import { Copies, CopyGone } from "./copies.ts";

export const copiesHandlers = Effect.map(Copies, (copies) =>
  implement(CopiesHook, {
    plan: copies.plan,
    open: ({ copy }) =>
      Schema.is(CopyId)(copy)
        ? Effect.map(copies.open(copy), (instructions) => ({ instructions }))
        : Effect.fail(new CopyGone()),
  }),
);
