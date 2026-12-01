// How tall the terminal drawer may be, as T3 Code's drawer sizes its own: at
// least 180 px, at most three quarters of the window and never past what
// Code keeps.
import { DRAWER_HEIGHT } from "../../src/stored/terminals.ts";

/** What of the window the drawer may take at most. */
const MOST_OF_WINDOW = 0.75;
/** How far an arrow key moves the drawer's edge. */
export const DRAWER_STEP = 24;

/** `height` held between the least and what the window and Code allow. */
export function drawerHeight(height: number, windowHeight: number): number {
  const most = Math.max(
    DRAWER_HEIGHT.least,
    Math.min(DRAWER_HEIGHT.most, Math.floor(windowHeight * MOST_OF_WINDOW)),
  );
  const safe = Number.isFinite(height) ? Math.round(height) : DRAWER_HEIGHT.first;
  return Math.min(Math.max(safe, DRAWER_HEIGHT.least), most);
}
