// @vitest-environment jsdom
// A conversation on lines as the review panel draws it: its messages as
// plain text, Resolve and Open again, the reply box, and where each is put.
import { testWindowPort } from "@matter/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import type { DiffFile, Hunk } from "../../src/domain/diffs/shapes.ts";
import { type LineThreadShown, reviewService } from "../../src/review/service.ts";
import type { LineThreadId, RepositoryId, ThreadId } from "../../src/stored/ids.ts";
import { CommentBox } from "../../ui/review/CommentBox.tsx";
import { LineThreadView } from "../../ui/review/LineThreads.tsx";
import { endOf, fileThreads, threadPlaces } from "../../ui/review/line-places.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const threadId = "tthread00001" as ThreadId;

const conversation = (fields: Partial<LineThreadShown> = {}): LineThreadShown => ({
  id: "lfirst000001" as LineThreadId,
  repositoryId: "rrepo0000001" as RepositoryId,
  path: "src/a.ts",
  pair: "a:1>b:2",
  side: "new",
  from: 2,
  to: 3,
  quoted: "TWO\nthree",
  resolved: false,
  outdated: false,
  messages: [
    { author: "person", text: "Why upper case?", at: 1 },
    { author: "agent", text: '<img src="x" onerror="alert(1)"> It **names** a constant.', at: 2 },
  ],
  ...fields,
});

/** The calls the window made, by method, as their inputs went; each
 * answered once `held` (when a test sets it) resolves. */
let calls: [string, unknown][] = [];
let held: Promise<void> | undefined;
const run = testWindowPort();
run.on(reviewService.resolveLine, async (input) => {
  calls.push(["resolveLine", input]);
  await held;
});
run.on(reviewService.replyLine, async (input) => {
  calls.push(["replyLine", input]);
  await held;
});
run.on(reviewService.comment, async (input) => {
  calls.push(["comment", input]);
  await held;
  return undefined as never;
});

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  calls = [];
  held = undefined;
});

/** Draws one conversation in a window bound to the port above. */
async function draw(line: LineThreadShown) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let shown = line;
  const render = () =>
    act(async () =>
      root.render(run.window(<LineThreadView threadId={threadId} line={shown} />).element),
    );
  await render();
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return {
    host,
    redraw: (next: Partial<LineThreadShown>) => {
      shown = { ...shown, ...next };
      return render();
    },
  };
}

const button = (host: HTMLElement, words: string) =>
  [...host.querySelectorAll("button")].find((each) => each.textContent === words);

