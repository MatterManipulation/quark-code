// The thread list's T3 rules without a window: a row's status slot, which
// rows recede, its times and lines, what a drop says it does, which rows a
// sweep reaches, and where a drag puts a thread as the rows make room.
import { describe, expect, test } from "vitest";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";
import {
  type Box,
  branchesOf,
  dropVerbOf,
  durationLabel,
  forwardFrom,
  itemKey,
  type ListItem,
  layoutOf,
  type Marker,
  ownTarget,
  type PrItem,
  prBadgeOf,
  prItemsOf,
  recedes,
  relativeLabel,
  type Section,
  sweepKeys,
  targetAt,
  topStatusOf,
} from "../../ui/list/sidebar-logic.ts";
import { middleCut, middleParts } from "../../ui/middle.tsx";

const id = (name: string) => `t${name.padEnd(11, "0")}` as ThreadId;

describe("A row's status slot", () => {
  test("says how its agent stands in T3's words, with Working's and Waiting's start", () => {
    expect(topStatusOf({ kind: "working", since: 5 }, undefined, false)).toEqual({
      kind: "working",
      since: 5,
    });
    // Already at work when Code started: its timer counts from when Code saw it.
    expect(
      topStatusOf(
        { kind: "working", since: null },
        { _tag: "at", standing: "working", since: null, seen: 7 },
        false,
      ),
    ).toEqual({ kind: "working", since: 7 });
    // Matter's connecting is T3's starting, which T3 calls Working.
    expect(topStatusOf({ kind: "connecting", since: null }, undefined, false)?.kind).toBe(
      "working",
    );
    // A start Code saw only in the turn still times the row.
    expect(
      topStatusOf(
        { kind: "waiting", since: null },
        { _tag: "at", standing: "waiting", since: 9 },
        false,
      ),
    ).toEqual({ kind: "waiting", since: 9 });
    expect(topStatusOf({ kind: "settingUp" }, undefined, false)?.kind).toBe("settingUp");
    expect(topStatusOf({ kind: "approval", since: 1 }, undefined, false)).toEqual({
      kind: "approval",
      since: null,
    });
    expect(topStatusOf({ kind: "failed", why: "Signed out" }, undefined, false)).toEqual({
      kind: "failed",
      since: null,
      why: "Signed out",
    });
  });

  test("puts Woke after what the agent says and before Done; at rest it is the time", () => {
    expect(topStatusOf({ kind: "completed" }, undefined, false)?.kind).toBe("done");
    expect(topStatusOf({ kind: "completed" }, undefined, true)?.kind).toBe("woke");
    expect(topStatusOf({ kind: "input", since: null }, undefined, true)?.kind).toBe("input");
    expect(topStatusOf(null, undefined, true)?.kind).toBe("woke");
    expect(topStatusOf(null, undefined, false)).toBeNull();
  });

  test("a row recedes at work or at rest with nothing new, never when it waits on the person", () => {
    const at = (kind: Parameters<typeof recedes>[0]) => recedes(kind, false, false);
    expect(at(null)).toBe(true);
    expect(at({ kind: "working", since: null })).toBe(true);
    expect(at({ kind: "waiting", since: null })).toBe(true);
    expect(at({ kind: "settingUp", since: null })).toBe(true);
    for (const kind of ["approval", "input", "setup", "plan", "failed", "woke", "done"] as const)
      expect(at({ kind, since: null }), kind).toBe(false);
    expect(recedes(null, true, false)).toBe(false);
    expect(recedes(null, false, true)).toBe(false);
  });
});

