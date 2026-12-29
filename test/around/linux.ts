// The Linux computer the Open in tests run on: which editors it has, and what
// was launched there.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { tempDir } from "../domain/testing.ts";
import type { Outside } from "../harness.ts";

/** A Linux computer: Zed on PATH, Sublime Text only as a desktop entry, and
 * systemd `release`, whose launches end with `code`. */
export const linux = (release = 255, code = 0) =>
  Effect.gen(function* () {
    const home = yield* tempDir;
    const bin = join(home, "bin");
    const apps = join(home, "share", "applications");
    mkdirSync(bin, { recursive: true });
    mkdirSync(apps, { recursive: true });
    writeFileSync(join(bin, "zed"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(
      join(apps, "sublime_text.desktop"),
      "[Desktop Entry]\nName=Sublime Text\nExec=/opt/sublime_text/sublime_text %F\n",
    );
    const launched: (readonly string[])[] = [];
    const outside: Outside = {
      desktop: {
        platform: "linux",
        env: {
          PATH: bin,
          XDG_DATA_HOME: join(home, "share"),
          XDG_DATA_DIRS: join(home, "none"),
          DISPLAY: ":1",
        },
        home,
        user: "me",
        hostname: "box.lan",
      },
      programs: (file, args) => {
        if (file !== "systemd-run") return undefined;
        if (args[0] === "--version")
          return {
            stdout: release === 0 ? "" : `systemd ${release} (test)\n`,
            code: release === 0 ? 1 : 0,
          };
        launched.push(args.slice(args.indexOf("--") + 1));
        return { stdout: "", code };
      },
    };
    return { outside, launched, zed: join(bin, "zed") };
  });
