// @vitest-environment jsdom
// The start page beside Code on several computers: Run on names the window's
// computer and the others; choosing one shows the start there, where its
// repositories and its last choice are that computer's own.
import { type TestWindowPort, testClient, testPeers, testWindowPort } from "@matter/testing";
import { act, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { StartPlace } from "../ui/start/StartPlace.tsx";
import { views } from "../ui/views.ts";
import { setLive } from "./thread/window-testing.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Matter's box: its own tests draw it; here only where it stands matters.
vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  NewConversation: () => <p>The box</p>,
}));

/** A computer's Code, with `repositories` of its own. */
function computer(repositories: readonly string[] = []) {
  const run = testWindowPort();
  for (const [member, value] of Object.entries({
    repositories: repositories.map((title) => ({
      id: `r${title.padEnd(11, "0")}`,
      title,
      source: { _tag: "created" },
      trust: { _tag: "untrusted" },
      trustedSettings: [],
    })),
    threads: [],
    agents: {},
    turns: {},
    settingUp: {},
    syncRecords: {},
    progress: [],
    waitingForClone: {},
    lastTarget: null,
    pullRequests: {},
    prStatuses: {},
    deleted: [],
    readCache: { scope: 0, floor: 0, writes: {} },
  }))
    setLive(run, member, value);
  return run;
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const draw = async (computers: ReturnType<typeof testPeers>) => {
  const win = computers.window(
    <Suspense>
      <StartPlace client={testClient()} params={{}} />
    </Suspense>,
    { at: { view: "start", params: {} } },
  );
  await act(async () => root.render(win.element));
  return win;
};
const runOn = () => host.querySelector<HTMLButtonElement>('button[aria-label="Run on"]');

test("Run on lists Code's computers on the start page and shows the start on the one chosen", async () => {
  const computers = testPeers(
    [
      { name: "mac", port: computer(["harbor"]) },
      { name: "tower", port: computer(["lighthouse"]) },
    ],
    { views },
  );
  const win = await draw(computers);
  expect(runOn()?.textContent).toContain("mac");
  await act(async () => runOn()?.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((each) => each.textContent?.startsWith("tower"))
      ?.click(),
  );
  expect(win.navigationRequests).toEqual([
    { on: "tower", how: "navigate", view: "start", params: {} },
  ]);
});

test("with one computer the start page asks nothing of where it runs", async () => {
  await draw(testPeers([{ name: "mac", port: computer() }], { views }));
  expect(runOn()).toBeNull();
});

test("the repository picked on one computer doesn't follow the window to another: the start there is that computer's", async () => {
  const mac = computer(["harbor", "atlas"]);
  const tower = computer(["lighthouse"]);
  // The window on the Mac, then on the Tower, as Matter draws it there: its
  // installation another, its own run the Tower's.
  const drawOn = (installation: string, port: TestWindowPort) =>
    act(async () =>
      root.render(
        testPeers([{ name: installation, port }], { views }).window(
          <Suspense>
            <StartPlace client={testClient()} params={{}} />
          </Suspense>,
          { at: { view: "start", params: {} }, quark: { id: "code", installation } },
        ).element,
      ),
    );
  const repository = () => host.querySelector<HTMLButtonElement>(".code-repos-button");
  await drawOn("code-mac", mac);
  await act(async () => repository()?.click());
  await act(async () =>
    document.querySelector<HTMLElement>('[role="menuitemcheckbox"][aria-label="atlas"]')?.click(),
  );
  expect(repository()?.getAttribute("aria-label")).toContain("atlas");
  await drawOn("code-tower", tower);
  expect(repository()?.textContent).toBe("lighthouse");
  expect(host.textContent).not.toContain("This repository was removed");
});
