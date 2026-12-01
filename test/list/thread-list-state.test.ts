// The thread list worked out without a window: its sections at a moment, each
// row's status, a turn as Matter's list changes, a working row's time, when
// the list must be drawn again, and the snooze choices.
import {
  type AgentStanding,
  type AgentState,
  type AgentStatus,
  agentStandingOf,
} from "@matter/sdk";
import { describe, expect, test } from "vitest";
import { SETTLE_UNDO_MS } from "../../src/list/service.ts";
import {
  asleep,
  NOTHING_HEARD,
  returnedBetween,
  runsOn,
  STATUS_WORDS,
  statusOf,
  turnsAfter,
} from "../../src/list/status.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { liveOf } from "../../src/threads/agents.ts";
import type { AgentLive } from "../../src/threads/service.ts";
import { wakeKey } from "../../ui/list/sidebar-logic.ts";
import {
  latestUndo,
  nextChange,
  sectionsOf,
  setFailure,
  shownOf,
  snoozeChoices,
  titlesWords,
  undoable,
  undoLines,
  wokeAt,
  wokeOf,
} from "../../ui/list/thread-list-state.ts";

const thread = (id: string, place: Thread["place"], setupFailed = false): Thread => ({
  id: `t${id.padEnd(11, "0")}` as Thread["id"],
  agentKey: id,
  title: id,
  place,
  order: 0,
  activeAt: 0,
  repositories: [
    {
      id: `m${id.padEnd(11, "0")}` as Thread["repositories"][number]["id"],
      repositoryId: "r00000000000",
      folder: "app",
      start: null,
      worktree: { _tag: "planned" },
      setup: setupFailed
        ? {
            _tag: "failed",
            step: "setup",
            failure: { code: "SETUP_FAILED", reason: "exit 1", at: 1 },
            notes: [],
            output: "",
          }
        : null,
    },
  ],
  held: null,
});

const open = (standing: AgentStanding | null, problem: string | null = null): AgentLive => ({
  _tag: "open",
  engine: "claude",
  running: standing === "working" || standing === "waiting",
  standing,
  model: null,
  problem,
});

/** An agent as Matter lists it, standing as given: at rest with none. */
const listed = (standing?: AgentStanding): AgentStatus => ({
  engine: "claude",
  connection: "ready",
  running: standing === "working" || standing === "waiting",
  settled: standing === undefined,
  waiting: 0,
  questions: 0,
  approvals: 0,
  ...(standing ? { standing } : {}),
});

