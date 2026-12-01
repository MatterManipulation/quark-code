// A thread's acts on where it is: what is offered, and why one waits,
// whoever draws it.
import { describe, expect, test } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { hasPlace, isWorking, offersOf, offsOf, snoozeGroups } from "../../ui/acts/place.ts";

const at = (place: Thread["place"]) => ({ place });
const WHY = "Its agent is working: stop it first";

describe("A thread's acts on where it is", () => {
  test("each place offers its own", () => {
    expect(offersOf(at({ _tag: "active" }))).toEqual({
      pin: "pin",
      settle: "settle",
      snooze: "snooze",
    });
    expect(offersOf(at({ _tag: "pinned" })).pin).toBe("unpin");
    expect(offersOf(at({ _tag: "snoozed", until: 9, at: 1 }))).toEqual({
      pin: "pin",
      settle: "settle",
      snooze: "wake",
    });
    expect(offersOf(at({ _tag: "settled", at: 1, reason: "byHand" }))).toEqual({
      pin: null,
      settle: "unsettle",
      snooze: null,
    });
  });

  test("a working agent holds Settle and Delete, one waiting on the person Snooze alone", () => {
    expect(offsOf({ working: false, snoozable: true })).toEqual({});
    expect(offsOf({ working: true, snoozable: true })).toEqual({ settle: WHY, delete: WHY });
    expect(offsOf({ working: false, snoozable: false })).toEqual({
      snooze: "Its agent waits on you: answer it first",
    });
  });

  test("an agent works while its turn runs, not while it isn't open", () => {
    const agent = (running: boolean) => ({ _tag: "open", running }) as never;
    expect([isWorking(agent(true)), isWorking(agent(false)), isWorking(undefined)]).toEqual([
      true,
      false,
      false,
    ]);
  });

  test("a thread has a folder with no repository, or with one worktree there", () => {
    const of = (...worktrees: string[]) =>
      ({ repositories: worktrees.map((_tag) => ({ worktree: { _tag } })) }) as never;
    expect([hasPlace(of()), hasPlace(of("planned")), hasPlace(of("removed", "present"))]).toEqual([
      true,
      false,
      true,
    ]);
  });

  test("Snooze's choices snooze until their time, taken as chosen; Custom… asks for one", () => {
    const chosen: string[] = [];
    const entries = snoozeGroups(0, {
      snooze: (until) => void chosen.push(until > Date.now() ? "later" : "past"),
      snoozeCustom: () => void chosen.push("custom"),
    }).flat();
    for (const each of entries) if ("onSelect" in each) each.onSelect();
    expect(entries.at(-1)?.label).toBe("Custom…");
    expect(chosen).toEqual([...entries.slice(1).map(() => "later"), "custom"]);
  });
});
