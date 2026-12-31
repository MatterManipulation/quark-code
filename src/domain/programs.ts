// The one way Code starts a program: the part of the SDK's `Processes`
// service Code uses, bound to it in `bindings.ts`. A program is given its
// whole input as it starts (`input`) or none, and it is closed after that, so
// one that reads its input to the end ends.
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

/** How a program ended. */
export type Ended =
  | { readonly kind: "exited"; readonly code: number }
  | { readonly kind: "signalled"; readonly signal: string };

/** A program Code started, ended with the scope it was started in. */
export interface Program {
  readonly stdout: Stream.Stream<Uint8Array>;
  readonly stderr: Stream.Stream<Uint8Array>;
  readonly exited: Effect.Effect<Ended>;
}

export interface ProgramOptions {
  readonly cwd?: string;
  /** Overrides of the quark's environment; undefined removes a variable. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** All the program reads from its input, written while it runs and prints. */
  readonly input?: string;
}

/** Why a program didn't start; the SDK's `ProcessFailed` is one. */
export interface NotStarted {
  readonly _tag: string;
  readonly message: string;
  /** Matter's own word for why, such as `COMMAND_NOT_FOUND`. */
  readonly reason?: string;
}

export class Programs extends Context.Service<
  Programs,
  {
    /** Starts exactly `file` with `args`, no shell, leading a process group
     * that ends with the scope. */
    readonly command: (
      file: string,
      args: readonly string[],
      options?: ProgramOptions,
    ) => Effect.Effect<Program, NotStarted, Scope.Scope>;
  }
>()("@matter/code/Programs") {}