describe("The thread list’s shelves", () => {
  test("keeps a never-settled thread at rest in the person's list", () => {
    const idle = thread("idle", { _tag: "active" });
    const done = thread("done", { _tag: "active" });
    const shelves = sectionsOf(
      [idle, done],
      (row) => (row === done ? { kind: "completed" } : null),
      100,
    );
    expect(shelves.active).toEqual([idle, done]);
    expect(shelves.settled).toEqual([]);
    expect(STATUS_WORDS.completed).toBe("Completed");
  });

  test("keeps pins first, work apart, snoozes soonest first and settlements newest first", () => {
    const pinned = thread("pinned", { _tag: "pinned" });
    const running = thread("running", { _tag: "active" });
    const sleeping = thread("sleeping", { _tag: "snoozed", until: 1000, at: 0 });
    const soon = thread("soon", { _tag: "snoozed", until: 500, at: 0 });
    const idle = thread("idle", { _tag: "active" });
    const byHand = thread("hand", { _tag: "settled", at: 1, reason: "byHand" });
    const merged = thread("merged", { _tag: "settled", at: 3, reason: "merged" });
    const quiet = thread("quiet", { _tag: "settled", at: 2, reason: "idle" });
    expect(
      sectionsOf(
        [running, pinned, sleeping, idle, byHand, merged, quiet, soon],
        (row) => (row === running || row === pinned ? { kind: "working", since: 10 } : null),
        100,
      ),
    ).toEqual({
      pinned: [pinned],
      active: [idle],
      working: [running],
      snoozed: [soon, sleeping],
      settled: [merged, quiet, byHand],
    });
    expect(
      sectionsOf([{ ...byHand, place: { _tag: "active" } }], () => null, 100).active,
    ).toHaveLength(1);
  });

  test("a request or failure leaves Working and wakes Snoozed into the person's list; waiting on its own work stays in Working", () => {
    const row = thread("one", { _tag: "active" });
    for (const kind of ["working", "connecting", "waiting"] as const)
      expect(sectionsOf([row], () => ({ kind, since: 10 }), 100).working).toEqual([row]);
    for (const status of [
      { kind: "approval", since: 10 },
      { kind: "input", since: 10 },
      { kind: "setup", since: null },
      { kind: "failed", why: "Sign in", since: 10 },
    ] as const) {
      expect(sectionsOf([row], () => status, 100).active).toEqual([row]);
      const sleeping = { ...row, place: { _tag: "snoozed", until: 1000, at: 5 } } as const;
      expect(sectionsOf([sleeping], () => status, 100).active).toEqual([sleeping]);
      expect(sectionsOf([sleeping], () => status, 100).snoozed).toEqual([]);
    }
    const sleeping = { ...row, place: { _tag: "snoozed", until: 1000, at: 5 } } as const;
    expect(sectionsOf([sleeping], () => ({ kind: "completed" }), 100).snoozed).toEqual([sleeping]);
    expect(sectionsOf([sleeping], () => ({ kind: "waiting", since: 10 }), 100).snoozed).toEqual([
      sleeping,
    ]);
    expect(sectionsOf([sleeping], () => null, 1000).active).toEqual([sleeping]);
  });
});

describe("A snoozed thread waking (T3's rule)", () => {
  const snoozed = (at = 100) => thread("snoozy", { _tag: "snoozed", until: 1_000, at });
  const now = 200;

  // Fails if a question already there when it was snoozed wakes it.
  test("a question asked before the snooze parks it; one asked after wakes it", () => {
    expect(asleep(snoozed(100), { kind: "input", since: 50 }, now)).toBe(true);
    expect(asleep(snoozed(100), { kind: "input", since: 150 }, now)).toBe(false);
    // Woke from when it asked, until the person looks.
    expect(wokeAt(snoozed(100), { kind: "input", since: 150 }, now)).toBe(150);
    expect(wokeOf(snoozed(100), { kind: "input", since: 150 }, now, new Set())).toBe(true);
    expect(
      wokeOf(
        snoozed(100),
        { kind: "input", since: 150 },
        now,
        new Set([wakeKey(snoozed().id, 150)]),
      ),
    ).toBe(false);
  });

  test("an approval or setup wakes it; a failure only when it came after the snooze", () => {
    expect(asleep(snoozed(100), { kind: "approval", since: 150 }, now)).toBe(false);
    expect(asleep(snoozed(100), { kind: "setup", since: 150 }, now)).toBe(false);
    expect(asleep(snoozed(100), { kind: "failed", why: "x", since: 50 }, now)).toBe(true);
    expect(asleep(snoozed(100), { kind: "failed", why: "x", since: 150 }, now)).toBe(false);
    expect(asleep(snoozed(100), { kind: "failed", why: "x" }, now)).toBe(true);
    // The later of a fresh failure and a fresh question it woke on, failing first.
    expect(wokeAt(snoozed(100), { kind: "failed", why: "x", since: 150 }, now)).toBe(150);
  });

  // Fails if a question Code first saw already waiting (as it starts) can't be snoozed to later.
  test("a question already waiting when Code started is weighed from when Code first saw it", () => {
    const first = turnsAfter(NOTHING_HEARD, new Map([["snoozy", listed("input")]]), 50);
    expect(first.turns.snoozy).toEqual({ _tag: "at", standing: "input", since: null, seen: 50 });
    const status = statusOf(snoozed(100), open("input"), first.turns.snoozy);
    expect(status).toEqual({ kind: "input", since: null, seen: 50 });
    // Snoozed after Code saw it: it stays parked.
    expect(asleep(snoozed(100), status, now)).toBe(true);
  });

  test("Woke lasts from a snooze's end until the person looks", () => {
    expect(wokeOf(snoozed(100), null, 999, new Set())).toBe(false);
    expect(wokeOf(snoozed(100), null, 1_000, new Set())).toBe(true);
    expect(wokeOf(snoozed(100), null, 2_000, new Set([wakeKey(snoozed().id, 1_000)]))).toBe(false);
  });
});

