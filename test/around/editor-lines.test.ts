// How each editor is handed a file at a line and column, on each system, and
// how Windows says where an editor is: its App Paths entry, read whole.
import { describe, expect, test } from "vitest";
import { appPathOf, EDITORS, linuxArgs, macLaunch } from "../../src/around/editors.ts";

const editor = (id: string) => {
  const found = EDITORS.find((each) => each.id === id);
  if (found === undefined) throw new Error(`no editor ${id}`);
  return found;
};
const file = { path: "/w/src/a b.ts", line: 12, column: 3 };

describe("An editor at a line", () => {
  test("Linux: each editor's own way, a folder or a file with no line as it is", () => {
    expect(linuxArgs(editor("vscode"), file)).toEqual(["--goto", "/w/src/a b.ts:12:3"]);
    expect(linuxArgs(editor("idea"), file)).toEqual([
      "--line",
      "12",
      "--column",
      "3",
      "/w/src/a b.ts",
    ]);
    expect(linuxArgs(editor("zed"), file)).toEqual(["/w/src/a b.ts:12:3"]);
    expect(linuxArgs(editor("zed"), { path: "/w/src/a.ts", line: 4 })).toEqual(["/w/src/a.ts:4"]);
    expect(linuxArgs(editor("zed"), { path: "/w" })).toEqual(["/w"]);
  });

  test("macOS: through the system, a VS Code link, a JetBrains --line, Zed's own command, xed", () => {
    expect(macLaunch(editor("vscode"), "/Applications/Visual Studio Code.app", file)).toEqual({
      file: "open",
      args: ["vscode://file/w/src/a%20b.ts:12:3"],
    });
    expect(macLaunch(editor("idea"), "/Applications/IntelliJ IDEA.app", file)).toEqual({
      file: "open",
      args: [
        "-na",
        "/Applications/IntelliJ IDEA.app",
        "--args",
        "--line",
        "12",
        "--column",
        "3",
        "/w/src/a b.ts",
      ],
    });
    expect(macLaunch(editor("zed"), "/Applications/Zed.app", file)).toEqual({
      file: "/Applications/Zed.app/Contents/MacOS/cli",
      args: ["/w/src/a b.ts:12:3"],
    });
    expect(macLaunch(editor("xcode"), "/Applications/Xcode.app", file)).toEqual({
      file: "xed",
      args: ["--line", "12", "/w/src/a b.ts"],
    });
    expect(macLaunch(editor("xcode"), "/Applications/Xcode.app", { path: "/w" })).toEqual({
      file: "open",
      args: ["-a", "/Applications/Xcode.app", "/w"],
    });
  });
});

describe("Windows' App Paths", () => {
  test("names the program's path, quoted or not, and nothing for a key that isn't there", () => {
    expect(
      appPathOf(
        "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Code.exe\r\n    (Default)    REG_SZ    C:\\Users\\sam\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe\r\n",
      ),
    ).toBe("C:\\Users\\sam\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe");
    expect(
      appPathOf('    (Default)    REG_EXPAND_SZ    "C:\\Program Files\\Zed\\Zed.exe"\r\n'),
    ).toBe("C:\\Program Files\\Zed\\Zed.exe");
    expect(
      appPathOf("ERROR: The system was unable to find the specified registry key or value."),
    ).toBeNull();
  });
});
