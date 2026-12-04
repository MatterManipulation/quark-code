// Where the thread's details card goes, by T3's rule: docked while the main
// area leaves the conversation 640 px beside it with T3's clearance and
// padding, folded otherwise; folded, a popover under its button that stays
// inside the window and scrolls past the room it has.
import { expect, test } from "vitest";
import {
  CARD_WIDTH,
  DOCKS_FROM,
  MIN_CARD_HEIGHT,
  placementOf,
  popoverPlace,
} from "../../ui/details/placement.ts";

test("the card docks from 1012 px of main area, the conversation's 640 beside it", () => {
  expect(DOCKS_FROM).toBe(1012);
  expect(placementOf({ width: 1012, height: 900 })).toBe("docked");
  expect(placementOf({ width: 1013, height: 900 })).toBe("docked");
  expect(placementOf({ width: 1011, height: 900 })).toBe("folded");
  // A 1440 window with the sidebar docks; 1100 with it, or 820 with the panel open, folds.
  expect(placementOf({ width: 1180, height: 860 })).toBe("docked");
  expect(placementOf({ width: 840, height: 860 })).toBe("folded");
  expect(placementOf({ width: 420, height: 860 })).toBe("folded");
});

test("a main area too short for the card's least height folds it", () => {
  const least = MIN_CARD_HEIGHT + 24;
  expect(placementOf({ width: 1400, height: least })).toBe("docked");
  expect(placementOf({ width: 1400, height: least - 1 })).toBe("folded");
});

test("folded, it opens under its button, its right edge at the button's", () => {
  const place = popoverPlace({
    anchor: { left: 600, right: 632, top: 8, bottom: 40 },
    bounds: { left: 0, top: 0, right: 1100, bottom: 900 },
  });
  expect(place).toMatchObject({ left: 632 - CARD_WIDTH, top: 46, width: CARD_WIDTH });
  expect(place.maxHeight).toBe(900 - 46 - 12);
  // Its caret points at the button's middle.
  expect(place.left + place.caret).toBe(616);
});

test("near the window's edge it shifts to stay inside, and a short window makes it scroll", () => {
  const right = popoverPlace({
    anchor: { left: 805, right: 819, top: 8, bottom: 40 },
    bounds: { left: 0, top: 0, right: 820, bottom: 600 },
  });
  expect(right.left + right.width).toBeLessThanOrEqual(820 - 12);
  expect(right.left).toBe(820 - 12 - CARD_WIDTH);
  expect(right.caret).toBeLessThanOrEqual(right.width - 12);
  const left = popoverPlace({
    anchor: { left: 110, right: 140, top: 8, bottom: 40 },
    bounds: { left: 100, top: 0, right: 900, bottom: 300 },
  });
  expect(left.left).toBe(112);
  expect(left.maxHeight).toBe(300 - 46 - 12);
  // A window narrower than the card: the card takes its width, inside it.
  const narrow = popoverPlace({
    anchor: { left: 200, right: 230, top: 8, bottom: 40 },
    bounds: { left: 0, top: 0, right: 250, bottom: 600 },
  });
  expect(narrow).toMatchObject({ left: 12, width: 250 - 24 });
});