describe("A setup under way", () => {
  test("shows as Setting up in Working until its agent works, waits or fails", () => {
    expect(shownOf(null, true)).toEqual({ kind: "settingUp" });
    expect(shownOf({ kind: "completed" }, true)).toEqual({ kind: "settingUp" });
    expect(shownOf({ kind: "working", since: 5 }, true)).toEqual({ kind: "working", since: 5 });
    expect(shownOf({ kind: "approval", since: 5 }, true)).toEqual({ kind: "approval", since: 5 });
    expect(shownOf(null, false)).toBeNull();
    const row = thread("one", { _tag: "active" });
    expect(sectionsOf([row], () => ({ kind: "settingUp" }), 100).working).toEqual([row]);
  });
});

describe("A row's status", () => {
  const plain = thread("a", { _tag: "active" });
  const done = { _tag: "done", at: 5 } as const;

  test("Failed for each of its causes, then how Matter says it stands, then Completed, else nothing", () => {
    expect(statusOf(plain, undefined, undefined)).toBeNull();
    expect(statusOf(plain, open(null), undefined)).toBeNull();
    expect(statusOf(plain, open(null), done)).toEqual({ kind: "completed" });
    expect(statusOf(plain, open("working"), { _tag: "at", standing: "working", since: 3 })).toEqual(
      { kind: "working", since: 3 },
    );
    // Its time is the time it has stood so: one it stood otherwise isn't.
    expect(statusOf(plain, open("waiting"), { _tag: "at", standing: "working", since: 3 })).toEqual(
      { kind: "waiting", since: null },
    );
    expect(statusOf(plain, open("working"), undefined)).toEqual({ kind: "working", since: null });
    for (const standing of ["approval", "input", "setup", "connecting", "plan"] as const)
      expect(statusOf(plain, open(standing), done)).toEqual({ kind: standing, since: null });
    expect(
      statusOf(
        plain,
        { _tag: "failed", failure: { code: "AGENT_ENGINE_DOWN", reason: "down", at: 1 } },
        done,
      ),
    ).toEqual({ kind: "failed", why: "down" });
    // Matter's word on why it can't go on comes before how it stood.
    expect(statusOf(plain, open("approval", "Claude stopped answering"), undefined)).toEqual({
      kind: "failed",
      why: "Claude stopped answering",
    });
    expect(statusOf(thread("b", { _tag: "active" }, true), open("working"), undefined)).toEqual({
      kind: "failed",
      why: "exit 1",
    });
  });

  test("says what a thread runs on once its agent is open", () => {
    expect(runsOn(undefined)).toBe("");
    expect(runsOn(open(null))).toBe("Claude");
  });
});

describe("A turn as Matter's list changes", () => {
  test("starts when an agent listed at rest stands otherwise, and ends unseen when it rests again", () => {
    const first = turnsAfter(NOTHING_HEARD, new Map([["a", listed()]]), 10);
    expect(first.turns).toEqual({});
    const working = turnsAfter(first, new Map([["a", listed("working")]]), 20);
    expect(working.turns).toEqual({ a: { _tag: "at", standing: "working", since: 20 } });
    // Still the same while it stands so.
    expect(turnsAfter(working, new Map([["a", listed("working")]]), 30).turns).toEqual(
      working.turns,
    );
    const ended = turnsAfter(working, new Map([["a", listed()]]), 40);
    expect(ended.turns).toEqual({ a: { _tag: "done", at: 40 } });
    expect(turnsAfter(ended, new Map([["a", listed()]]), 50).turns).toEqual(ended.turns);
    // An end not looked at stays unread while its agent isn't listed, as a
    // thread marked unread whose agent this run never opened does; a turn
    // under way of an agent no longer listed is gone.
    expect(turnsAfter(ended, new Map(), 60).turns).toEqual(ended.turns);
    expect(turnsAfter(working, new Map(), 60).turns).toEqual({});
  });

  test("one first listed standing so stood before Code could see when", () => {
    expect(turnsAfter(NOTHING_HEARD, new Map([["a", listed("working")]]), 10).turns).toEqual({
      a: { _tag: "at", standing: "working", since: null, seen: 10 },
    });
  });
});

