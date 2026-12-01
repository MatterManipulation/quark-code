// Whether something answers on a port of this computer: one local connect,
// ended at once. Part of what reaches outside Code (the quark's `provide`),
// so a test stands in ports of its own.
import { connect } from "node:net";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** How long a connect may take before the port counts as quiet. */
const CONNECT_MS = 1_000;

/** Whether a connect to `host:port` is taken within `CONNECT_MS`. */
const answers = (host: string, port: number) =>
  Effect.callback<boolean>((resume) => {
    const socket = connect({ host, port });
    const done = (up: boolean) => {
      socket.destroy();
      resume(Effect.succeed(up));
    };
    socket.setTimeout(CONNECT_MS, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    return Effect.sync(() => socket.destroy());
  });

export class Ports extends Context.Service<
  Ports,
  { readonly up: (port: number) => Effect.Effect<boolean> }
>()("@matter/code/Ports") {
  /** IPv4's loopback, then IPv6's: a dev server listens on either. */
  static readonly layer = Layer.succeed(Ports, {
    up: (port) =>
      Effect.flatMap(answers("127.0.0.1", port), (up) =>
        up ? Effect.succeed(true) : answers("::1", port),
      ),
  });
}
