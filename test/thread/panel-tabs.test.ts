// The panel's tabs as logic: a held item's tab by its key, the tab before
// one let go, and what the person changed in Matter's Gluons list, a video
// keeping its place.
import { gluonKey } from "@matter/sdk";
import { expect, test } from "vitest";
import { type Held, heldKey } from "../../src/stored/holds.ts";
import type { Thread } from "../../src/stored/threads.ts";
import {
  afterLettingGo,
  heldChange,
  heldTab,
  panelLabel,
  tabShown,
  tabsOf,
  withVideosInPlace,
} from "../../ui/thread/panel-tabs.ts";

const gluon = (id: string, title = id) => ({
  quark: { id: "browser", installation: "i1", title: "Browser" },
  kind: "tab",
  id,
  title,
});
const a = gluon("a", "Docs");
const b = gluon("b");
const c = gluon("c");
const scratch = { repositories: [] } as unknown as Thread;
const inRepository = { repositories: [{}] } as unknown as Thread;
const held: Held = { items: [a, b], shown: null };

test("a thread's tabs: Changes with a repository, Files, each held item, then +", () => {
  expect(tabsOf(scratch, held)).toEqual(["files", heldTab(a), heldTab(b), "add"]);
  expect(tabsOf(inRepository, held)[0]).toBe("changes");
});

test("a held item no longer there shows none, said so; the panel is named by the tab shown", () => {
  expect(tabShown(scratch, held, heldTab(c))).toBeNull();
  expect(panelLabel(scratch, held, heldTab(c))).toBe("Gone from beside the thread");
  // A fixed tab the thread lacks (Changes, with no repository) is its first.
  expect(tabShown(scratch, held, "changes")).toBe("files");
  expect(tabShown(scratch, held, heldTab(b))).toBe(heldTab(b));
  expect(panelLabel(scratch, held, heldTab(a))).toBe("Docs");
  expect(panelLabel(inRepository, held, null)).toBe("Changes");
});

test("letting an item go shows the tab before it", () => {
  expect(afterLettingGo(scratch, held, heldTab(b))).toBe(heldTab(a));
  expect(afterLettingGo(scratch, held, heldTab(a))).toBe("files");
});

test("Matter's list answers the whole list: each added, each removed, and the order", () => {
  expect(heldChange([a, b], [b, c, a])).toEqual({
    added: [c],
    removed: [],
    order: [gluonKey(b), gluonKey(c), gluonKey(a)],
  });
  expect(heldChange([a, b], [b]).removed).toEqual([gluonKey(a)]);
});

test("a video held keeps its place when the person orders or lets go of the gluons around it", () => {
  const video = { video: "/home/a/Sign in.webm" };
  const items = [a, video, b];
  // The person swaps a and b: the video stays second.
  expect(withVideosInPlace(items, [gluonKey(b), gluonKey(a)])).toEqual([
    gluonKey(b),
    heldKey(video),
    gluonKey(a),
  ]);
  // The person lets a go: b comes up, the video stays.
  expect(withVideosInPlace(items, [gluonKey(b)])).toEqual([gluonKey(b), heldKey(video)]);
  expect(panelLabel(scratch, { items, shown: null }, heldTab(video))).toBe("Sign in.webm");
});