test("each standing has its own clock: waiting on its subagents from when it began to", () => {
  const resting = turnsAfter(NOTHING_HEARD, new Map([["a", listed()]]), 10);
  const working = turnsAfter(resting, new Map([["a", listed("working")]]), 20);
  const waiting = turnsAfter(working, new Map([["a", listed("waiting")]]), 30);
  expect(waiting.turns.a).toEqual({ _tag: "at", standing: "waiting", since: 30 });
  expect(turnsAfter(waiting, new Map([["a", listed("waiting")]]), 40).turns.a).toEqual(
    waiting.turns.a,
  );
  const asking = turnsAfter(waiting, new Map([["a", listed("approval")]]), 50);
  expect(asking.turns.a).toEqual({ _tag: "at", standing: "approval", since: 50 });
  expect(turnsAfter(asking, new Map([["a", listed("working")]]), 60).turns.a).toEqual({
    _tag: "at",
    standing: "working",
    since: 60,
  });
});

test("a thread comes back to the person as its turn ends or it stands on them, as Code saw it, never as it waits on its own work", () => {
  const resting = turnsAfter(
    NOTHING_HEARD,
    new Map([
      ["a", listed()],
      ["b", listed()],
    ]),
    10,
  );
  const working = turnsAfter(
    resting,
    new Map([
      ["a", listed("working")],
      ["b", listed()],
    ]),
    20,
  );
  expect(returnedBetween(resting, working)).toEqual([]);
  // Waiting on its subagents is still its own work.
  const waiting = turnsAfter(
    working,
    new Map([
      ["a", listed("waiting")],
      ["b", listed()],
    ]),
    25,
  );
  expect(returnedBetween(working, waiting)).toEqual([]);
  // A turn that waits on the person, and one asking at rest (a sign-in).
  const asking = turnsAfter(
    waiting,
    new Map([
      ["a", listed("input")],
      ["b", listed("setup")],
    ]),
    30,
  );
  expect(returnedBetween(waiting, asking)).toEqual(["a", "b"]);
  // Still asking is no new return; answered and back at work, nor is that.
  expect(returnedBetween(asking, asking)).toEqual([]);
  const back = turnsAfter(
    asking,
    new Map([
      ["a", listed("working")],
      ["b", listed()],
    ]),
    40,
  );
  const ended = turnsAfter(
    back,
    new Map([
      ["a", listed()],
      ["b", listed()],
    ]),
    50,
  );
  expect(returnedBetween(back, ended)).toEqual(["a"]);
  // An agent first heard of already asking came back before Code could see when.
  expect(
    returnedBetween(
      NOTHING_HEARD,
      turnsAfter(NOTHING_HEARD, new Map([["a", listed("approval")]]), 60),
    ),
  ).toEqual([]);
});

describe("The list's clock", () => {
  test("wakes at the soonest change: a resting row's minute, a snooze's end, an Undo's end", () => {
    // Made at 0, so its time reads "now", then "1m" at a minute.
    const resting = thread("r", { _tag: "active" });
    expect(nextChange([resting], 1_500)).toBe(60_000);
    expect(nextChange([resting], 90 * 60_000)).toBe(2 * 3_600_000);
    expect(nextChange([thread("s", { _tag: "snoozed", until: 7_000, at: 0 })], 5_000)).toBe(7_000);
    const settled = thread("x", { _tag: "settled", at: 100, reason: "byHand" });
    expect(nextChange([settled], 200)).toBe(100 + SETTLE_UNDO_MS);
    // Past its Undo, a settled row's time moves on from its settle.
    expect(nextChange([settled], 100 + SETTLE_UNDO_MS)).toBe(100 + 60_000);
  });

  test("offers Undo for a thread settled by hand until its undo time has passed", () => {
    const byHand = thread("hand", { _tag: "settled", at: 1_000, reason: "byHand" });
    const merged = thread("merged", { _tag: "settled", at: 1_000, reason: "merged" });
    expect(undoable([byHand, merged], 1_000)).toEqual([byHand]);
    expect(undoable([byHand], 1_000 + SETTLE_UNDO_MS)).toEqual([]);
  });
});

