import * as Effect from "effect/Effect";
import { Git, text } from "./git.ts";

/** The commit `revision` names in the clone, if it names one. */
export const commitOf = (repository: string, cwd: string, revision: string) =>
  Effect.gen(function* () {
    const ran = yield* (yield* Git).run(
      ["rev-parse", "--verify", "--quiet", "--end-of-options", `${revision}^{commit}`],
      { cwd, repository, ok: [1] },
    );
    return ran.code === 0 ? text(ran.stdout).trim() : null;
  });