describe("A row's times and lines", () => {
  test("its time at rest is compacted as T3's: now, minutes, hours, days, weeks", () => {
    const minute = 60_000;
    expect(relativeLabel(0, 30_000)).toBe("now");
    expect(relativeLabel(0, 3 * minute)).toBe("3m");
    expect(relativeLabel(0, 2 * 60 * minute)).toBe("2h");
    expect(relativeLabel(0, 26 * 60 * minute)).toBe("1d");
    expect(relativeLabel(0, 15 * 24 * 60 * minute)).toBe("2w");
  });

  test("a timer reads seconds, then minutes and seconds, then hours and minutes", () => {
    expect(durationLabel(51_900)).toBe("51s");
    expect(durationLabel(4 * 60_000 + 12_000)).toBe("4m 12s");
    expect(durationLabel(64 * 60_000)).toBe("1h 4m");
    expect(durationLabel(-5)).toBe("0s");
  });

  test("a name or branch keeps its end from a separator and gives way at its middle", () => {
    expect(middleParts("feature/PROJ-1234_dark_palette")).toEqual([
      "feature/PROJ-1234_",
      "dark_palette",
    ]);
    expect(middleParts("acmecloud.service.pay.api")).toEqual(["acmecloud.service.", "pay.api"]);
    expect(middleParts("acmecloud.service.pay.order-history")).toEqual([
      "acmecloud.service.pay.",
      "order-history",
    ]);
    expect(middleParts("main")).toEqual(["ma", "in"]);
  });

  test("a cut fits its room with the ellipsis against both parts", () => {
    // Each character 1 wide.
    const measure = (text: string) => text.length;
    expect(middleCut("acmecloud.service.pay.api", 30, measure)).toBe("acmecloud.service.pay.api");
    expect(middleCut("acmecloud.service.pay.api", 16, measure)).toBe("acmeclou…pay.api");
    // A dot against the ellipsis would read as four: the head lets it go.
    expect(middleCut("acmecloud.service.pay.api", 18, measure)).toBe("acmecloud…pay.api");
    // Down to a letter of the head, then the head goes and the end's start gives way.
    expect(middleCut("acmecloud.service.pay.api", 9, measure)).toBe("a…pay.api");
    expect(middleCut("acmecloud.service.pay.api", 8, measure)).toBe("…pay.api");
    expect(middleCut("acmecloud.service.pay.api", 6, measure)).toBe("…y.api");
    expect(middleCut("acmecloud.service.pay.api", 0, measure)).toBe("…");
    // Where nothing can measure it, it stays whole for the line to clip.
    expect(middleCut("acmecloud.service.pay.api", 5, () => null)).toBe("acmecloud.service.pay.api");
  });

  test("the branch shows once when every repository is on it, else how many, as the header says it", () => {
    const member = (branch: string | null) => ({
      worktree: branch === null ? { _tag: "planned" } : { _tag: "present", branch },
    });
    const thread = (branches: (string | null)[]) =>
      ({ repositories: branches.map(member) }) as unknown as Thread;
    expect(branchesOf(thread(["a", "a", null]))).toEqual({ label: "a", all: ["a"] });
    expect(branchesOf(thread(["a", "b", "a"]))).toEqual({ label: "2 branches", all: ["a", "b"] });
    expect(branchesOf(thread([null]))).toBeNull();
  });

  test("a thread's pull requests are the ones kept for the branch each worktree is on now", () => {
    const ref = (number: number) => ({
      repo: { host: "github.com" as const, owner: "o", name: "n" },
      number,
    });
    const thread = {
      repositories: [
        { id: "mone00000001", worktree: { _tag: "present", branch: "code/a" } },
        { id: "mtwo00000001", worktree: { _tag: "present", branch: "code/other" } },
      ],
    } as unknown as Thread;
    const kept = {
      mone00000001: { ref: ref(1), branch: "code/a", mergedAt: null },
      // Kept for a branch its worktree has left: the switcher shows none.
      mtwo00000001: { ref: ref(2), branch: "code/b", mergedAt: null },
    };
    const live = {
      "github.com/o/n#1": { status: { state: "open", title: "One" }, readAt: 1, failure: null },
    } as never;
    expect(prItemsOf(thread, kept, live)).toEqual([
      { key: "github.com/o/n#1", number: 1, title: "One", tone: "open" },
    ]);
  });

  test("the pull request badge is one's number, or merged out of all for several", () => {
    const pr = (number: number, tone: PrItem["tone"]): PrItem => ({
      key: String(number),
      number,
      title: `PR ${number}`,
      tone,
    });
    expect(prBadgeOf([])).toBeNull();
    expect(prBadgeOf([pr(7, "draft")])).toEqual({
      text: "7",
      tone: "draft",
      label: "PR #7 - Draft: PR 7",
    });
    expect(prBadgeOf([pr(7, "pending")])?.label).toBe("PR #7, status pending");
    expect(prBadgeOf([pr(1, "merged"), pr(2, "open"), pr(3, "closed")])).toEqual({
      text: "1/3",
      tone: "open",
      label: "1 of 3 pull requests merged; overall open",
    });
    expect(prBadgeOf([pr(1, "merged"), pr(2, "merged")])).toMatchObject({
      text: "2/2",
      tone: "merged",
    });
  });
});

describe("Parking the open thread", () => {
  test("goes on to the next row the act leaves, wrapping from the top; none when none is left", () => {
    const order = ["a", "b", "c", "d"];
    expect(forwardFrom(order, "b", new Set(["b"]))).toBe("c");
    expect(forwardFrom(order, "d", new Set(["d"]))).toBe("a");
    expect(forwardFrom(order, "b", new Set(["b", "c"]))).toBe("d");
    expect(forwardFrom(["a"], "a", new Set(["a"]))).toBeNull();
    expect(forwardFrom(order, "z", new Set(["z"]))).toBeNull();
  });
});

describe("What a drop does, and a sweep", () => {
  test("a drop's verb is T3's: Pin, Unpin, Settle, Un-settle, Wake; none within a section", () => {
    expect(dropVerbOf("active", "pinned")).toBe("pin");
    expect(dropVerbOf("pinned", "active")).toBe("unpin");
    expect(dropVerbOf("active", "settled")).toBe("settle");
    expect(dropVerbOf("settled", "active")).toBe("unsettle");
    expect(dropVerbOf("snoozed", "active")).toBe("wake");
    expect(dropVerbOf("active", "active")).toBeNull();
    expect(dropVerbOf("active", "working")).toBeNull();
    expect(dropVerbOf("active", "snoozed")).toBeNull();
    expect(dropVerbOf("active", null)).toBeNull();
  });

  test("a sweep reaches every row between where it began and where it is, that may take it", () => {
    const order = ["a", "b", "c", "d", "e"];
    expect(sweepKeys(order, "b", "d", () => true)).toEqual(["b", "c", "d"]);
    expect(sweepKeys(order, "d", "b", (key) => key !== "c")).toEqual(["b", "d"]);
    expect(sweepKeys(order, "b", "z", () => true)).toEqual([]);
  });
});

