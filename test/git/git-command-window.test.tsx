// @vitest-environment jsdom
// A failed push's command under its failure: Matter's command block with
// Copy once the thread's conversation is known, the command alone before.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { GitCommand } from "../../ui/git/GitCommand.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function draw(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return host;
}

const command = "git -C '/tmp/it'\\''s here' push origin HEAD:refs/heads/code/fix";

test("the command is a block to copy and run once the conversation is known", async () => {
  const host = await draw(
    <GitCommand
      command={command}
      owner={{ kind: "quark", installation: "i1", key: "key1", record: "r1" }}
    />,
  );
  expect(host.textContent).toContain(command);
  expect(
    [...host.querySelectorAll("button")].some(
      (each) => each.getAttribute("aria-label") === "Copy code",
    ),
  ).toBe(true);
});

test("before the conversation is known, the command alone", async () => {
  const host = await draw(<GitCommand command={command} owner={undefined} />);
  expect(host.querySelector("pre")?.textContent).toBe(command);
});
