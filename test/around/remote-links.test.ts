// Links that open another computer's folder or file in an editor here, over
// SSH: T3 Code's cases for `buildRemoteOpenUrl` (apps/web/src/remoteOpen.test.ts,
// MIT, © T3 Tools Inc.), with Code's editor ids; and the names the thread's
// computer is reached by.
import { describe, expect, test } from "vitest";
import {
  LINKED_EDITORS,
  localNameOf,
  remoteOpenUrl,
  tailnetNameOf,
} from "../../src/around/remote-links.ts";

describe("A link to another computer's folder", () => {
  test("opens a folder in a new window of VS Code, in Zed, and in JetBrains Gateway", () => {
    const at = { host: "sol", path: "/work/project" };
    expect(remoteOpenUrl({ editor: "vscode", ...at })).toBe(
      "vscode://vscode-remote/ssh-remote+sol/work/project?windowId=_blank",
    );
    expect(remoteOpenUrl({ editor: "zed", ...at })).toBe("zed://ssh/sol/work/project");
    expect(remoteOpenUrl({ editor: "idea", ...at })).toBe(
      "jetbrains://gateway/ssh/environment?h=sol&launchIde=true&ideHint=IU&projectHint=%2Fwork%2Fproject",
    );
  });

  test("keeps the account in each editor's own place", () => {
    const at = { host: "server", user: "admin-user", path: "/work/project" };
    expect(remoteOpenUrl({ editor: "vscode", ...at })).toBe(
      "vscode://vscode-remote/ssh-remote+admin-user%40server/work/project?windowId=_blank",
    );
    expect(remoteOpenUrl({ editor: "zed", ...at })).toBe(
      "zed://ssh/admin-user@server/work/project",
    );
    expect(remoteOpenUrl({ editor: "idea", ...at })).toBe(
      "jetbrains://gateway/ssh/environment?h=server&launchIde=true&ideHint=IU&projectHint=%2Fwork%2Fproject&u=admin-user",
    );
  });

  test("adds a file's position only for VS Code's family", () => {
    const targets = [
      ["vscode", true, "vscode://vscode-remote/ssh-remote+sol/tmp/my%20file.md:1:1"],
      ["cursor", true, "cursor://vscode-remote/ssh-remote+sol/tmp/my%20file.md:1:1"],
      ["vscode", false, "vscode://vscode-remote/ssh-remote+sol/tmp/my%20file.md?windowId=_blank"],
      [
        "vscode",
        undefined,
        "vscode://vscode-remote/ssh-remote+sol/tmp/my%20file.md?windowId=_blank",
      ],
      ["zed", true, "zed://ssh/sol/tmp/my%20file.md"],
      [
        "pycharm",
        true,
        "jetbrains://gateway/ssh/environment?h=sol&launchIde=true&ideHint=PY&projectHint=%2Ftmp%2Fmy+file.md",
      ],
    ] as const;
    for (const [editor, isFile, expected] of targets)
      expect(
        remoteOpenUrl({
          editor,
          host: "sol",
          path: "/tmp/my file.md",
          ...(isFile === undefined ? {} : { isFile }),
        }),
        `${editor}, isFile=${isFile}`,
      ).toBe(expected);
  });

  test("writes an address with a + as Remote-SSH's hex JSON", () => {
    const hex = Array.from(
      new TextEncoder().encode(JSON.stringify({ hostName: "box+1", user: "me" })),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    expect(remoteOpenUrl({ editor: "vscode", host: "box+1", user: "me", path: "/w" })).toBe(
      `vscode://vscode-remote/ssh-remote+${hex}/w?windowId=_blank`,
    );
  });

  test("roots a Windows path, without its drive in Zed's", () => {
    expect(remoteOpenUrl({ editor: "vscode", host: "pc", path: "C:\\work\\app" })).toBe(
      "vscode://vscode-remote/ssh-remote+pc/C%3A/work/app?windowId=_blank",
    );
    expect(remoteOpenUrl({ editor: "zed", host: "pc", path: "C:\\work\\app" })).toBe(
      "zed://ssh/pc/work/app",
    );
  });

  test("has none for an editor without a link", () => {
    expect(remoteOpenUrl({ editor: "sublime", host: "sol", path: "/w" })).toBeUndefined();
    expect(remoteOpenUrl({ editor: "xcode", host: "sol", path: "/w" })).toBeUndefined();
    expect(LINKED_EDITORS.map((editor) => editor.id)).toEqual([
      "vscode",
      "vscode-insiders",
      "cursor",
      "zed",
      "idea",
      "webstorm",
      "pycharm",
      "goland",
      "rider",
      "clion",
      "rubymine",
      "phpstorm",
    ]);
  });
});

describe("Where the thread's computer is reached", () => {
  test("its tailnet name while Tailscale runs, without the final dot", () => {
    const status = (state: string, name?: string) =>
      JSON.stringify({ BackendState: state, Self: name === undefined ? null : { DNSName: name } });
    expect(tailnetNameOf(status("Running", "spark-f2d3.tail1234.ts.net."))).toBe(
      "spark-f2d3.tail1234.ts.net",
    );
    expect(tailnetNameOf(status("Stopped", "spark-f2d3.tail1234.ts.net."))).toBeNull();
    expect(tailnetNameOf(status("Running"))).toBeNull();
    expect(tailnetNameOf("not its status")).toBeNull();
  });

  test("else its host name's first label under .local", () => {
    expect(localNameOf("spark.lan")).toBe("spark.local");
    expect(localNameOf("spark")).toBe("spark.local");
    expect(localNameOf("")).toBeNull();
  });
});
