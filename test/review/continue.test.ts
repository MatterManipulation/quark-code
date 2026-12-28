// Continue after an earlier turn can't be undone: its card says which thread
// goes back to which turn and what goes, and the yes holds only for the
// conversation the card was shown.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { PersonAnswer } from "@matter/testing";
import * as Effect from "effect/Effect";
import { reviewAgentService, reviewService } from "../../src/review/service.ts";
import { folderOf, forksOf, startedThread, threadOf, withRepository } from "../threads-testing.ts";

/** Two turns that wrote `a.txt`, and a card answered by `answer`. */
const twoTurns = (answer: () => PersonAnswer | Effect.Effect<PersonAnswer>) =>
  Effect.gen(function* () {
    const code = yield* withRepository({ "a.txt": "first\n" }, { answer: () => answer() });
    yield* code.quark.permit("change-threads", true);
    const { id, membership } = yield* startedThread(
      code.quark,
      code.repository.id,
      "Add a greeting",
    );
    const { agentKey } = yield* threadOf(code.quark, id);
    const folder = folderOf(code.quark, id, membership);
    for (let n = 1; n <= 2; n++) {
      yield* code.turn(agentKey, true);
      yield* code.quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= n * 2 - 1);
      writeFileSync(join(folder, "a.txt"), `turn ${n}\n`);
      yield* code.turn(agentKey, false);
      yield* code.quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= n * 2);
    }
    return { ...code, id, agentKey };
  });

describe("Continue after an earlier turn", () => {
  // Fails if the card says only "this turn": no thread, no turn, nothing of what goes.
  it.effect("names the thread, the turn with its prompt, and what goes back", () =>
    Effect.gen(function* () {
      const code = yield* twoTurns(() => "cancelled");
      const { title } = yield* threadOf(code.quark, code.id);
      for (const files of [false, true]) {
        yield* Effect.exit(
          code.quark.agent.call(reviewAgentService.continueAfterTurn, {
            threadId: code.id,
            point: 1,
            files,
          }),
        );
        const card = code.quark.asked.at(-1)?.input;
        assert.strictEqual(card?.title, `Continue ${title} after Turn 1?`);
        assert.deepInclude(card?.rows ?? [], { label: "Turn 1", value: "Add a greeting" });
        assert.deepInclude(card?.rows ?? [], { label: "Goes back over", value: "1 later turn" });
        if (files) assert.include(JSON.stringify(card?.rows), "a.txt changes");
        else assert.notInclude(JSON.stringify(card?.rows), "a.txt");
      }
    }),
  );

  // Fails if a turn that ended while the card waited, touching no file, is
  // rewound past on the person's yes.
  it.effect("refuses when the conversation moved on while its card waited", () =>
    Effect.gen(function* () {
      let during: Effect.Effect<void> = Effect.void;
      const code = yield* twoTurns(() => Effect.as(during, "confirmed" as const));
      during = Effect.andThen(code.turn(code.agentKey, true), code.turn(code.agentKey, false));
      const refused = yield* Effect.flip(
        code.quark.agent.call(reviewAgentService.continueAfterTurn, {
          threadId: code.id,
          point: 1,
          files: false,
        }),
      );
      assert.strictEqual(refused._tag, "CONVERSATION_MOVED");
      assert.lengthOf(forksOf(code.quark), 0);
      assert.strictEqual((yield* threadOf(code.quark, code.id)).agentKey, code.agentKey);
    }),
  );
});
