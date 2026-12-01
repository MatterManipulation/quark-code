// @vitest-environment jsdom
import { CodedError } from "@matter/sdk";
import type { QuarkClient } from "@matter/sdk/window";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { SourceNotRepository } from "../../src/repositories/service.ts";
import { Add } from "../../ui/repositories/RepositoriesPlace.tsx";
import { type Answer, backend, button, drawn } from "../thread/window-testing.tsx";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const gone of cleanup.splice(0)) await gone();
});
const press = async (element: HTMLElement | undefined) => {
  if (!element) throw new Error("No control");
  await act(async () => element.click());
};
const typing = async (element: HTMLElement, value: string) => {
  const input = element.querySelector("input");
  if (!input) throw new Error("No field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
async function show(
  client: Partial<QuarkClient> = {},
  answer: (member: string, input: unknown) => Answer = () => ({
    ok: true,
    value: {
      id: "rweb00000001",
      title: "project",
      source: { _tag: "created" },
      trust: { _tag: "untrusted" },
      trustedSettings: [],
    },
  }),
  /** The person is at the computer. */
  here = true,
) {
  const source = backend(answer);
  const view = await drawn(source.port, () => <Add />, client, here);
  cleanup.push(view.gone);
  return { ...source, ...view };
}

test("the chooser adds exactly the chosen path through clone, without another press", async () => {
  const path = "/work/a repository";
  const view = await show({ pickDirectory: async () => path });
  await press(button(view.element, "Choose a folder"));
  expect(view.calls).toEqual([["clone", { source: path }]]);
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(view.element.querySelector("input")?.value).toBe("");
  });
});

test("a cancelled chooser adds nothing", async () => {
  const view = await show({ pickDirectory: async () => null });
  await press(button(view.element, "Choose a folder"));
  expect(view.calls).toEqual([]);
});

class ChooserUnavailable extends CodedError<ChooserUnavailable>()("CHOOSER_UNAVAILABLE", {
  message: "The test's folder chooser is unavailable.",
  guidance: "Type the folder's path instead.",
}) {}

test("a refused chooser shows its own words and guidance under the field", async () => {
  const refusal = new ChooserUnavailable();
  const view = await show({
    pickDirectory: async () => {
      throw refusal;
    },
  });
  await press(button(view.element, "Choose a folder"));
  expect(view.element.textContent).toContain(refusal.message);
  expect(view.element.textContent).toContain(refusal.guidance);
  expect(view.calls).toEqual([]);
});

test("a chosen folder that isn't a repository shows clone's refusal", async () => {
  const refusal = new SourceNotRepository({ path: "/work/not-git" });
  const view = await show({ pickDirectory: async () => "/work/not-git" }, () => ({
    ok: false,
    error: {
      code: "SOURCE_NOT_A_REPOSITORY",
      message: refusal.message,
      guidance: refusal.guidance,
      detail: { path: "/work/not-git" },
    } as never,
  }));
  await press(button(view.element, "Choose a folder"));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(view.element.textContent).toContain(refusal.message);
    expect(view.element.textContent).toContain(refusal.guidance);
  });
  expect(view.element.querySelector("input")?.value).toBe("/work/not-git");
});

test("a chooser that answers after the page closes adds nothing", async () => {
  let finish!: (path: string) => void;
  const view = await show({
    pickDirectory: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  await press(button(view.element, "Choose a folder"));
  await view.gone();
  cleanup.length = 0;
  await act(async () => finish("/work/late"));
  expect(view.calls).toEqual([]);
});

test("a dropped folder uses the kit's exact path and the same clone call", async () => {
  const file = new File([], "project");
  const path = "/work/dropped repository";
  const view = await show({ pathOf: (dropped) => (dropped === file ? path : null) });
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", { value: { files: [file] } });
  await act(async () => view.element.querySelector("section")?.dispatchEvent(drop));
  expect(view.calls).toEqual([["clone", { source: path }]]);
});

test("a folder whose path Matter couldn't read, dropped at its computer, says so and asks to choose", async () => {
  const asked: (string | undefined)[] = [];
  const view = await show({
    pathOf: () => null,
    pickDirectory: async (title) => {
      asked.push(title);
      return null;
    },
  });
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", { value: { files: [new File([], "repository")] } });
  await act(async () => view.element.querySelector("section")?.dispatchEvent(drop));
  expect(asked).toEqual([]);
  expect(view.element.textContent).toContain("Matter couldn't read that folder's path.");
  expect(view.element.textContent).toContain("Choose a folder instead.");
});

test("a folder dropped where the person isn't at its computer opens the chooser, and adds what is chosen there", async () => {
  const chosen = "/home/sam/work/repository";
  const asked: (string | undefined)[] = [];
  const view = await show(
    {
      pathOf: () => null,
      pickDirectory: async (title) => {
        asked.push(title);
        return chosen;
      },
    },
    undefined,
    false,
  );
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", { value: { files: [new File([], "repository")] } });
  await act(async () => view.element.querySelector("section")?.dispatchEvent(drop));
  expect(asked).toEqual(["Choose a repository folder"]);
  expect(view.calls).toEqual([["clone", { source: chosen }]]);
});

test("two folders dropped at once add neither, and say one is taken at a time", async () => {
  const files = [new File([], "one"), new File([], "two")];
  const view = await show({ pathOf: (dropped) => `/work/${dropped.name}` });
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", { value: { files } });
  await act(async () => view.element.querySelector("section")?.dispatchEvent(drop));
  expect(view.calls).toEqual([]);
  expect(view.element.querySelector("[role=alert]")?.textContent).toBe(
    "Drop one folder at a time.",
  );
});

for (const [value, hint, member] of [
  ["https://github.com/example/project.git", "Clone this address", "clone"],
  ["/work/project", "Your folder stays as it is. Push sends commits back to it.", "clone"],
  ["~/Projects/project", "Your folder stays as it is. Push sends commits back to it.", "clone"],
  ["new project", "Create a new, empty repository", "create"],
] as const) {
  test(`Add explains and sends ${value} by its shared classification`, async () => {
    const view = await show();
    await typing(view.element, value);
    expect(view.element.textContent).toContain(hint);
    await act(async () => view.element.querySelector("form")?.requestSubmit());
    expect(view.calls).toEqual([
      [member, member === "clone" ? { source: value } : { title: value }],
    ]);
  });
}

test("the empty field explains its three choices and won't submit", async () => {
  const view = await show();
  expect(view.element.textContent).toContain(
    "Enter a Git address, choose a folder, or name a new repository.",
  );
  expect(button(view.element, "Add")?.disabled).toBe(true);
  await act(async () => button(view.element, "Choose a folder")?.focus());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("Choose a folder");
});

test("the name limit comes from create's schema and counts code points", async () => {
  const view = await show();
  await typing(view.element, "🌍".repeat(80));
  expect(button(view.element, "Add")?.disabled).toBe(false);
  await typing(view.element, "🌍".repeat(81));
  expect(view.element.textContent).toContain("name is too long");
  expect(button(view.element, "Add")?.disabled).toBe(true);
  await act(async () => view.element.querySelector("form")?.requestSubmit());
  expect(view.calls).toEqual([]);
});

test("an unfinished file URL doesn't break the field", async () => {
  const view = await show();
  await typing(view.element, "file:///work/%ZZ");
  expect(view.element.querySelector("input")?.value).toBe("file:///work/%ZZ");
});
