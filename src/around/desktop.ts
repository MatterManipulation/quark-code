// The computer Code runs on, as Open in looks for apps on it: its system,
// its environment, the person's home folder, and the account and host name
// another computer's editor reaches it by. Part of what reaches outside Code
// (the quark's `provide`), so a test stands in a computer of its own.
import { homedir, hostname, userInfo } from "node:os";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

export class Desktop extends Context.Service<
  Desktop,
  {
    readonly platform: NodeJS.Platform;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly home: string;
    /** The account Code runs as: the user an SSH link names. */
    readonly user: string;
    /** The system's host name. */
    readonly hostname: string;
  }
>()("@matter/code/Desktop") {
  static readonly layer = Layer.sync(Desktop, () => ({
    platform: process.platform,
    env: process.env,
    home: homedir(),
    user: userInfo().username,
    hostname: hostname(),
  }));
}
