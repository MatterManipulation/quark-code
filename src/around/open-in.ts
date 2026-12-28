// Finding the editors on this computer and opening a folder in one. Every
// program goes through `Programs`, and each launch goes through the system
// (`open` on macOS, the person's service manager on Linux), so the app never
// lives and dies with Code.
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, delimiter, join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { Caught } from "../domain/coded.ts";
import { Programs } from "../domain/programs.ts";
import { Desktop } from "./desktop.ts";
import {
  appPathOf,
  bundleIdOf,
  desktopCommand,
  EDITORS,
  type Editor,
  LEAST_SYSTEMD,
  linuxArgs,
  linuxLaunch,
  macLaunch,
  systemdRelease,
  type Target,
} from "./editors.ts";
import { AppUnavailable, OpenFailed, OpenUnavailable } from "./errors.ts";
import { localNameOf, tailnetNameOf } from "./remote-links.ts";
import type { Reached } from "./service.ts";

/** How long a look or a launch may take; past it, it is ended. */
const LOOK = "10 seconds";
/** How long discovered editors and SSH host name stay cached. */
const CACHE_TTL = "60 seconds";
/** Tailscale's own program in its Mac app, for a Mac with none on the PATH. */
const MAC_TAILSCALE = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
/** What of a launcher's words a failure keeps. */
const SAID = 2_000;

/** An editor found here: a macOS app bundle, a Linux command, or a Windows program. */
type Found =
  | { readonly editor: Editor; readonly app: string }
  | { readonly editor: Editor; readonly command: readonly string[] }
  | { readonly editor: Editor; readonly exe: string };

/** Where Windows keeps each program's App Paths key, the person's first. */
const APP_PATHS = [
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths",
  "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths",
];

const FILES: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "Finder",
  win32: "File Explorer",
};

export class OpenIn extends Context.Service<
  OpenIn,
  {
    /** The system's file manager, by its name. */
    readonly files: string;
    readonly editors: Effect.Effect<readonly Editor[]>;
    /** Opens a folder, or a file at a line, in the editor found now under `id`. */
    readonly open: (
      id: string,
      target: Target,
    ) => Effect.Effect<void, AppUnavailable | OpenUnavailable | OpenFailed>;
    /** Where an editor on another computer reaches this one over SSH, as T3
     * Code's server says it (`RemoteOpenTargets`): its tailnet name while
     * Tailscale runs, else its `.local` name, and the account Code runs as. */
    readonly reached: Effect.Effect<Reached | null>;
  }