describe("Undo with the keyboard", () => {
  test("takes back the latest of the last move and the settles still offered", () => {
    const settledAt = (id: string, at: number) =>
      thread(id, { _tag: "settled", at, reason: "byHand" });
    expect(latestUndo(null, [], 500)).toBeNull();
    expect(latestUndo({ at: 300, until: 900 }, [settledAt("a", 200)], 500)).toEqual({
      kind: "move",
    });
    const later = settledAt("b", 400);
    expect(latestUndo({ at: 100, until: 900 }, [settledAt("a", 200), later], 500)).toEqual({
      kind: "settle",
      threadId: later.id,
    });
    // A settle whose Undo has passed isn't offered.
    expect(latestUndo(null, [settledAt("a", 200)], 200 + SETTLE_UNDO_MS)).toBeNull();
    // Nor a move whose ten seconds have passed: the settle before it is the latest offered.
    expect(latestUndo({ at: 300, until: 400 }, [], 400)).toBeNull();
    expect(latestUndo({ at: 300, until: 400 }, [settledAt("a", 200)], 500)).toEqual({
      kind: "settle",
      threadId: settledAt("a", 200).id,
    });
  });
});

describe("The snooze choices", () => {
  test("an hour, three, tomorrow at nine, next Monday at nine, in the person's own day", () => {
    // A Wednesday afternoon, local time.
    const wednesday = new Date(2026, 10, 11, 15, 30).getTime();
    expect(snoozeChoices(wednesday).map(({ until }) => new Date(until))).toEqual([
      new Date(2026, 10, 11, 16, 30),
      new Date(2026, 10, 11, 18, 30),
      new Date(2026, 10, 12, 9),
      new Date(2026, 10, 16, 9),
    ]);
    // On a Monday, next week is the Monday after.
    const monday = new Date(2026, 10, 16, 8).getTime();
    expect(new Date(snoozeChoices(monday)[3]?.until ?? 0)).toEqual(new Date(2026, 10, 23, 9));
    // On a Sunday, it is the next day.
    const sunday = new Date(2026, 10, 15, 20).getTime();
    expect(new Date(snoozeChoices(sunday)[3]?.until ?? 0)).toEqual(new Date(2026, 10, 16, 9));
  });
});

