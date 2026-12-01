// What the tests of subagents' copies share: a thread with a copy planned as
// Matter plans one, and the copies' rows read from Code's database.
import { join } from "node:path";
import { Copies } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import type { ThreadId } from "../src/stored/ids.ts";
import { type Code, inStore, threadOf } from "./threads-testing.ts";

export interface Row {
  readonly id: string;
  readonly copy: string;
  readonly helper: string;
  readonly folder: string;
  readonly branch: string;
  readonly base: string;
  readonly worktree: "present" | "removed";
  readonly settling: "pending" | "kept" | null;
  readonly port: number | null;
}

/** A subagent's id, as Matter names one. */
const newHelper = () => crypto.randomUUID().replaceAll("-", "");

/** Plans a copy for a subagent of the thread's agent. */
export const planned = (quark: Code, id: ThreadId, name = "Row icons", starter?: string) =>
  Effect.gen(function* () {
    const { agentKey } = yield* threadOf(quark, id);
    return yield* quark.call(Copies.plan, {
      agent: agentKey,
      helper: newHelper(),
      name,
      ...(starter === undefined ? {} : { starter }),
    });
  });

export const opened = (quark: Code, copy: string) => quark.call(Copies.open, { copy });

/** A copy planned and opened, as before its subagent's first turn. */
export const copyIn = (quark: Code, id: ThreadId, name?: string) =>
  Effect.tap(planned(quark, id, name), ({ copy }) => opened(quark, copy));

/** Waits, on the computer's own clock, until `done`. */
export const eventually = (done: () => boolean) =>
  Effect.promise(async () => {
    for (let tries = 0; !done(); tries += 1) {
      if (tries > 1000) throw new Error("It never came");
      await new Promise((later) => setTimeout(later, 10));
    }
  });

export const rowsOf = (quark: Code, copy: string) =>
  inStore(quark, (db) =>
    db.prepare("SELECT * FROM subagent_copies WHERE copy = ? ORDER BY rowid").all(copy),
  ) as Row[];

export const rowOf = (quark: Code, copy: string, index = 0): Row => {
  const row = rowsOf(quark, copy)[index];
  if (row === undefined) throw new Error("no such copy");
  return row;
};

/** A copy's worktree, its first unless said. */
export const copyFolder = (quark: Code, copy: string, index = 0) =>
  join(quark.dataDir, "s", copy, rowOf(quark, copy, index).folder);
