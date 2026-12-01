// @vitest-environment jsdom
import { act } from "react";
import { expect, test } from "vitest";
import type { PrList } from "../../src/prs/list-service.ts";
import { PullsPlace } from "../../ui/pulls/PullsPlace.tsx";
import { backend, button, drawn, PAGE_STATES } from "../thread/window-testing.tsx";

const page: PrList = {
  hosts: [
    {
      host: "github.com",
      list: { authored: [], reviewRequested: [], failures: [], capped: false, more: true },
      failure: null,
      readAt: 1,
    },
  ],
};

test("a kept page waits for a live answer to enable Load more", async () => {
  const setup = async (list: PrList | null) => {
    const host = backend(() => ({ ok: true }));
    for (const [member, value] of Object.entries(PAGE_STATES)) await host.set(member, value);
    await host.set("list", list);
    await host.set("connections", [
      {
        id: "cconnection1",
        authentication: { _tag: "github", credential: "gh" },
        account: { _tag: "verified", id: "1", title: "Tester" },
      },
    ]);
    const window = await drawn(host.port, () => <PullsPlace params={{}} client={{} as never} />);
    return { ...host, ...window };
  };
  const first = await setup(page);
  const label = "Load more pull requests";
  try {
    expect(button(first.element, label)?.disabled).toBe(false);
  } finally {
    await first.gone();
  }

  const reopened = await setup(null);
  try {
    expect(button(reopened.element, label)?.disabled).toBe(true);
    await act(async () => button(reopened.element, label)?.click());
    expect(reopened.calls.some(([member]) => member === "more")).toBe(false);
    await reopened.set("list", page);
    expect(button(reopened.element, label)?.disabled).toBe(false);
    await act(async () => button(reopened.element, label)?.click());
    expect(reopened.calls.some(([member]) => member === "more")).toBe(true);
    await reopened.set("list", null);
    await reopened.set("readCache", { scope: 1, floor: 0, writes: {} });
    expect(button(reopened.element, label)).toBeUndefined();
  } finally {
    await reopened.gone();
  }
});
