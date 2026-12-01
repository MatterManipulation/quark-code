// A home shorthand is expanded once; the resulting clone address is kept
// exactly: an absolute path to a repository on this computer, or a Git URL (https, http, ssh, git, file, or
// user@host:path). One carrying a password or token, or a user name anywhere
// but SSH, is refused, and so is a `<transport>::` address, which can run a
// command.
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import * as Effect from "effect/Effect";
import { SourceInvalid } from "./service.ts";

const SCP = /^(?:[^@/:]+@)?([^/:@]+):(?!\/\/)(.+)$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: an address with one is refused
const CONTROL = /[\u0000-\u001f\u007f]/;

export const parseSource = (raw: string): Effect.Effect<string, SourceInvalid> => {
  const given = raw.trim();
  const source =
    given === "~"
      ? homedir()
      : given.startsWith("~/") || (process.platform === "win32" && given.startsWith("~\\"))
        ? join(homedir(), given.slice(2))
        : given;
  const refused = (reason: SourceInvalid["reason"]) => Effect.fail(new SourceInvalid({ reason }));
  if (source === "" || source.startsWith("-") || CONTROL.test(source)) return refused("unknown");
  if (isAbsolute(source)) return Effect.succeed(source);
  if (source.includes("::")) return refused("transport");
  if (SCP.test(source) && !source.includes("://")) return Effect.succeed(source);
  if (!URL.canParse(source)) return refused("unknown");
  const url = new URL(source);
  const scheme = url.protocol.slice(0, -1);
  if (!["https", "http", "ssh", "git", "file"].includes(scheme)) return refused("unknown");
  if (url.password !== "" || (url.username !== "" && scheme !== "ssh"))
    return refused("credentials");
  if (scheme !== "file" && url.hostname === "") return refused("unknown");
  return Effect.succeed(source);
};
