// An agent's act runs only while the person allows it: Matter checks at the
// call's start and at the yes, and an act that comes later (after a lane, a
// clone, a write) asks once more here, as the last thing before it runs.
import { PermissionOff } from "@matter/sdk";
import type { Quark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";

type Permission =
  | "repositories"
  | "start-threads"
  | "message-threads"
  | "change-threads"
  | "git"
  | "pull-requests";

/** `act`, for an agent's call (`agent`), only if `permission` is still on
 * when it is about to run: nothing is awaited between the look and the act.
 * The window's call runs `act` as it is. */
export const whenAllowed =
  (quark: Quark["Service"], permission: Permission, agent: boolean) =>
  <A, E, R>(act: Effect.Effect<A, E, R>): Effect.Effect<A, E | PermissionOff, R> =>
    agent
      ? Effect.flatMap(
          quark.allowed(permission),
          (on): Effect.Effect<A, E | PermissionOff, R> =>
            on ? act : Effect.fail(new PermissionOff({ permission })),
        )
      : act;

/** What a shared act takes from its door: the agent's `whenAllowed`, or the
 * window's, which runs the act as it is. */
export type Guard = <A, E, R>(
  act: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E | PermissionOff, R>;

/** The person's door: the act as it is. */
export const asIs: Guard = (act) => act;