describe("A thread's agent as Matter lists it", () => {
  test("stands as Matter says it, none at rest", () => {
    const live = liveOf(
      new Map([
        ["waiting", listed("waiting")],
        ["rest", listed()],
      ]),
      new Map(),
    );
    expect(live.waiting).toMatchObject({ standing: "waiting", running: true });
    expect(live.rest).toMatchObject({ standing: null, running: false });
  });

  test("an agent whose turn ended with background work still running stays in Working reading Waiting, not Completed", () => {
    const row = thread("a", { _tag: "active" });
    const base: AgentState = {
      engine: "claude",
      connection: "ready",
      running: false,
      settled: true,
      options: [],
      waiting: [],
    };
    const asStatus = (state: AgentState): AgentStatus => {
      const standing = agentStandingOf(state);
      return {
        engine: state.engine,
        connection: state.connection,
        running: state.running || state.helpersWorking === true,
        settled: state.settled,
        waiting: state.waiting.length,
        questions: 0,
        approvals: 0,
        ...(standing === undefined ? {} : { standing }),
      };
    };
    const atRest = asStatus(base);
    const working = asStatus({ ...base, running: true, settled: false });
    const taskWaiting = asStatus({ ...base, running: false, settled: false, background: true });
    expect(taskWaiting).toMatchObject({ running: false, settled: false, standing: "waiting" });

    const h0 = turnsAfter(NOTHING_HEARD, new Map([["a", atRest]]), 10);
    const h1 = turnsAfter(h0, new Map([["a", working]]), 20);
    const h2 = turnsAfter(h1, new Map([["a", taskWaiting]]), 30);
    expect(h2.turns.a).toEqual({ _tag: "at", standing: "waiting", since: 30 });
    expect(returnedBetween(h1, h2)).toEqual([]);

    const live = liveOf(new Map([["a", taskWaiting]]), new Map());
    const status = statusOf(row, live.a, h2.turns.a);
    expect(status).toEqual({ kind: "waiting", since: 30 });
    expect(STATUS_WORDS.waiting).toBe("Waiting");
    const shelves = sectionsOf([row], () => status, 40);
    expect(shelves.working).toEqual([row]);
    expect(shelves.active).toEqual([]);

    const h3 = turnsAfter(h2, new Map([["a", atRest]]), 50);
    expect(h3.turns.a).toEqual({ _tag: "done", at: 50 });
    expect(returnedBetween(h2, h3)).toEqual(["a"]);
    const doneLive = liveOf(new Map([["a", atRest]]), new Map());
    expect(statusOf(row, doneLive.a, h3.turns.a)).toEqual({ kind: "completed" });
  });

  test("names the model Matter says it is on, and none where Matter says none", () => {
    const live = liveOf(
      new Map<string, AgentStatus>([
        [
          "haiku",
          {
            engine: "claude",
            connection: "ready",
            running: false,
            settled: true,
            waiting: 0,
            questions: 0,
            approvals: 0,
            model: { value: "haiku", name: "Haiku 5.5" },
          },
        ],
        [
          "none",
          {
            engine: "claude",
            connection: "ready",
            running: false,
            settled: true,
            waiting: 0,
            questions: 0,
            approvals: 0,
          },
        ],
      ]),
      new Map(),
    );
    const models = Object.fromEntries(
      Object.entries(live).map(([key, agent]) => [key, agent._tag === "open" && agent.model]),
    );
    expect(models).toEqual({ haiku: "Haiku 5.5", none: null });
  });
});

describe("Acting on several threads", () => {
  test("those settled together take one Undo, in the order they were listed", () => {
    const settled = (id: string, at: number, reason: "byHand" | "idle" = "byHand") =>
      thread(id, { _tag: "settled", at, reason });
    const [x, y, z, w] = [
      settled("x", 1_000),
      settled("y", 1_200),
      settled("z", 1_100),
      settled("w", 1_150, "idle"),
    ];
    // Listed last settled first, as the Settled shelf draws them.
    const listed = [y, w, z, x];
    expect(undoLines(listed, [x.id, y.id, z.id], 2_000)).toEqual([[x, z, y], [w]]);
    // Once only one of them can still be taken back, it is a line of its own.
    expect(undoLines(listed, [x.id, y.id, z.id], 1_000 + SETTLE_UNDO_MS + 100)).toEqual([[y], [w]]);
    expect(undoLines(listed, [], 2_000)).toEqual([[y], [w], [z], [x]]);
  });

  test("a failure for some names them, with the first one's reason", () => {
    expect(setFailure("settle", [])).toBeUndefined();
    expect(setFailure("pin", [{ title: "Fix login", reason: undefined }])).toEqual({
      message: "Couldn't pin Fix login.",
    });
    expect(
      setFailure("settle", [
        { title: "A", reason: "That thread isn't in Code any more." },
        { title: "B", reason: "The agent is working in this thread." },
      ]),
    ).toEqual({
      message: "Couldn't settle A and B",
      guidance: "That thread isn't in Code any more.",
    });
    expect(titlesWords(["A", "B", "C"])).toBe("A, B and C");
    expect(titlesWords(["A", "B", "C", "D"])).toBe("A, B, C and D");
    expect(titlesWords(["A", "B", "C", "D", "E"])).toBe("A, B, C and 2 more");
  });
});
