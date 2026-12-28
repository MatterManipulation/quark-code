// Matter as a window of Code's reaches it in a test: live states the test
// sets, calls the test answers and records, a page that draws a gluon as its
// kind and id, and Matter's client where the window asks for one.
import type { FollowRef, GluonRef, MethodRef, SettingRef, StateRef } from "@matter/sdk";
import type { QuarkClient } from "@matter/sdk/window";
import {
  type TestPeerRequest,
  type TestWindowOptions,
  type TestWindowPort,
  testClient,
  testFailure,
  testGluons,
  testPeers,
  testWindowPort,
} from "@matter/testing";
import { act, type ReactNode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach } from "vitest";
import { drawerService } from "../../src/around/drawer-service.ts";
import { holdsService } from "../../src/around/holds-service.ts";
import { serversService } from "../../src/around/servers-service.ts";
import { openInService } from "../../src/around/service.ts";
import { filesService } from "../../src/files/service.ts";
import { gitService } from "../../src/git/service.ts";
import { gitToolsService } from "../../src/git/tools-service.ts";
import { guidesService } from "../../src/guides/service.ts";
import { threadListService } from "../../src/list/service.ts";
import { listService } from "../../src/prs/list-service.ts";
import { prService } from "../../src/prs/service.ts";
import { prToolsService } from "../../src/prs/tools-service.ts";
import { connectionsService, repositoriesService } from "../../src/repositories/service.ts";
import { reviewAgentService, reviewService } from "../../src/review/service.ts";
import { settings } from "../../src/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import { ClientContext } from "../../ui/client.ts";
import { listReads, prReads, threadReads } from "../../ui/kept-reads.ts";

