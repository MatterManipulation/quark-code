// A failure Code kept is drawn with its next step, where it said one.
import { expect, test } from "vitest";
import { problemOf } from "../ui/failure.ts";

test("a kept failure is drawn as what happened, then what to do", () => {
  const failure = { code: "TEARDOWN_FAILED", reason: "It wasn't deleted.", at: 1 };
  expect(problemOf({ ...failure, guidance: "Fix what it says." })).toEqual({
    message: "It wasn't deleted.",
    guidance: "Fix what it says.",
  });
  expect(problemOf(failure)).toEqual({ message: "It wasn't deleted." });
  expect(problemOf(failure, (reason) => `Not sent: ${reason}`).message).toBe(
    "Not sent: It wasn't deleted.",
  );
});
