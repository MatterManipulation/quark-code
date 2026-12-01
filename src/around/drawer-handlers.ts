// The terminal drawer, served: each ask names its thread by id, and the
// folder a terminal opens in is Code's to find, never the window's.
import { implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { drawerService } from "./drawer-service.ts";
import { Drawers } from "./drawers.ts";

export const drawerHandlers = Effect.gen(function* () {
  const drawers = yield* Drawers;
  return implement(drawerService, {
    drawers: drawers.state,
    terminal: drawers.terminal,
    setDrawer: ({ threadId, ...change }) => drawers.set(threadId, change),
    showTerminal: ({ threadId }) => Effect.map(drawers.show(threadId), (gluon) => ({ gluon })),
  });
});