// Each test starts with a new renderer and an empty query cache.
beforeEach(() => {
  for (const cache of [prReads, threadReads, listReads]) cache.clear();
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

// jsdom has no layout; the header's sizing rule is tested separately.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
// Nothing is laid out, so a file's lines are near at once; nothing else is.
globalThis.IntersectionObserver ??= class {
  constructor(private readonly hear: IntersectionObserverCallback) {}
  observe(target: Element) {
    if (!target.matches(".code-file")) return;
    const boundingClientRect = target.getBoundingClientRect();
    this.hear(
      [{ target, isIntersecting: true, boundingClientRect } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
  unobserve() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;

// biome-ignore lint/suspicious/noExplicitAny: refs across heterogeneous service schemas
type AnyStateRef = StateRef<any>;
// biome-ignore lint/suspicious/noExplicitAny: refs across heterogeneous service schemas
type AnyFollowRef = FollowRef<any, any, any>;
// biome-ignore lint/suspicious/noExplicitAny: refs across heterogeneous service schemas
type AnyMethodRef = MethodRef<any, any, any>;
// biome-ignore lint/suspicious/noExplicitAny: setting refs across heterogeneous value types
type AnySettingRef = SettingRef<any>;
type AnyLiveRef = AnyStateRef | AnyFollowRef | AnySettingRef;

const ALL_SERVICES: readonly object[] = [
  filesService,
  repositoriesService,
  connectionsService,
  threadListService,
  gitService,
  gitToolsService,
  prService,
  listService,
  prToolsService,
  openInService,
  drawerService,
  serversService,
  holdsService,
  threadsService,
  reviewService,
  reviewAgentService,
  guidesService,
];

const isRef = (value: unknown): value is { kind: string } =>
  typeof value === "object" && value !== null && "kind" in value;

const LIVE_REFS = new Map<string, AnyLiveRef[]>();
const METHOD_REFS: AnyMethodRef[] = [];
const SETTING_REFS: AnySettingRef[] = [];

const addLiveRef = (name: string, ref: AnyLiveRef) => {
  const list = LIVE_REFS.get(name) ?? [];
  list.push(ref);
  LIVE_REFS.set(name, list);
};

for (const service of ALL_SERVICES) {
  for (const value of Object.values(service)) {
    if (!isRef(value)) continue;
    if (value.kind === "state" || value.kind === "follow") {
      const ref = value as AnyStateRef | AnyFollowRef;
      addLiveRef(ref.member, ref);
    } else if (value.kind === "method") {
      METHOD_REFS.push(value as AnyMethodRef);
    }
  }
}
for (const value of Object.values(settings)) {
  if (isRef(value) && value.kind === "setting") {
    const ref = value as AnySettingRef;
    addLiveRef(ref.key, ref);
    SETTING_REFS.push(ref);
  }
}

/** Sets a live state, follow or setting on `port` by its member/setting name. */
export function setLive(port: TestWindowPort, member: string, value: unknown, input?: unknown) {
  const refs = LIVE_REFS.get(member);
  if (!refs) return;
  for (const ref of refs) {
    if (ref.kind === "follow" && input !== undefined) {
      port.set(ref as never, value as never, input as never);
    } else {
      port.set(ref as never, value as never);
    }
  }
}

/** Registers `handler` on every method of Code's services on `port`. */
export function onAllMethods(
  port: TestWindowPort,
  handler: (member: string, input: unknown, signal: AbortSignal, service: string) => unknown,
) {
  for (const ref of METHOD_REFS) {
    port.on(ref, (input, signal) => handler(ref.member, input, signal, ref.service) as never);
  }
}

/** Every live value the thread page waits for (`usePageArrived`), each
 * as it is with nothing in it: a test sets what its page shows over these. */
export const PAGE_STATES: Readonly<Record<string, unknown>> = {
  threads: [],
  deleted: [],
  readCache: { scope: 0, floor: 0, writes: {} },
  agents: {},
  settingUp: {},
  turns: {},
  repositories: [],
  syncRecords: {},
  connections: [],
  chosen: {},
  pullRequests: {},
  prStatuses: {},
  stillWaiting: [],
  watches: {},
  checked: {},
  holds: {},
  drawers: {},
  terminal: "unavailable",
  browser: "unavailable",
  diffLayout: "stacked",
  diffWrap: true,
  diffWhitespace: false,
  diffHideTests: false,
  diffColors: "red-green",
};

export type Answer = { ok: true; value?: unknown } | { ok: false; error: never };

const unwrap = (reply: Answer) => {
  if (!reply.ok) {
    const err = reply.error as unknown as {
      code?: string;
      message?: string;
      guidance?: string;
      detail?: Record<string, unknown>;
    };
    throw testFailure({
      code: err?.code ?? "FAILED",
      message: err?.message ?? "Failed",
      ...(err?.guidance !== undefined ? { guidance: err.guidance } : {}),
      ...(err?.detail !== undefined ? { detail: err.detail } : {}),
    });
  }
  return reply.value;
};

/** Code's backend as the window reaches it: live states the test sets, and
 * calls answered by `answer`, each recorded. */
export function backend(answer: (member: string, input: unknown) => Answer | Promise<Answer>) {
  const port = testWindowPort();
  // Code's repositories, which a thread's parts name its worktrees by,
  // and the repository each thread's header acts on, none chosen yet.
  for (const [member, value] of [
    ["repositories", []],
    ["deleted", []],
    ["readCache", { scope: 0, floor: 0, writes: {} }],
    ["chosen", {}],
    ["drawers", {}],
    ["localChanges", 0],
    ["prKind", "ready"],
    ["settingUp", {}],
    ["holds", {}],
    // The shown pull request's follow: none until a test shows one.
    ["live", null],
    // The pull request each membership has: none until a test keeps one.
    ["pullRequests", {}],
  ] as const) {
    setLive(port, member, value);
  }
  const calls: [string, unknown][] = [];
  onAllMethods(port, async (member, input) => {
    calls.push([member, input]);
    return unwrap(await answer(member, input));
  });
  for (const ref of SETTING_REFS) {
    port.on(ref, async (value) => {
      calls.push(["set", { key: ref.key, value }]);
      unwrap(await answer("set", { key: ref.key, value }));
    });
  }
  const set = (member: string, value: unknown) => act(async () => setLive(port, member, value));
  /** How many of the window's reads follow `member` now. */
  const listening = (member: string) =>
    (LIVE_REFS.get(member) ?? []).reduce((total, ref) => total + port.following(ref).length, 0);
  return {
    port,
    calls,
    /** Each state followed with an input, as the window asked for it. */
    get follows(): [string, unknown][] {
      return port.follows
        .filter((each) => each.input !== undefined)
        .map((each) => [each.member, each.input]);
    },
    set,
    listening,
  };
}

/** Matter's page drawing a gluon: here, its kind and id in a box; its
 * Gluons list watching nothing and finding nothing. */
const gluons = testGluons({
  Box: ({ gluon, fill }) => <output data-fill={fill}>{`${gluon.kind}:${gluon.id}`}</output>,
});

/** Draws `view` in a window bound to `port`, with `client` as Matter's
 * client, on its own computer where the person is, as Matter's window on its
 * own computer is (`here`: false for one the person isn't at), at `at` if
 * given; answers the element, where the window was asked to go and how to
 * take it away. `made` hears where it is asked to go before it has drawn. */
export async function drawn(
  port: TestWindowPort,
  view: () => ReactNode,
  client: Partial<QuarkClient> = {},
  here = true,
  {
    at,
    made,
  }: {
    at?: TestWindowOptions["at"];
    made?: (navigationRequests: readonly TestPeerRequest[]) => void;
  } = {},
) {
  const computer = testPeers([{ name: "here", port, here }]);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const View = view;
  const window = computer.window(
    gluons.wrap(
      <ClientContext.Provider value={testClient(client)}>
        <Suspense fallback={<p>Waiting</p>}>
          <View />
        </Suspense>
      </ClientContext.Provider>,
    ),
    at === undefined ? undefined : { at },
  );
  made?.(window.navigationRequests);
  await act(async () => root.render(window.element));
  return {
    element,
    /** Where the window was asked to go, in order. */
    navigationRequests: window.navigationRequests,
    /** Holds the window's computer away until the returned release. */
    away: () => computer.away("here"),
    gone: async () => {
      await act(async () => root.unmount());
      element.remove();
    },
  };
}

export const button = (element: HTMLElement, words: string) =>
  [...element.querySelectorAll("button")].find(
    (each) => each.textContent === words || each.getAttribute("aria-label") === words,
  );

export const ref = (kind: string, id: string): GluonRef => ({
  quark: { id: kind === "tab" ? "browser" : "terminal", installation: "i1", title: kind },
  kind,
  id,
  title: id,
});

/** The details card's one Git act, as the person reads it: its words, why
 * it is off (or `true`), what it does, whether it is under way; `press`
 * presses it. None where the card draws none. */
export const gitAct = (element: HTMLElement) => {
  const act = element.querySelector<HTMLButtonElement>('fieldset[aria-label="Git"] button');
  if (act === null) return undefined;
  const busy = act.getAttribute("aria-busy") === "true";
  const off = !busy && act.getAttribute("aria-disabled") === "true";
  const says = act.getAttribute("aria-description") ?? undefined;
  return {
    label: act.textContent ?? "",
    disabled: off ? (says ?? true) : false,
    detail: off ? undefined : says,
    busy,
    press: () => act.click(),
  };
};
