// The editors Open in knows, each found by the identity its system gives it:
// a bundle identifier on macOS, a desktop entry or a command on Linux, the
// program's file name on Windows (its App Paths entry, or a usual install
// folder, each checked to be there). One table, each system's way side by
// side, and how each takes a file at a line. Ported from old Code's
// `src/open-in.ts`, with a column.

/** How an editor is told the line and column to open a file at. */
export type LineStyle =
  /** A VS Code family editor: its link on macOS, `--goto path:line:column` elsewhere. */
  | { readonly kind: "goto"; readonly scheme: string }
  /** JetBrains IDEs: `--line N --column M path`. */
  | { readonly kind: "line-flag" }
  /** Zed and Sublime Text: `path:line:column`, through their own command. */
  | { readonly kind: "colon"; readonly macTool: string }
  /** Xcode: `xed --line N path`. */
  | { readonly kind: "xed" };

/** A folder, or a file at a line and column. */
export interface Target {
  readonly path: string;
  readonly line?: number | undefined;
  readonly column?: number | undefined;
}

export interface Editor {
  readonly id: string;
  readonly name: string;
  readonly line: LineStyle;
  readonly mac: { readonly bundleIds: readonly string[]; readonly apps: readonly string[] } | null;
  readonly linux: {
    readonly desktopIds: readonly string[];
    readonly executables: readonly string[];
  } | null;
  /** The program's file name, and the folders its installers put it in: each
   * under an environment folder (`%LOCALAPPDATA%`), `*` for a folder named by
   * its version. */
  readonly windows: { readonly exe: string; readonly places: readonly string[] } | null;
}

const vscodeFamily = (
  id: string,
  name: string,
  scheme: string,
  bundleIds: string[],
  linux: string[],
  windows: Editor["windows"],
): Editor => ({
  id,
  name,
  line: { kind: "goto", scheme },
  mac: { bundleIds, apps: [`${name}.app`] },
  linux: { desktopIds: linux.map((each) => `${each}.desktop`), executables: linux },
  windows,
});
const jetbrains = (
  id: string,
  name: string,
  bundleIds: string[],
  linux: string,
  folder: string,
): Editor => ({
  id,
  name,
  line: { kind: "line-flag" },
  mac: { bundleIds, apps: [`${name}.app`] },
  linux: { desktopIds: [`jetbrains-${linux}.desktop`], executables: [linux, `${linux}.sh`] },
  windows: {
    exe: `${linux}64.exe`,
    places: [`%ProgramFiles%/JetBrains/${folder}*/bin`, `%LOCALAPPDATA%/Programs/${folder}*/bin`],
  },
});

/** Every editor Code knows, in the order the menu lists those found. */
export const EDITORS: readonly Editor[] = [
  vscodeFamily("vscode", "Visual Studio Code", "vscode", ["com.microsoft.VSCode"], ["code"], {
    exe: "Code.exe",
    places: ["%LOCALAPPDATA%/Programs/Microsoft VS Code", "%ProgramFiles%/Microsoft VS Code"],
  }),
  vscodeFamily(
    "vscode-insiders",
    "Visual Studio Code - Insiders",
    "vscode-insiders",
    ["com.microsoft.VSCodeInsiders"],
    ["code-insiders"],
    {
      exe: "Code - Insiders.exe",
      places: [
        "%LOCALAPPDATA%/Programs/Microsoft VS Code Insiders",
        "%ProgramFiles%/Microsoft VS Code Insiders",
      ],
    },
  ),
  vscodeFamily("cursor", "Cursor", "cursor", ["com.todesktop.230313mzl4w4u92"], ["cursor"], {
    exe: "Cursor.exe",
    places: ["%LOCALAPPDATA%/Programs/cursor"],
  }),
  vscodeFamily("windsurf", "Windsurf", "windsurf", ["com.exafunction.windsurf"], ["windsurf"], {
    exe: "Windsurf.exe",
    places: ["%LOCALAPPDATA%/Programs/Windsurf"],
  }),
  {
    id: "zed",
    name: "Zed",
    line: { kind: "colon", macTool: "Contents/MacOS/cli" },
    mac: { bundleIds: ["dev.zed.Zed"], apps: ["Zed.app"] },
    linux: { desktopIds: ["dev.zed.Zed.desktop", "zed.desktop"], executables: ["zeditor", "zed"] },
    windows: { exe: "Zed.exe", places: ["%LOCALAPPDATA%/Programs/Zed"] },
  },
  {
    id: "sublime",
    name: "Sublime Text",
    line: { kind: "colon", macTool: "Contents/SharedSupport/bin/subl" },
    mac: { bundleIds: ["com.sublimetext.4", "com.sublimetext.3"], apps: ["Sublime Text.app"] },
    linux: { desktopIds: ["sublime_text.desktop"], executables: ["subl"] },
    windows: { exe: "sublime_text.exe", places: ["%ProgramFiles%/Sublime Text"] },
  },
  jetbrains(
    "idea",
    "IntelliJ IDEA",
    ["com.jetbrains.intellij", "com.jetbrains.intellij.ce"],
    "idea",
    "IntelliJ IDEA",
  ),
  jetbrains("webstorm", "WebStorm", ["com.jetbrains.WebStorm"], "webstorm", "WebStorm"),
  jetbrains(
    "pycharm",
    "PyCharm",
    ["com.jetbrains.pycharm", "com.jetbrains.pycharm.ce"],
    "pycharm",
    "PyCharm",
  ),
  jetbrains("goland", "GoLand", ["com.jetbrains.goland"], "goland", "GoLand"),
  jetbrains("rider", "Rider", ["com.jetbrains.rider"], "rider", "JetBrains Rider"),
  jetbrains("clion", "CLion", ["com.jetbrains.CLion"], "clion", "CLion"),
  jetbrains("rubymine", "RubyMine", ["com.jetbrains.rubymine"], "rubymine", "RubyMine"),
  jetbrains("phpstorm", "PhpStorm", ["com.jetbrains.PhpStorm"], "phpstorm", "PhpStorm"),
  {
    id: "android-studio",
    name: "Android Studio",
    line: { kind: "line-flag" },
    mac: { bundleIds: ["com.google.android.studio"], apps: ["Android Studio.app"] },
    linux: { desktopIds: ["android-studio.desktop"], executables: ["studio", "studio.sh"] },
    windows: { exe: "studio64.exe", places: ["%ProgramFiles%/Android/Android Studio/bin"] },
  },
  {
    id: "xcode",
    name: "Xcode",
    line: { kind: "xed" },
    mac: { bundleIds: ["com.apple.dt.Xcode"], apps: ["Xcode.app"] },
    linux: null,
    windows: null,
  },
];

