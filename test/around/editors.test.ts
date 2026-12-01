// The editors' table read as each system names an app, and a launch on
// Linux handed to the person's service manager.
import { describe, expect, test } from "vitest";
import {
  bundleIdOf,
  desktopCommand,
  linuxLaunch,
  systemdRelease,
} from "../../src/around/editors.ts";
import { pageOf } from "../../src/around/handlers.ts";

/** A folder whose name holds what systemd would otherwise expand. */
const ODD_PATH = ["/home/me/$HOME", "$", "{x}"].join("");

const LAUNCH = [
  "--user",
  "--collect",
  "--quiet",
  "--property=Type=exec",
  "--property=ExitType=cgroup",
];

describe("Open in on Linux", () => {
  test("hands the app to the person's service manager with the session's display", () => {
    expect(
      linuxLaunch(["/usr/bin/code", ODD_PATH], { DISPLAY: ":0", HOME: "/home/me" }, 255),
    ).toEqual({
      file: "systemd-run",
      args: [
        ...LAUNCH,
        "--expand-environment=no",
        "--setenv",
        "DISPLAY=:0",
        "--",
        "/usr/bin/code",
        ODD_PATH,
      ],
    });
    // Before 254 systemd-run can't be told to leave $ alone: each is doubled, which it reads as one.
    expect(linuxLaunch(["/usr/bin/code", "/home/me/$HOME"], {}, 252)?.args).toEqual([
      ...LAUNCH,
      "--",
      "/usr/bin/code",
      "/home/me/$$HOME",
    ]);
    // Too old to keep an app whose launcher exits, or not there: nothing is launched.
    expect(linuxLaunch(["/usr/bin/code"], {}, 249)).toBeNull();
    expect(linuxLaunch(["/usr/bin/code"], {}, 0)).toBeNull();
    expect(systemdRelease("systemd 255 (255.4-1ubuntu8.4)\n+PAM +AUDIT\n")).toBe(255);
    expect(systemdRelease("")).toBe(0);
  });

  test("knows an app by its bundle's identifier, and a desktop entry by its command", () => {
    expect(
      bundleIdOf(
        "<dict>\n\t<key>CFBundleIdentifier</key>\n\t<string>com.microsoft.VSCode</string>",
      ),
    ).toBe("com.microsoft.VSCode");
    expect(bundleIdOf("bplist00…")).toBeNull();
    expect(desktopCommand("[Desktop Entry]\nName=Zed\nExec=/opt/zed/bin/zed %U\n")).toEqual([
      "/opt/zed/bin/zed",
    ]);
    expect(
      desktopCommand('[Desktop Entry]\nExec="/opt/Sublime Text/sublime_text" --fwdargv0 "$@" %F\n'),
    ).toEqual(["/opt/Sublime Text/sublime_text", "--fwdargv0", "$@"]);
    expect(desktopCommand("[Desktop Entry]\nName=Nothing\n")).toBeNull();
  });
});

test("a host's page names the thread's branch once pushed, else the repository's", () => {
  expect(pageOf("https://github.com/team/notes", "github.com", null)).toBe(
    "https://github.com/team/notes",
  );
  expect(pageOf("https://github.com/team/notes", "github.com", "code/fix title")).toBe(
    "https://github.com/team/notes/tree/code/fix%20title",
  );
  expect(pageOf("https://bitbucket.org/space/api", "bitbucket.org", "code/x#1")).toBe(
    "https://bitbucket.org/space/api/src/code/x%231",
  );
});
