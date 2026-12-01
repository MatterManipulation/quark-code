// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import {
  bitbucketScopes,
  bitbucketTokenNeeds,
  connectionNeeds,
  GH_DEVICE_PAGE,
  permissionList,
} from "../../src/domain/hosts/connection-needs.ts";
import { HostRefused, TokenPermissions } from "../../src/domain/hosts/failures.ts";
import { GhSignInFailed } from "../../src/domain/hosts/gh-cli.ts";
import type { GhSignIn } from "../../src/repositories/service.ts";
import type { Connection } from "../../src/stored/repositories.ts";
import ui from "../../ui/index.tsx";
import { Connections } from "../../ui/repositories/Connections.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const gone of cleanup.splice(0)) await gone();
});
const press = async (element: HTMLElement | undefined) => {
  if (!element) throw new Error("No control");
  await act(async () => element.click());
};

async function show(
  connections: readonly Connection[] = [],
  tokensToDelete: readonly { connection: string; failed: boolean }[] = [],
  answer: Parameters<typeof backend>[0] = () => ({ ok: true }),
  ghSignIn: GhSignIn = { _tag: "idle" },
  lacking: Record<string, string> = {},
) {
  const source = backend(answer);
  await source.set("connections", connections);
  await source.set("checking", []);
  await source.set("lacking", lacking);
  await source.set("tokensToDelete", tokensToDelete);
  await source.set("ghSignIn", ghSignIn);
  const opened: string[] = [];
  const view = await drawn(source.port, () => <Connections />, {
    openExternal: async (url) => {
      opened.push(url);
    },
  });
  cleanup.push(view.gone);
  const row = (host: string) =>
    [...view.element.querySelectorAll<HTMLElement>("[aria-labelledby]")].find(
      (row) =>
        document.getElementById(row.getAttribute("aria-labelledby") ?? "")?.textContent === host,
    );
  return { ...source, ...view, opened, row };
}

test("connections stay quiet until What it needs is opened, then show the list and creation link", async () => {
  const view = await show();
  expect(view.element.textContent).not.toContain("read:user:bitbucket");
  const row = view.row("Bitbucket");
  if (!row) throw new Error("No host");
  await press(button(row, "What it needs"));
  expect(row.textContent).toContain(permissionList(connectionNeeds["bitbucket-token"]));
  expect(row.textContent).toContain("Create API token with scopes");
  await press(button(row, "Create an API token"));
  expect(view.opened).toEqual([connectionNeeds["bitbucket-token"].source.url]);
  expect(view.calls).toEqual([]);
});

test("a signed-in token refused a read for a scope says which, beside Replace token", async () => {
  const view = await show(
    [
      {
        id: "c00000000001",
        authentication: { _tag: "bitbucket", email: "test@example.invalid" },
        account: { _tag: "verified", id: "{acc}", title: "Pat" },
      } as Connection,
    ],
    [],
    () => ({ ok: true }),
    { _tag: "idle" },
    { "bitbucket.org": bitbucketScopes },
  );
  const row = view.row("Bitbucket");
  if (!row) throw new Error("No host");
  expect(row.textContent).toContain("Signed in as Pat");
  expect(row.textContent).toContain(bitbucketTokenNeeds);
  expect(button(row, "Replace token")).toBeDefined();
});

test("a signed-in Bitbucket account can open the token card before any call is refused", async () => {
  const view = await show([
    {
      id: "c00000000001",
      authentication: { _tag: "bitbucket", email: "test@example.invalid" },
      account: { _tag: "verified", id: "{acc}", title: "Pat" },
    } as Connection,
  ]);
  const row = view.row("Bitbucket");
  if (!row) throw new Error("No host");
  expect(row.textContent).toContain("Signed in as Pat");
  await press(button(row, "Replace token"));
  expect(view.calls).toContainEqual(["connect", { way: "bitbucket-token" }]);
});

test("the GitHub CLI way explains its required scopes and opens its sign-in help", async () => {
  const view = await show([
    {
      id: "c00000000001",
      authentication: { _tag: "github", credential: "gh" },
      account: { _tag: "unverified" },
    } as Connection,
  ]);
  const row = view.row("GitHub");
  if (!row) throw new Error("No host");
  await press(button(row, "What it needs"));
  expect(row.textContent).toContain("repo, read:org, gist");
  expect(row.textContent).toContain("Code shows a code");
  await press(button(row, "GitHub CLI sign-in help"));
  expect(view.opened).toEqual([connectionNeeds["github-gh"].source.url]);
});

for (const [title, way, authentication, refusal] of [
  [
    "Bitbucket",
    "bitbucket-token",
    { _tag: "bitbucket", email: "test@example.invalid" },
    new HostRefused({
      host: "bitbucket.org",
      status: 403,
      said: "Your credentials lack one or more required privilege scopes.",
    }),
  ],
  [
    "GitHub",
    "github-token",
    { _tag: "github", credential: "token" },
    // A token kept before Code refused one without repo at connect.
    new TokenPermissions({ host: "github.com", via: "token" }),
  ],
] as const) {
  test(`${title}'s failed check shows its words beside the replacement and check actions`, async () => {
    const view = await show([
      {
        id: "c00000000001",
        authentication,
        account: {
          _tag: "failed",
          failure: {
            code: refusal.code,
            reason: refusal.message,
            guidance: refusal.guidance,
            at: 1,
          },
        },
      } as Connection,
    ]);
    const row = view.row(title);
    if (!row) throw new Error("No host");
    expect(row.querySelector("[role=alert]")?.textContent).toBe(
      refusal.guidance === undefined
        ? refusal.message
        : `${refusal.message.replace(/\.$/, "")}. ${refusal.guidance}`,
    );
    await press(button(row, connectionNeeds[way].source.label));
    expect(view.opened).toEqual([connectionNeeds[way].source.url]);
    await press(button(row, "Replace token"));
    await press(button(row, "Check again"));
    expect(view.calls).toEqual([
      ["connect", { way }],
      ["checkAgain", { id: "c00000000001" }],
    ]);
  });
}

