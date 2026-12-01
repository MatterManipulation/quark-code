import { createServer } from "node:net";
import * as Effect from "effect/Effect";
import { PORTS } from "../thread.ts";

/** Whether something on this computer listens on `port` now, on any address. */
export const listening = (port: number) =>
  Effect.callback<boolean>((resume) => {
    const server = createServer();
    server.once("error", () => resume(Effect.succeed(true)));
    server.listen({ port, exclusive: true }, () =>
      server.close(() => resume(Effect.succeed(false))),
    );
  });

/** The lowest port of Code's range no worktree holds and nothing listens on,
 * or null once the range runs out. One that something takes later fails as
 * its program fails, plainly: Code never moves a worktree to another. */
export const freePort = Effect.fn("Worktrees.freePort")(function* (held: ReadonlySet<number>) {
  for (let port = PORTS.from; port <= PORTS.to; port += 1)
    if (!held.has(port) && !(yield* listening(port))) return port;
  return null;
});