/** A path's segments for a `file` link, each encoded. */
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** `target` as `path:line:column`, as far as it names them. */
const colonTarget = ({ path, line, column }: Target) =>
  line === undefined ? path : `${path}:${line}${column === undefined ? "" : `:${column}`}`;

/** What runs to open `target` with the macOS app at `app`: always a launch
 * the system owns. A folder, or a file with no line, opens as the app opens it. */
export function macLaunch(
  editor: Editor,
  app: string,
  target: Target,
): { readonly file: string; readonly args: readonly string[] } {
  const { path, line, column } = target;
  if (line === undefined) return { file: "open", args: ["-a", app, path] };
  switch (editor.line.kind) {
    case "goto":
      return {
        file: "open",
        args: [`${editor.line.scheme}://file${encodePath(path)}:${line}:${column ?? 1}`],
      };
    case "line-flag":
      // A JetBrains IDE given -n passes the file to the one already open.
      return {
        file: "open",
        args: [
          "-na",
          app,
          "--args",
          "--line",
          String(line),
          ...(column === undefined ? [] : ["--column", String(column)]),
          path,
        ],
      };
    case "colon":
      return { file: `${app}/${editor.line.macTool}`, args: [colonTarget(target)] };
    case "xed":
      return { file: "xed", args: ["--line", String(line), path] };
  }
}

/** The editor's own arguments, after its command, on Linux and Windows. */
export function linuxArgs(editor: Editor, target: Target): readonly string[] {
  const { path, line, column } = target;
  if (line === undefined) return [path];
  switch (editor.line.kind) {
    case "goto":
      return ["--goto", colonTarget(target)];
    case "line-flag":
      return [
        "--line",
        String(line),
        ...(column === undefined ? [] : ["--column", String(column)]),
        path,
      ];
    case "colon":
      return [colonTarget(target)];
    case "xed":
      return [path];
  }
}

/** The program a Windows App Paths key names (`reg query <key> /ve`), quoted
 * or not; null for a key that isn't there. */
export function appPathOf(out: string): string | null {
  const value = /\(Default\)\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(out)?.[1];
  if (!value) return null;
  return value.startsWith('"') ? value.slice(1, value.indexOf('"', 1)) : value;
}

/** The least systemd Code launches apps with: ExitType=cgroup came in 250. */
export const LEAST_SYSTEMD = 250;
/** From 254, systemd-run can leave a command's arguments as they are. */
const LITERAL_SYSTEMD = 254;

/** On Linux, a command run by the person's service manager rather than by
 * Code, with the session's display, so the app outlives Code as an app
 * should. Null where systemd is too old to launch one so. */
export function linuxLaunch(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  systemd: number,
): { readonly file: string; readonly args: readonly string[] } | null {
  if (systemd < LEAST_SYSTEMD) return null;
  const passed = ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]
    .filter((name) => env[name] !== undefined)
    .flatMap((name) => ["--setenv", `${name}=${env[name]}`]);
  // systemd expands $VAR and ${VAR} in a command's arguments: turned off
  // where it can be, else each $ doubled, which it reads back as one.
  const literal = systemd >= LITERAL_SYSTEMD;
  return {
    file: "systemd-run",
    args: [
      "--user",
      "--collect",
      "--quiet",
      // Answers once the app has started, and the app lives as long as
      // anything in its group, so an editor whose launcher starts it and
      // exits isn't ended with the launcher.
      "--property=Type=exec",
      "--property=ExitType=cgroup",
      ...(literal ? ["--expand-environment=no"] : []),
      ...passed,
      "--",
      ...(literal ? argv : argv.map((arg) => arg.replaceAll("$", () => "$$"))),
    ],
  };
}

/** `systemd-run --version`'s release, or 0 when it names none. */
export const systemdRelease = (out: string): number =>
  Number(/^systemd (\d+)/m.exec(out)?.[1] ?? 0);

/** An app bundle's identifier from its Info.plist as XML, or null for any other form. */
export const bundleIdOf = (plist: string): string | null =>
  /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? null;

/** A desktop entry's command, its field codes (%f, %U…) dropped, or null when it has none. */
export function desktopCommand(entry: string): string[] | null {
  const exec = /^Exec=(.*)$/m.exec(entry)?.[1];
  if (!exec) return null;
  const words: string[] = [];
  for (const match of exec.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)) {
    const word = match[1] !== undefined ? match[1].replace(/\\(.)/g, "$1") : (match[2] ?? "");
    if (!/^%[a-zA-Z]$/.test(word)) words.push(word);
  }
  return words.length > 0 ? words : null;
}