>()("@matter/code/OpenIn") {
  static readonly layer = Layer.effect(
    OpenIn,
    Effect.gen(function* () {
      const programs = yield* Programs;
      const { platform, env, home, user, hostname } = yield* Desktop;

      /** Runs a program to its end within `LOOK`: what it printed and its
       * exit code, or none when it didn't start or end in time. */
      const output = (file: string, args: readonly string[]) =>
        Effect.scoped(
          Effect.gen(function* () {
            const ran = yield* programs.command(file, args, { cwd: home });
            const [out, said, ended] = yield* Effect.all(
              [
                Stream.mkString(Stream.decodeText(ran.stdout)),
                Stream.mkString(Stream.decodeText(ran.stderr)),
                ran.exited,
              ],
              { concurrency: 3 },
            );
            return { out, said, code: ended.kind === "exited" ? ended.code : null };
          }),
        ).pipe(Effect.timeoutOption(LOOK), Effect.orElseSucceed(Option.none));

      /** What a program printed when it ended well; empty otherwise. */
      const printed = (file: string, args: readonly string[]) =>
        Effect.map(output(file, args), (ran) =>
          Option.isSome(ran) && ran.value.code === 0 ? ran.value.out : "",
        );

      const text = (file: string) =>
        Effect.tryPromise({
          try: () => readFile(file, "utf8"),
          catch: (cause) => new Caught({ cause }),
        }).pipe(Effect.catch(() => Effect.succeed(null)));

      const bundleId = (app: string) =>
        Effect.gen(function* () {
          const plist = join(app, "Contents", "Info.plist");
          const xml = yield* text(plist);
          if (xml === null) return null;
          // A binary plist is read by the system's own tool.
          return (
            bundleIdOf(xml) ??
            ((yield* printed("plutil", [
              "-extract",
              "CFBundleIdentifier",
              "raw",
              "-o",
              "-",
              plist,
            ])).trim() ||
              null)
          );
        });

      /** Known places first, each checked to be the app it should; Spotlight finds the rest. */
      const macEditors = Effect.gen(function* () {
        const roots = [
          "/Applications",
          join(home, "Applications"),
          join(home, "Applications", "JetBrains Toolbox"),
        ];
        const known = EDITORS.flatMap((editor) =>
          (editor.mac?.apps ?? []).flatMap((app) => roots.map((root) => join(root, app))),
        ).filter((app) => existsSync(app));
        const ids = EDITORS.flatMap((editor) => editor.mac?.bundleIds ?? []);
        const spotted = (yield* printed("mdfind", [
          ids.map((id) => `kMDItemCFBundleIdentifier == '${id}'`).join(" || "),
        ]))
          .split("\n")
          .filter((line) => line.endsWith(".app"));
        const found: Found[] = [];
        for (const app of new Set([...known, ...spotted])) {
          const id = yield* bundleId(app);
          const editor = EDITORS.find((each) => id !== null && each.mac?.bundleIds.includes(id));
          if (editor && !found.some((each) => each.editor === editor)) found.push({ editor, app });
        }
        return found;
      });

      /** The session's data folders, first one first, as the desktop looks in them. */
      const dataDirs = [
        env.XDG_DATA_HOME ?? join(home, ".local", "share"),
        ...(env.XDG_DATA_DIRS ?? "/usr/local/share:/usr/share").split(":"),
        join(home, ".local", "share", "flatpak", "exports", "share"),
        "/var/lib/flatpak/exports/share",
        "/var/lib/snapd/desktop",
      ];

      /** On PATH first, then the desktop entries the session's data folders hold. */
      const linuxEditors = Effect.gen(function* () {
        const path = (env.PATH ?? "").split(delimiter).filter(Boolean);
        const entries = new Map<string, string>();
        for (const dir of dataDirs.map((each) => join(each, "applications")))
          for (const name of yield* Effect.tryPromise({
            try: () => readdir(dir),
            catch: (cause) => new Caught({ cause }),
          }).pipe(Effect.catch(() => Effect.succeed([] as string[]))))
            if (!entries.has(name)) entries.set(name, join(dir, name));
        const found: Found[] = [];
        for (const editor of EDITORS) {
          if (editor.linux === null) continue;
          const executable = editor.linux.executables
            .flatMap((name) => path.map((dir) => join(dir, name)))
            .find((file) => existsSync(file));
          const entry = editor.linux.desktopIds.map((id) => entries.get(id)).find(Boolean);
          const command =
            executable === undefined
              ? desktopCommand(entry === undefined ? "" : ((yield* text(entry)) ?? ""))
              : [executable];
          if (command !== null) found.push({ editor, command });
        }
        return found;
      });

      /** A place an installer puts a program, its environment folder read and
       * a `*` segment matched against the folders there: those that are. */
      const placesOf = (place: string) =>
        Effect.gen(function* () {
          const rooted = place.replace(/%([^%]+)%/g, (_, name: string) => env[name] ?? "\0");
          if (rooted.includes("\0")) return [];
          // A POSIX root keeps its leading slash; a Windows one its drive's root
          // (`C:\\`), which `join` would otherwise read as the drive's current folder.
          const drive = /^([A-Za-z]:)[\\/]/.exec(rooted)?.[1];
          let folders = [drive === undefined ? (rooted.startsWith("/") ? "/" : "") : `${drive}\\`];
          const rest = drive === undefined ? rooted : rooted.slice(drive.length + 1);
          for (const segment of rest.split(/[\\/]/).filter(Boolean)) {
            if (!segment.includes("*")) {
              folders = folders.map((folder) => (folder === "" ? segment : join(folder, segment)));
              continue;
            }
            const prefix = segment.slice(0, segment.indexOf("*"));
            const next: string[] = [];
            for (const folder of folders)
              for (const name of yield* Effect.tryPromise({
                try: () => readdir(folder),
                catch: (cause) => new Caught({ cause }),
              }).pipe(Effect.catch(() => Effect.succeed([] as string[]))))
                if (name.startsWith(prefix)) next.push(join(folder, name));
            folders = next;
          }
          return folders;
        });

      /** Windows: the program's App Paths entry first, then the folders its
       * installers use, each a file of the program's own name that is there. */
      const windowsEditors = Effect.gen(function* () {
        const found: Found[] = [];
        for (const editor of EDITORS) {
          if (editor.windows === null) continue;
          const { exe, places } = editor.windows;
          const registered: string[] = [];
          for (const key of APP_PATHS) {
            const path = appPathOf(yield* printed("reg", ["query", `${key}\\${exe}`, "/ve"]));
            if (path !== null) registered.push(path);
          }
          const installed = (yield* Effect.forEach(places, placesOf))
            .flat()
            .map((folder) => join(folder, exe));
          const program = [...registered, ...installed].find(
            (path) => basename(path).toLowerCase() === exe.toLowerCase() && existsSync(path),
          );
          if (program !== undefined) found.push({ editor, exe: program });
        }
        return found;
      });

      const foundUncached: Effect.Effect<readonly Found[]> =
        platform === "darwin"
          ? macEditors
          : platform === "linux"
            ? linuxEditors
            : platform === "win32"
              ? windowsEditors
              : Effect.succeed([]);
      const found = yield* Effect.cachedWithTTL(foundUncached, CACHE_TTL);
      const systemdVersion = yield* Effect.cached(
        Effect.map(printed("systemd-run", ["--version"]), systemdRelease),
      );

      /** What launches `target` with the app, through the system. */
      const launcher = (app: Found, target: Target) =>
        Effect.gen(function* () {
          if ("app" in app) return macLaunch(app.editor, app.app, target);
          // Every program Code starts ends with Code's run there: an editor must outlive it.
          if ("exe" in app)
            return yield* new OpenUnavailable({
              why: "On Windows Matter can't yet start an app that outlives Code: open the editor from the Start menu.",
            });
          const systemd = yield* systemdVersion;
          const launch = linuxLaunch(
            [...app.command, ...linuxArgs(app.editor, target)],
            env,
            systemd,
          );
          if (launch === null)
            return yield* new OpenUnavailable({
              why:
                systemd === 0
                  ? "Code opens apps through systemd-run, which isn't here."
                  : `Code opens apps through systemd-run, which needs systemd ${LEAST_SYSTEMD} or later; this one is ${systemd}.`,
            });
          return launch;
        });

      /** Tailscale's program, as Matter finds it (`tailscaleProgram`): by its
       * name on the PATH; on a Mac with none there, its app's own. */
      const tailscale = () => {
        const name = platform === "win32" ? "tailscale.exe" : "tailscale";
        const onPath = (env.PATH ?? "")
          .split(delimiter)
          .filter(Boolean)
          .map((dir) => join(dir, name))
          .find((file) => existsSync(file));
        return (
          onPath ?? (platform === "darwin" && existsSync(MAC_TAILSCALE) ? MAC_TAILSCALE : null)
        );
      };

      const reached = yield* Effect.cachedWithTTL(
        Effect.gen(function* () {
          const program = tailscale();
          const tailnet =
            program === null ? null : tailnetNameOf(yield* printed(program, ["status", "--json"]));
          const host = tailnet ?? localNameOf(hostname);
          return host === null ? null : { host, ...(user === "" ? {} : { user }) };
        }),
        CACHE_TTL,
      );

      return OpenIn.of({
        reached,
        files: FILES[platform] ?? "File manager",
        editors: Effect.map(found, (all) => all.map((each) => each.editor)),
        open: Effect.fn(function* (id, target) {
          const app = (yield* found).find((each) => each.editor.id === id);
          if (app === undefined)
            return yield* new AppUnavailable({
              app: EDITORS.find((each) => each.id === id)?.name ?? id,
            });
          const { file, args } = yield* launcher(app, target);
          const ran = yield* output(file, args);
          if (Option.isNone(ran))
            return yield* new OpenUnavailable({ why: `${file} didn't start or end in time.` });
          if (ran.value.code !== 0)
            return yield* new OpenFailed({
              app: app.editor.name,
              said: ran.value.said.trim().slice(0, SAID),
            });
        }),
      });
    }),
  );
}
