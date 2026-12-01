import { describe, expect, test } from "vitest";
import { lastOutcome, type Outcome } from "../ui/repositories/last-outcome.ts";

type Problem = { readonly code: string };

/** An action whose answer the test gives when it chooses. */
const action = () => {
  let answer: (ran: Outcome<Problem>) => void = () => undefined;
  const run = new Promise<Outcome<Problem>>((resolve) => {
    answer = resolve;
  });
  return { run, answer };
};
const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("A row's last outcome", () => {
  test("a later action's failure replaces an earlier one's, and its success clears it", async () => {
    const shown: (string | undefined)[] = [];
    const act = lastOutcome<Problem>((problem) => shown.push(problem?.code));
    const remove = action();
    act(remove.run);
    remove.answer({ ok: false, problem: { code: "remove failed" } });
    await settled();
    const again = action();
    act(again.run);
    again.answer({ ok: false, problem: { code: "clone again failed" } });
    await settled();
    const retry = action();
    act(retry.run);
    retry.answer({ ok: true });
    await settled();
    // Each start clears what showed; each end shows its own.
    expect(shown).toEqual([
      undefined,
      "remove failed",
      undefined,
      "clone again failed",
      undefined,
      undefined,
    ]);
  });

  test("an earlier action that answers late never replaces the later one's outcome", async () => {
    const shown: (string | undefined)[] = [];
    const act = lastOutcome<Problem>((problem) => shown.push(problem?.code));
    const slow = action();
    const quick = action();
    act(slow.run);
    act(quick.run);
    quick.answer({ ok: false, problem: { code: "the later one failed" } });
    await settled();
    slow.answer({ ok: false, problem: { code: "the earlier one failed" } });
    await settled();
    expect(shown.at(-1)).toBe("the later one failed");
    expect(shown).not.toContain("the earlier one failed");
  });
});

test("declining a confirmation leaves no row failure", async () => {
  const shown: ({ readonly code: string } | undefined)[] = [];
  const act = lastOutcome<{ readonly code: string }>((problem) => shown.push(problem));
  act(Promise.resolve({ ok: false, problem: { code: "DECLINED" } }));
  await settled();
  expect(shown.at(-1)).toBeUndefined();
});
