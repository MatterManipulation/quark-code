// A head a window or an agent names stands for the head read from the host
// only as that head or its start: never longer, never another.
import { assert, describe, it } from "@effect/vitest";
import { headNamed } from "../../../src/domain/prs/diff.ts";
import { ReadHead } from "../../../src/domain/prs/model.ts";

describe("A named head", () => {
  const read = ReadHead.make("7c981936881a9e27d0a462d5ee9675701c1dfdbd");
  const short = ReadHead.make("732c48f0e4fa");

  it("names the read head whole or by its start, and answers the read one", () => {
    assert.strictEqual(headNamed(read, read), read);
    assert.strictEqual(headNamed(read, read.slice(0, 7)), read);
    assert.strictEqual(headNamed(short, "732c48f"), short);
  });

  it("is refused longer than the read head, empty, or another", () => {
    assert.isNull(headNamed(read, `${read}00`));
    assert.isNull(headNamed(short, "732c48f0e4fa1b2c3d4e5f60718293a4b5c6d7e8"));
    assert.isNull(headNamed(read, ""));
    assert.isNull(headNamed(read, "0".repeat(40)));
  });
});
