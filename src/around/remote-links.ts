// Links that open a folder or file of another computer in an editor on the
// person's own, over SSH, as T3 Code builds them (packages/contracts/src/
// editor.ts, `buildRemoteOpenUrl`, MIT, © T3 Tools Inc.): VS Code's family
// through Remote-SSH, Zed's own SSH link, and JetBrains Gateway. The window
// imports this file: no Node here.
import { EDITORS, type Editor } from "./editors.ts";

/** How an editor takes a link to another computer. */
type Link =
  | { readonly kind: "vscode"; readonly scheme: string }
  | { readonly kind: "zed" }
  | { readonly kind: "jetbrains"; readonly product: string };

/** The editors with such a link, by Code's ids, and each JetBrains IDE's
 * product code, as T3 lists them. Windsurf, Sublime Text, Android Studio
 * and Xcode have none T3 knows. */
const LINKS: Readonly<Record<string, Link>> = {
  vscode: { kind: "vscode", scheme: "vscode" },
  "vscode-insiders": { kind: "vscode", scheme: "vscode-insiders" },
  cursor: { kind: "vscode", scheme: "cursor" },
  zed: { kind: "zed" },
  idea: { kind: "jetbrains", product: "IU" },
  webstorm: { kind: "jetbrains", product: "WS" },
  pycharm: { kind: "jetbrains", product: "PY" },
  goland: { kind: "jetbrains", product: "GO" },
  rider: { kind: "jetbrains", product: "RD" },
  clion: { kind: "jetbrains", product: "CL" },
  rubymine: { kind: "jetbrains", product: "RM" },
  phpstorm: { kind: "jetbrains", product: "PS" },
};

/** Every editor a link opens, in the order Open in lists editors. */
export const LINKED_EDITORS: readonly Editor[] = EDITORS.filter((editor) => editor.id in LINKS);

/** The link that opens `path` of the computer at `host` in `editor`, on the
 * person's own computer; none for an editor without one. A file opens as a
 * file, a folder in a new window. */
export const remoteOpenUrl = (input: {
  readonly editor: string;
  readonly host: string;
  readonly user?: string | undefined;
  readonly path: string;
  readonly isFile?: boolean;
}): string | undefined => {
  const link = LINKS[input.editor];
  if (link === undefined) return undefined;
  if (link.kind === "jetbrains") {
    const params = new URLSearchParams({
      h: input.host,
      launchIde: "true",
      ideHint: link.product,
      projectHint: input.path.replaceAll("\\", "/"),
    });
    if (input.user !== undefined) params.set("u", input.user);
    return `jetbrains://gateway/ssh/environment?${params.toString()}`;
  }
  // A Windows path (`C:\...`) is `/C:/...` in a link.
  const posixPath = input.path.replaceAll("\\", "/");
  const rootedPath = posixPath.startsWith("/") ? posixPath : `/${posixPath}`;
  const encodedHost = encodeURIComponent(input.host);
  if (link.kind === "zed") {
    // Zed roots paths on the system drive, so the drive goes.
    const zedPath = /^[Cc]:[\\/]/.test(input.path) ? rootedPath.slice(3) : rootedPath;
    const encodedZedPath = zedPath.split("/").map(encodeURIComponent).join("/");
    // Zed reads this segment as an SSH address's user part: its `@` stays.
    const destination =
      input.user === undefined ? encodedHost : `${encodeURIComponent(input.user)}@${encodedHost}`;
    return `zed://ssh/${destination}${encodedZedPath}`;
  }
  const encodedPath = rootedPath.split("/").map(encodeURIComponent).join("/");
  const plain = input.user === undefined ? input.host : `${input.user}@${input.host}`;
  // Remote-SSH splits its address at "+": one with a "+" goes as its JSON, in hex.
  const destination = plain.includes("+")
    ? Array.from(
        new TextEncoder().encode(JSON.stringify({ hostName: input.host, user: input.user })),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("")
    : plain;
  // A file opens at its start; a folder in a new window, never in place of the last one.
  return `${link.scheme}://vscode-remote/ssh-remote+${encodeURIComponent(destination)}${encodedPath}${input.isFile ? ":1:1" : "?windowId=_blank"}`;
};

/** This computer's name on its tailnet, from what `tailscale status --json`
 * printed, without its final dot: none while Tailscale isn't running or
 * printed no name. T3's `magicDnsName`. */
export const tailnetNameOf = (printed: string): string | null => {
  try {
    const status = JSON.parse(printed) as {
      readonly BackendState?: unknown;
      readonly Self?: { readonly DNSName?: unknown } | null;
    };
    const name = status.Self?.DNSName;
    return status.BackendState === "Running" && typeof name === "string"
      ? name.trim().replace(/\.$/u, "") || null
      : null;
  } catch {
    return null;
  }
};

/** This computer's name on its local network: the first label of its host
 * name, under `.local`, as mDNS names it; none without one. */
export const localNameOf = (hostname: string): string | null => {
  const label = hostname.split(".")[0]?.trim();
  return label ? `${label}.local` : null;
};
