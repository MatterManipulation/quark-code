// How a turn is named by its prompt: fails if a long first line is cut
// inside a word, or without saying it was cut.
import { assert, it } from "@effect/vitest";
import type { AgentEntry } from "@matter/sdk";
import { turnMessages } from "../../src/review/turn-messages.ts";

it("names a turn by its prompt's first line, cut at a word with an ellipsis", () => {
  const long = `Now also add an exported function div(a, b) that returns a / b in math.js and ${"more ".repeat(20)}`;
  const entries = [
    { kind: "message", id: "m1", from: { kind: "person" }, text: `${long}\nsecond line` },
    { kind: "turn", id: "t1" },
    { kind: "message", id: "m2", from: { kind: "person" }, text: "Short one" },
    { kind: "turn", id: "t2" },
  ] as unknown as AgentEntry[];
  const names = turnMessages(entries);
  const first = names.get("t1") ?? "";
  assert.isTrue(first.endsWith("…"));
  assert.isAtMost([...first].length, 100);
  assert.isTrue(long.startsWith(first.slice(0, -1)));
  assert.isTrue(long[first.length - 1] === " ");
  assert.strictEqual(names.get("t2"), "Short one");
});