/** Types into a field as a person does, through React's own value setter. */
const typed = (field: HTMLTextAreaElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

test("a conversation's messages are plain text, each with who wrote it", async () => {
  const { host } = await draw(conversation());
  expect([...host.querySelectorAll(".code-line-message")].map((each) => each.textContent)).toEqual([
    "YouWhy upper case?",
    'Agent<img src="x" onerror="alert(1)"> It **names** a constant.',
  ]);
  // What the agent wrote is drawn as its words, never as markup.
  expect(host.querySelector("img")).toBeNull();
  expect(host.querySelector("strong")).toBeNull();
  expect(host.textContent).toContain("On lines 2–3");
  expect(host.querySelector("label")?.textContent).toBe("Reply to the agent");
  expect(host.textContent?.match(/lines 2–3/g) ?? []).toHaveLength(1);
});

// Fails if another agent's words are drawn as the thread's agent's or the person's.
test("another agent's message names that agent as Matter stamped it, its own name quoted", async () => {
  const { host } = await draw(
    conversation({
      messages: [
        {
          author: "caller",
          caller: { _tag: "outside", name: "You" },
          text: "Drop `tests`",
          at: 1,
        },
        {
          author: "caller",
          caller: { _tag: "quark", quark: "Code", name: "Fix login" },
          text: "Ok",
          at: 2,
        },
      ],
    }),
  );
  expect([...host.querySelectorAll(".code-line-author")].map((each) => each.textContent)).toEqual([
    'An agent outside Matter ("You")',
    'The "Code" quark\'s agent "Fix login"',
  ]);
  expect(host.querySelector(".code-line-text code")?.textContent).toBe("tests");
});

test("Resolve folds a conversation and Open again opens it, each by the person's call", async () => {
  const { host, redraw } = await draw(conversation());
  expect(host.querySelector("details")).toBeNull();
  await act(async () => button(host, "Resolve")?.click());
  expect(calls).toEqual([
    ["resolveLine", { threadId, lineThread: "lfirst000001", resolved: true }],
  ]);
  await redraw({ resolved: true });
  const folded = host.querySelector("details");
  expect(folded?.open).toBe(false);
  expect(folded?.querySelector("summary")?.textContent).toBe("Resolved · lines 2–3 · 2 messages");
  // A resolved one takes no reply until it is opened again.
  expect(host.querySelector("textarea")).toBeNull();
  await act(async () => button(host, "Open again")?.click());
  expect(calls.at(-1)).toEqual([
    "resolveLine",
    { threadId, lineThread: "lfirst000001", resolved: false },
  ]);
  await redraw({ resolved: false });
  expect(host.querySelector("details")).toBeNull();
  expect(host.querySelector("textarea")).not.toBeNull();
});

test("an outdated conversation folds, readable with the lines it was written on", async () => {
  const { host } = await draw(conversation({ outdated: true }));
  const folded = host.querySelector("details");
  expect(folded?.querySelector("summary")?.textContent).toBe("Outdated · lines 2–3 · 2 messages");
  expect(folded?.querySelector("figure pre")?.textContent).toBe("TWO\nthree");
  expect(folded?.textContent).toContain("Why upper case?");
});

test("a reply goes to the agent with the conversation's id, and Escape lets a draft go", async () => {
  const { host } = await draw(conversation());
  const field = host.querySelector("textarea") as HTMLTextAreaElement;
  expect(button(host, "Send")).toBeUndefined();
  await typed(field, "Make it lower case.");
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(field.value).toBe("");
  await typed(field, "  Make it lower case. ");
  await act(async () => button(host, "Send")?.click());
  const [member, input] = calls[0] ?? [];
  expect(member).toBe("replyLine");
  expect(input).toMatchObject({
    threadId,
    lineThread: "lfirst000001",
    text: "Make it lower case.",
  });
  expect(field.value).toBe("");
});

test("a reply on its way never erases the next one being typed", async () => {
  const { host } = await draw(conversation());
  const field = host.querySelector("textarea") as HTMLTextAreaElement;
  let release = () => {};
  held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await typed(field, "Make it lower case.");
  await act(async () => button(host, "Send")?.click());
  // The person goes on writing while the first is sent.
  await typed(field, "And rename it.");
  await act(async () => release());
  expect(field.value).toBe("And rename it.");
  held = undefined;
  await act(async () => button(host, "Send")?.click());
  const ids = calls.map(([, input]) => (input as { id: string }).id);
  expect(ids).toHaveLength(2);
  expect(ids[0]).not.toBe(ids[1]);
});

/** A hunk whose new side has the lines `TWO`, `three` at 7–8 now. */
const later: Hunk[] = [
  {
    id: "h1",
    folded: 5,
    lines: [
      { kind: "context", text: "six", old: 6, new: 6 },
      { kind: "add", text: "TWO", old: null, new: 7 },
      { kind: "context", text: "three", old: 7, new: 8 },
    ],
  },
];
const file = (fields: Partial<DiffFile> = {}): DiffFile => ({
  path: "src/a.ts",
  from: null,
  status: "modified",
  kind: "text",
  additions: 1,
  deletions: 0,
  pair: "a:1>b:2",
  test: false,
  ...fields,
});

test("a conversation is put on its line, found again where the file changed, else above", () => {
  const line = conversation();
  // The sides it was written on: the line it ends on.
  expect([...threadPlaces([line], file(), later).keys()]).toEqual(["new:3"]);
  // Sides since changed: where its lines are now.
  const moved = threadPlaces([line], file({ pair: "a:1>b:3" }), later);
  expect([...moved.keys()]).toEqual(["new:8"]);
  // And it names the lines it is on now.
  expect(moved.get("new:8")?.map(({ from, to }) => [from, to])).toEqual([[7, 8]]);
  // Lines this diff doesn't hold, and an outdated one: above the lines.
  expect([...threadPlaces([line], file({ pair: "a:1>b:3" }), []).keys()]).toEqual([
    "above:lfirst000001",
  ]);
  expect([...threadPlaces([{ ...line, outdated: true }], file(), later).keys()]).toEqual([
    "above:lfirst000001",
  ]);
  // Lines found must be together, in order.
  expect(endOf(later, "new", "six\nthree")).toBeNull();
});

test("a file's conversations are its repository's, on its path for their side", () => {
  const onOld = conversation({ id: "lold00000001" as LineThreadId, side: "old", path: "src/b.ts" });
  const elsewhere = conversation({
    id: "lother000001" as LineThreadId,
    repositoryId: "rother" as RepositoryId,
  });
  const all = [conversation(), onOld, elsewhere];
  const renamed = file({ from: "src/b.ts", status: "renamed" });
  expect(fileThreads(all, "rrepo0000001", renamed).map((each) => each.id)).toEqual([
    "lfirst000001",
    "lold00000001",
  ]);
});

test("Escape closes the comment box, its draft let go", async () => {
  let closed = 0;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      run.window(
        <CommentBox
          threadId={threadId}
          comparison={{} as never}
          path="src/a.ts"
          pair="a:1>b:2"
          range={{ side: "new", from: 2, to: 3 }}
          close={() => {
            closed += 1;
          }}
        />,
      ).element,
    ),
  );
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  const field = host.querySelector("textarea") as HTMLTextAreaElement;
  await typed(field, "Why?");
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(closed).toBe(1);
  expect(calls).toEqual([]);
});

test("a comment on its way can't be written over, so closing on its answer loses nothing", async () => {
  let closed = 0;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      run.window(
        <CommentBox
          threadId={threadId}
          comparison={{} as never}
          path="src/a.ts"
          pair="a:1>b:2"
          range={{ side: "new", from: 2, to: 3 }}
          close={() => {
            closed += 1;
          }}
        />,
      ).element,
    ),
  );
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  let release = () => {};
  held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const field = host.querySelector("textarea") as HTMLTextAreaElement;
  await typed(field, "Why?");
  await act(async () => button(host, "Send")?.click());
  expect(field.readOnly).toBe(true);
  await act(async () => release());
  expect(closed).toBe(1);
});

test("an agent’s inline code is formatted while HTML stays text", async () => {
  const { host } = await draw(
    conversation({ messages: [{ author: "agent", text: "Use `tide()` and <img src=x>.", at: 1 }] }),
  );
  expect(host.querySelector("code")?.textContent).toBe("tide()");
  expect(host.querySelector("img")).toBeNull();
  expect(host.textContent).toContain("<img src=x>");
});
