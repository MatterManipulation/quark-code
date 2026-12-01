// @vitest-environment jsdom
// T3's shift guard on the thread list: a row that something other than the
// person just moved under the pointer is deaf to a press for half a second;
// one the person's own press moved is not.
import { afterEach, expect, test, vi } from "vitest";
import { createSidebarShiftGuard } from "../../ui/list/shift-guard.ts";

afterEach(() => vi.restoreAllMocks());

/** A list of two rows whose tops the test moves (jsdom lays nothing out). */
const listOf = () => {
  const list = document.createElement("ul");
  const tops = new Map<HTMLElement, number>();
  for (const [index, name] of ["a", "b"].entries()) {
    const row = document.createElement("li");
    row.textContent = name;
    tops.set(row, index * 80);
    Object.defineProperty(row, "offsetTop", { get: () => tops.get(row) });
    Object.defineProperty(row, "offsetHeight", { get: () => 80 });
    list.append(row);
  }
  document.body.append(list);
  const [a, b] = [...list.children] as HTMLElement[];
  if (a === undefined || b === undefined) throw new Error("no rows");
  return { list, a, b, move: (row: HTMLElement, top: number) => tops.set(row, top) };
};

const pressed = (row: HTMLElement) => {
  const down = new PointerEvent("pointerdown", { bubbles: true, cancelable: true });
  const heard = vi.fn();
  row.addEventListener("pointerdown", heard);
  row.dispatchEvent(down);
  row.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true }));
  return heard.mock.calls.length > 0;
};

test("a row moved by something else ignores a press for 500 ms, then takes one", () => {
  let now = 10_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const { list, a, b, move } = listOf();
  const guard = createSidebarShiftGuard(list);
  // A thread arrives above: both rows slide down a whole row.
  move(a, 80);
  move(b, 160);
  guard.update();
  now += 100;
  expect(pressed(b)).toBe(false);
  now += 500;
  expect(pressed(b)).toBe(true);
  guard.dispose();
  list.remove();
});

test("a move within 500 ms of the person's own press is theirs, and a nudge is ignored", () => {
  let now = 10_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const { list, a, b, move } = listOf();
  const guard = createSidebarShiftGuard(list);
  expect(pressed(a)).toBe(true);
  now += 100;
  // The person's Settle took A away: B slides up into its place.
  move(b, 0);
  guard.update();
  expect(pressed(b)).toBe(true);
  now += 2_000;
  // A header settling by a few pixels leaves the aimed row under the pointer.
  move(b, 10);
  guard.update();
  expect(pressed(b)).toBe(true);
  guard.dispose();
  list.remove();
});