test("a token Matter couldn't delete is told under Connections; one still being deleted isn't", async () => {
  const deleting = await show([], [{ connection: "c00000000002", failed: false }]);
  expect(deleting.element.querySelector("[role=alert]")).toBeNull();
  const failed = await show([], [{ connection: "c00000000002", failed: true }]);
  expect(failed.element.querySelector("[role=alert]")?.textContent).toBe(
    "Matter couldn't delete a token Code no longer uses. Code tries again when it starts.",
  );
});

test("the GitHub CLI's sign-in that didn't finish says why, and offers the token beside it", async () => {
  const failed = new GhSignInFailed({ reason: "expired" });
  const view = await show([], [], (member, input) =>
    member === "connect" && (input as { way: string }).way === "github-gh"
      ? ({
          ok: false,
          error: { code: failed.code, message: failed.message, guidance: failed.guidance },
        } as never)
      : { ok: true, value: { id: "c00000000001", account: "octocat" } },
  );
  const row = view.row("GitHub");
  if (!row) throw new Error("No host");
  await press(
    row.querySelector<HTMLElement>('button[aria-label="How Code signs in to GitHub"]') ?? undefined,
  );
  await press(
    [...row.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
      option.textContent?.includes("GitHub CLI"),
    ),
  );
  expect(row.querySelector("[role=alert]")?.textContent).toBe(
    `${failed.message.replace(/\.$/, "")}. ${failed.guidance}`,
  );
  await press(button(row, "Use a token"));
  expect(view.calls).toEqual([
    ["connect", { way: "github-gh" }],
    ["connect", { way: "github-token" }],
  ]);
  expect(row.querySelector("[role=alert]")).toBeNull();
});

test("the GitHub CLI signing in shows its code large in GitHub's row, copies it and opens GitHub, and cancels", async () => {
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void written.push(text) },
  });
  const view = await show([], [], () => ({ ok: true }), { _tag: "waiting", code: "WXYZ-2468" });
  const row = view.row("GitHub");
  if (!row) throw new Error("No host");
  // Read whole by a screen reader, drawn a character to a cell.
  expect(row.querySelector(".code-read-only")?.textContent).toBe("WXYZ-2468");
  expect(row.textContent).toContain("sign in the GitHub CLI on this computer");
  // The menu says what runs, and waits for it.
  const menu = row.querySelector<HTMLButtonElement>(
    'button[aria-label="How Code signs in to GitHub"]',
  );
  expect(menu?.textContent).toContain("GitHub CLI");
  expect(menu?.disabled).toBe(true);
  await press(button(row, "Copy code and open GitHub"));
  expect(written).toEqual(["WXYZ-2468"]);
  expect(view.opened).toEqual([GH_DEVICE_PAGE]);
  await press(button(row, "Cancel"));
  expect(view.calls).toEqual([["cancelSignIn", undefined]]);
  // Bitbucket's row knows nothing of it.
  expect(view.row("Bitbucket")?.textContent).not.toContain("3BAA");
});

test("the GitHub CLI's sign-in that ended without one says why in GitHub's row, with the token beside it", async () => {
  const failed = new GhSignInFailed({ reason: "declined" });
  const view = await show([], [], () => ({ ok: true }), {
    _tag: "failed",
    failure: { code: failed.code, reason: failed.message, guidance: failed.guidance ?? "", at: 1 },
  });
  const row = view.row("GitHub");
  if (!row) throw new Error("No host");
  expect(row.querySelector("[role=alert]")?.textContent).toBe(
    `${failed.message.replace(/\.$/, "")}. ${failed.guidance}`,
  );
  expect(row.querySelector(".code-read-only")).toBeNull();
  await press(button(row, "Use a token"));
  expect(view.calls).toEqual([["connect", { way: "github-token" }]]);
});

test("Code's Connections settings lists both hosts and opens their connection help", async () => {
  const source = backend(() => ({ ok: true }));
  await source.set("connections", []);
  await source.set("checking", []);
  await source.set("lacking", {});
  await source.set("tokensToDelete", []);
  await source.set("ghSignIn", { _tag: "idle" });
  const Settings = ui.settingsPages?.connections;
  if (!Settings) throw new Error("Code has no Connections settings page");
  const opened: string[] = [];
  const view = await drawn(source.port, () => (
    <Settings client={{ openExternal: async (url: string) => void opened.push(url) } as never} />
  ));
  cleanup.push(view.gone);
  expect(view.element.querySelector('[aria-label="How Code signs in to GitHub"]')).not.toBeNull();
  expect(
    view.element.querySelector('[aria-label="How Code signs in to Bitbucket"]'),
  ).not.toBeNull();
  await press(button(view.element, "What it needs"));
  await press(button(view.element, "Create a classic token"));
  expect(opened).toEqual([connectionNeeds["github-token"].source.url]);
  expect(source.calls).toEqual([]);
});
