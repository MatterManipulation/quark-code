// @vitest-environment jsdom
// Writing on the start page asks for the chosen repositories to be fetched, so
// Send finds them fetched: every five seconds of writing at most, again when
// another is chosen, and with nothing to see, whatever comes of it.
import { testClient, testFrame } from "@matter/testing";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { StartPlace } from "../../ui/start/StartPlace.tsx";
import { type Answer, backend, button, drawn, PAGE_STATES } from "../thread/window-testing.tsx";

// Matter's box needs a quark's window around it: a field in its place.
vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  NewConversation: () => (
    <>
      <input type="search" aria-label="Search models" />
      <textarea aria-label="The first message" />
    </>
  ),
}));

let gone: (() => Promise<void>) | undefined;
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 }));
afterEach(async () => {
  await gone?.();
  gone = undefined;
  vi.useRealTimers();
});

const repository = (id: string, title: string, remote = true) => ({
  id,
  title,
  source: remote
    ? { _tag: "remote", url: `https://github.com/tidewater/${title}.git` }
    : { _tag: "created" },
  trust: { _tag: "repository" },
  trustedSettings: [],
});
const harbor = repository("rharbor00000", "harbor");
const web = repository("rweb00000000", "harbor-web");
const fetched = { fetchedAt: 1, failure: null };

async function page(params = {}, answer: Answer | Promise<Answer> = { ok: true }) {
  const code = backend((member) => (member === "fetchAhead" ? answer : { ok: true, value: [] }));
  for (const [member, value] of Object.entries({
    ...PAGE_STATES,
    repositories: [harbor, web],
    syncRecords: { [harbor.id]: fetched, [web.id]: fetched },
    progress: [],
    waitingForClone: {},
    lastTarget: null,
  }))
    await code.set(member, value);
  const frame = testFrame({ compact: true });
  const { element, ...window } = await drawn(code.port, () =>
    frame.wrap(<StartPlace params={params} client={testClient()} />),
  );
  gone = window.gone;
  return {
    code,
    element,
    write: (after = 0, field = "textarea") =>
      act(async () => {
        vi.setSystemTime(Date.now() + after);
        element.querySelector(field)?.dispatchEvent(new Event("input", { bubbles: true }));
      }),
    asked: () =>
      code.calls.flatMap(([member, input]) =>
        member === "fetchAhead" ? [(input as { ids: string[] }).ids] : [],
      ),
  };
}

test("the first key asks once, and going on asks every five seconds at most", async () => {
  const { write, asked } = await page({ repository: harbor.id });
  expect(asked()).toEqual([]);
  for (let key = 0; key < 40; key += 1) await write(100);
  expect(asked()).toEqual([[harbor.id]]);
  await write(5_000);
  await write();
  expect(asked()).toEqual([[harbor.id], [harbor.id]]);
});

test("choosing asks only once they have written, for all that are chosen", async () => {
  const { element, write, asked } = await page({ repository: harbor.id });
  const press = (label: string) => act(async () => button(element, label)?.click());
  await press("harbor-web");
  await press("harbor");
  expect(asked()).toEqual([]);
  await write();
  await press("Add harbor-web");
  await press("No repository");
  await write(5_000);
  expect(asked()).toEqual([[harbor.id], [harbor.id, web.id]]);
});

test("choosing another asks for it though the ask before is still on its way", async () => {
  const { element, write, asked } = await page({ repository: harbor.id }, new Promise(() => {}));
  await write();
  await act(async () => button(element, "Add harbor-web")?.click());
  expect(asked()).toEqual([[harbor.id], [harbor.id, web.id]]);
});

test("searching for a model in the box is not writing", async () => {
  const { write, asked } = await page({ repository: harbor.id });
  await write(0, '[aria-label="Search models"]');
  expect(asked()).toEqual([]);
});

test("a fetch asked ahead changes nothing on the page, running or refused", async () => {
  const refused = { code: "STORE_FAILED", message: "Code couldn't read its store." };
  const { code, element, write, asked } = await page(
    { repository: harbor.id },
    { ok: false, error: refused as never },
  );
  const before = element.innerHTML;
  await write();
  expect(asked()).toHaveLength(1);
  expect(element.innerHTML).toBe(before);
  await code.set("progress", [{ repositoryId: harbor.id, stage: { _tag: "working" } }]);
  expect(element.innerHTML).toBe(before);
  await code.set("progress", []);
  const failure = { code: "GIT_OFFLINE", output: "No route", at: 2, attempts: 1, retryAt: 3 };
  await code.set("syncRecords", {
    [harbor.id]: { fetchedAt: 1, failure },
    [web.id]: fetched,
  });
  expect(element.innerHTML).toBe(before);
});
