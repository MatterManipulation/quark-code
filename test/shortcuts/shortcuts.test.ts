// Code's shortcuts: T3 Code's set, where Code has the thing it acts on,
// declared to Matter's Shortcuts page with T3's default keys; and where the
// thread commands go in the list.
import { describe, expect, test } from "vitest";
import { commands } from "../../src/service.ts";
import { nthThread, threadBeside } from "../../ui/shortcuts.ts";

const keysOf = (name: keyof typeof commands) => commands[name].spec.keys;

describe("Code's shortcuts", () => {
  test("declare T3 Code's keys for what Code has", () => {
    expect(keysOf("newThread")).toEqual(["Mod+N", "Mod+Shift+O"]);
    expect(keysOf("sendAndStay")).toEqual(["Mod+Enter", "Mod+Alt+Enter"]);
    expect(keysOf("previousThread")).toEqual(["Mod+Shift+["]);
    expect(keysOf("nextThread")).toEqual(["Mod+Shift+]"]);
    expect(keysOf("settleThread")).toEqual(["Mod+Shift+S"]);
    expect(keysOf("pinThread")).toEqual(["Mod+Shift+P"]);
    expect(keysOf("openIn")).toEqual(["Mod+O"]);
    expect(keysOf("newScratchThread")).toEqual(["Mod+Alt+N"]);
    expect(keysOf("undoInList")).toEqual(["Mod+Z"]);
    expect(keysOf("copyPrNumber")).toEqual(["Mod+Shift+K"]);
    // ⌘Z in a text field stays the field's own.
    expect(commands.undoInList.spec.inFields).toBeUndefined();
    for (let n = 1; n <= 9; n += 1)
      expect(keysOf(`thread${n}` as keyof typeof commands)).toEqual([`Mod+${n}`]);
  });

  test.each([
    "newThread",
    "repositories",
    "addRepository",
    "worktrees",
    "sendAndStay",
    "previousThread",
    "nextThread",
    "thread1",
    "thread2",
    "thread3",
    "thread4",
    "thread5",
    "thread6",
    "thread7",
    "thread8",
    "thread9",
    "newScratchThread",
    "settleThread",
    "pinThread",
    "copyPrNumber",
    "openIn",
    "toggleTerminal",
  ] as const)("%s can run while the person types", (name) => {
    expect(commands[name].spec.inFields).toBe(true);
  });

  test("are a window's own, handled where the window shows what they act on", () => {
    for (const name of [
      "previousThread",
      "nextThread",
      "settleThread",
      "pinThread",
      "openIn",
      "undoInList",
      "copyPrNumber",
    ] as const)
      expect(commands[name].window).toBe(true);
  });
});

describe("Going between threads", () => {
  const order = ["t1", "t2", "t3"] as const;

  test("goes to the one above or below, stopping at the ends", () => {
    expect(threadBeside(order, "t2", -1)).toBe("t1");
    expect(threadBeside(order, "t2", 1)).toBe("t3");
    expect(threadBeside(order, "t3", 1)).toBeUndefined();
    // From no thread, down is the first and up the last.
    expect(threadBeside(order, undefined, 1)).toBe("t1");
    expect(threadBeside(order, undefined, -1)).toBe("t3");
  });

  test("goes to the nth in the list, if there is one", () => {
    expect(nthThread(order, 1)).toBe("t1");
    expect(nthThread(order, 4)).toBeUndefined();
  });
});
