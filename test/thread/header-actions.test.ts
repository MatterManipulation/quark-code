import { expect, test } from "vitest";
import { headerActions } from "../../ui/thread/header-actions.ts";

test("the icon toolbar, with its worded Git action, gives way before the complete breadcrumb", () => {
  expect(headerActions(700, 300, 180)).toBe("inline");
  expect(headerActions(492, 300, 180)).toBe("inline");
  expect(headerActions(491, 300, 180)).toBe("menu");
  expect(headerActions(700, 550, 180)).toBe("menu");
});

test("the measured toolbar width determines whether it fits", () => {
  expect(headerActions(700, 260, 420)).toBe("inline");
  expect(headerActions(700, 260, 440)).toBe("menu");
});
