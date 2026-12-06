// Where the thread's details card goes, by T3's rule: docked while the main
// area leaves the conversation 640 px beside it with T3's clearance and
// padding, folded otherwise; folded, a popover floating in the window's
// middle under its title row that scrolls past the room it has.
import { expect, test } from "vitest";
import {
  CARD_WIDTH,
  centredPlace,
  DOCKS_FROM,
  MIN_CARD_HEIGHT,
  placementOf,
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

test("folded, it floats in the middle of the window, under its title row", () => {
  const place = centredPlace({
    bounds: { left: 100, top: 50, right: 1200, bottom: 950 },
    top: 90,
    height: 300,
  });
  expect(place).toMatchObject({ left: 100 + (1100 - CARD_WIDTH) / 2, width: CARD_WIDTH });
  // The room under the title row, its gaps aside, with the card in its middle.
  expect(place.maxHeight).toBe(950 - 90 - 24);
  expect(place.top).toBe(90 + 12 + (836 - 300) / 2);
});

test("taller than its room it scrolls from the room's top; narrower than the card, it takes the window", () => {
  const tall = centredPlace({ bounds: { left: 0, top: 0, right: 820, bottom: 600 }, height: 2000 });
  expect(tall).toMatchObject({ top: 12, maxHeight: 600 - 24, left: (820 - CARD_WIDTH) / 2 });
  const narrow = centredPlace({
    bounds: { left: 0, top: 0, right: 250, bottom: 600 },
    height: 100,
  });
  expect(narrow).toMatchObject({ left: 12, width: 250 - 24 });
});
