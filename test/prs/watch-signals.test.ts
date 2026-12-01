// What Watch PR reads from a thread's agent: a turn under way, and the
// person's own message, which starts its count of wakes again.
import { assert, describe, it } from "@effect/vitest";
import type { AgentEntry } from "@matter/sdk";
import { isBusy, personSpoke } from "../../src/prs/watch-signals.ts";

const message = (from: Extract<AgentEntry, { kind: "message" }>["from"]): AgentEntry =>
  ({
    kind: "message",
    id: "m",
    at: 0,
    from,
    text: "hi",
    delivery: { state: "accepted" },
  }) as AgentEntry;

describe("What Watch PR hears of an agent", () => {
  it("counts the person's message, and no one else's, as the person speaking", () => {
    assert.isTrue(personSpoke({ entries: [message({ kind: "person" })] }));
    assert.isFalse(personSpoke({ entries: [message({ kind: "quark" })] }));
    assert.isFalse(personSpoke({ entries: [message({ kind: "agent", name: "a" })] }));
    assert.isFalse(personSpoke({ reset: true }));
  });

  it("takes an open agent in a turn as busy, and any other as out of one", () => {
    const open = {
      _tag: "open",
      engine: "claude",
      standing: null,
      model: null,
      problem: null,
    } as const;
    assert.isTrue(isBusy({ ...open, running: true }));
    assert.isFalse(isBusy({ ...open, running: false }));
    assert.isFalse(isBusy(undefined));
  });
});