describe("A drag", () => {
  /** A list laid out as drawn: markers zero high, cards 82, slim rows 36,
   * a shelf heading 32, 1 px between, the shelves at the bottom of 900. */
  const lay = (
    rows: readonly (readonly [string, Section])[],
    shelves: readonly ("working" | "snoozed" | "settled")[],
  ) => {
    const items: ListItem[] = [];
    const boxes = new Map<string, Box>();
    let top = 0;
    const put = (item: ListItem, height: number) => {
      items.push(item);
      boxes.set(itemKey(item), { top, height });
      top += height + (height > 0 ? 1 : 0);
    };
    const marker = (marker: Marker) => put({ kind: "marker", marker }, 0);
    const thread = ([name, section]: readonly [string, Section]) =>
      put({ kind: "thread", id: id(name), section }, section === "settled" ? 36 : 82);
    marker("pinned-header");
    for (const row of rows.filter(([, section]) => section === "pinned")) thread(row);
    marker("pinned-divider");
    marker("active-placeholder");
    for (const row of rows.filter(([, section]) => section === "active")) thread(row);
    top = 700;
    for (const shelf of shelves) {
      put({ kind: "marker", marker: `${shelf}-header` }, 32);
      for (const row of rows.filter(([, section]) => section === shelf)) thread(row);
    }
    if (!shelves.includes("settled")) put({ kind: "marker", marker: "settled-header" }, 32);
    marker("settled-placeholder");
    return { items, boxes };
  };
  const rows = [
    ["p", "pinned"],
    ["a", "active"],
    ["b", "active"],
    ["c", "active"],
  ] as const;

  const aim = (dragged: string, y: number, settledOpen = false) => {
    const { items, boxes } = lay(rows, ["settled"]);
    const own = ownTarget(items, id(dragged));
    if (own === null) throw new Error("not drawn");
    const base = layoutOf({ items, boxes, dragged: id(dragged), target: own, settledOpen });
    return { target: targetAt({ items, base, dragged: id(dragged), y }), base, items, boxes };
  };

  test("opens Pinned's and Active's labels, so the rows below them move down", () => {
    const { base } = aim("c", 0);
    // The Pinned label above the pin, the Active label above the active rows.
    expect(base.tops.get(itemKey({ kind: "thread", id: id("p"), section: "pinned" }))).toBe(25);
    expect(base.tops.get(itemKey({ kind: "thread", id: id("a"), section: "active" }))).toBe(133);
    // The shelves stay at the bottom: Settled's heading rises by its empty
    // shelf's drop box, which opens under it.
    expect(base.tops.get("marker:settled-header")).toBe(700 - 36);
    expect(base.tops.get("marker:settled-placeholder")).toBe(700 - 36 + 33);
  });

  test("goes before a row whose middle is below it, else after it, in that row's section", () => {
    // Over A's upper half: before A.
    expect(aim("c", 140).target).toEqual({ section: "active", index: 0 });
    // Over B's lower half: after B, among the rows without C.
    expect(aim("c", 270).target).toEqual({ section: "active", index: 2 });
    // Over the pin's upper half: first in Pinned.
    expect(aim("c", 30).target).toEqual({ section: "pinned", index: 0 });
  });

  test("the Active label's line parts the end of Pinned from the top of Active", () => {
    expect(aim("a", 118).target).toEqual({ section: "pinned", index: 1 });
    expect(aim("a", 124).target).toEqual({ section: "active", index: 0 });
  });

  test("near the shelves it lands on Settled; the rows make room where it goes", () => {
    const { target, items, boxes } = aim("a", 690);
    expect(target).toEqual({ section: "settled", index: 0 });
    const layout = layoutOf({
      items,
      boxes,
      dragged: id("a"),
      target: { section: "pinned", index: 0 },
      settledOpen: false,
    });
    // Dragged to the top of Pinned: it takes a card's room there and the pin
    // moves down under it.
    expect(layout.tops.get(id("a"))).toBe(25);
    expect(layout.tops.get(id("p"))).toBe(108);
    // Active empty of nothing: B and C close up where A was.
    expect(layout.tops.get(id("b"))).toBe(216);
  });

  test("Snoozed and Working take no drop: their rows aren't aimed at", () => {
    const working = [...rows, ["w", "working"], ["s", "snoozed"]] as const;
    const { items, boxes } = lay(working, ["working", "snoozed", "settled"]);
    const own = ownTarget(items, id("a"));
    if (own === null) throw new Error("not drawn");
    const base = layoutOf({ items, boxes, dragged: id("a"), target: own, settledOpen: false });
    const target = targetAt({ items, base, dragged: id("a"), y: 720 });
    expect(target?.section).not.toBe("snoozed");
    expect(target?.section).not.toBe("working");
  });
});
