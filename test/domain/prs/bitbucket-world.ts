// A made-up Bitbucket under the real lane, hosts and policy: pull requests
// that change as told, each request answered after `delay` and noted, and
// refused past `limit` of them in an hour, as Bitbucket's own does.
import { defineQuark } from "@matter/sdk/backend";
import { startQuark } from "@matter/testing";
import * as Clock from "effect/Clock";
import type * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { Credentials, Hosts } from "../../../src/domain/hosts/hosts.ts";
import { Http } from "../../../src/domain/hosts/http.ts";
import type { HostRepo } from "../../../src/domain/hosts/repo.ts";
import { Programs } from "../../../src/domain/programs.ts";
import { PrLane } from "../../../src/domain/prs/lane.ts";
import type { PrRef } from "../../../src/domain/prs/model.ts";

const repo: HostRepo = { host: "bitbucket.org", owner: "acme", name: "site" };
export const pr = (number: number): PrRef => ({ repo, number });

const API = "https://api.bitbucket.org/2.0";
const REPO = `${API}/repositories/acme/site`;
const HOUR_MS = 60 * 60_000;
const ada = { uuid: "{1}", display_name: "Ada" };
const grace = { uuid: "{2}", display_name: "Grace" };

export interface World {
  /** Requests answered or refused, when each was sent and what it asked. */
  readonly sent: { readonly at: number; readonly what: string; readonly refused: boolean }[];
  readonly count: (from: number, to?: number, what?: RegExp) => number;
  /** Someone changes pull request `number` on Bitbucket now. */
  readonly change: (number: number, to: Partial<Pull>, moved?: boolean) => Effect.Effect<void>;
  readonly pull: (number: number) => Pull;
  canWrite: boolean;
}
export interface Pull {
  readonly state: "OPEN" | "MERGED";
  readonly head: string;
  readonly updated: number;
  readonly comments: readonly string[];
  readonly checks: Readonly<Record<string, "INPROGRESS" | "SUCCESSFUL" | "FAILED">>;
  readonly tasks: number;
  readonly git: "clean" | "conflicts";
}

export const bitbucket = (
  options: { readonly delay?: Duration.Input; readonly limit?: number } = {},
) => {
  const pulls = new Map<number, Pull>();
  const sent: World["sent"] = [];
  const pull = (number: number): Pull =>
    pulls.get(number) ?? {
      state: "OPEN",
      head: `${number}`.padStart(12, "a"),
      updated: 0,
      comments: ["First"],
      checks: { build: "SUCCESSFUL" },
      tasks: 0,
      git: "clean",
    };
  const world: World = {
    sent,
    count: (from, to = Number.POSITIVE_INFINITY, what = /./) =>
      sent.filter((each) => each.at >= from && each.at < to && what.test(each.what)).length,
    change: (number, to, moved = true) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        pulls.set(number, { ...pull(number), ...(moved ? { updated: now } : {}), ...to });
      }),
    pull,
    canWrite: true,
  };
  const iso = (at: number) => new Date(at).toISOString();
  const answer = (method: string, url: string, body: string | undefined, now: number): unknown => {
    if (url === `${API}/user`) return ada;
    if (url.startsWith(`${API}/user/workspaces/`))
      return { values: [{ permission: world.canWrite ? "write" : "read" }] };
    if (url.startsWith(`${API}/workspaces/`)) return { user: grace };
    if (url.startsWith(`${REPO}/diffstat/`))
      return { values: [{ lines_added: 2, lines_removed: 1 }] };
    // The lane's light read: every pull request `q` names, in one answer.
    const named = /\/pullrequests\?.*&q=(.*)$/.exec(url)?.[1];
    if (named !== undefined)
      return {
        values: [...decodeURIComponent(named).matchAll(/id=(\d+)/g)].map(([, id]) => {
          const { state, updated } = pull(Number(id));
          return { id: Number(id), title: `#${id}`, state, draft: false, updated_on: iso(updated) };
        }),
      };
    const [, id, part = ""] = /\/pullrequests\/(\d+)\/?([^?]*)/.exec(url) ?? [];
    const number = Number(id);
    const it = pull(number);
    if (method === "POST" && part === "comments") {
      const said = (JSON.parse(body ?? "{}") as { content: { raw: string } }).content.raw;
      pulls.set(number, { ...it, updated: now, comments: [...it.comments, said] });
      return { id: it.comments.length + 1 };
    }
    // An edit, which moves no time of change.
    if (method === "PUT" && part.startsWith("comments/")) {
      const raw = (JSON.parse(body ?? "{}") as { content: { raw: string } }).content.raw;
      const edited = Number(part.slice("comments/".length)) - 1;
      const comments = it.comments.map((each, at) => (at === edited ? raw : each));
      pulls.set(number, { ...it, comments });
      return {};
    }
    if (part === "comments")
      return {
        values: it.comments.map((raw, at) => ({
          id: at + 1,
          user: grace,
          created_on: iso(0),
          deleted: false,
          pending: false,
          content: { raw },
          links: { html: { href: `https://bitbucket.org/acme/site/pull-requests/${id}#${at}` } },
        })),
      };
    if (part === "statuses")
      return {
        values: Object.entries(it.checks).map(([key, state]) => ({
          key,
          name: key,
          state,
          url: null,
        })),
      };
    if (part === "tasks")
      return { values: Array.from({ length: it.tasks }, () => ({ state: "UNRESOLVED" })) };
    if (part === "commits")
      return {
        values: [{ hash: it.head, message: it.head, date: iso(0), author: { raw: "Ada" } }],
      };
    if (part === "mergeability/checks")
      return { values: [{ type: "git_mergeability_check", reason: it.git }] };
    return {
      id: number,
      title: `#${id}`,
      description: "",
      state: it.state,
      draft: false,
      author: ada,
      source: { branch: { name: "topic" }, commit: { hash: it.head } },
      destination: { branch: { name: "main" }, commit: { hash: "bbbbbbbbbbbb" } },
      created_on: iso(0),
      updated_on: iso(it.updated),
      participants: [],
    };
  };
  const http = Layer.succeed(Http, {
    send: (request) =>
      Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis;
        const refused =
          sent.filter((each) => !each.refused && each.at > at - HOUR_MS).length >=
          (options.limit ?? Number.POSITIVE_INFINITY);
        const what = request.url.replace(REPO, "").replace(API, "").replace(/\?.*/, "");
        sent.push({ at, what: `${request.method} ${what}`, refused });
        // Answered as it stood halfway there and back.
        const half = Duration.millis(Duration.toMillis(options.delay ?? 0) / 2);
        yield* Effect.sleep(half);
        const said = refused
          ? "Rate limit for this resource has been exceeded"
          : JSON.stringify(
              answer(request.method, request.url, request.body, yield* Clock.currentTimeMillis),
            );
        yield* Effect.sleep(half);
        return { status: refused ? 429 : 200, headers: {}, text: said };
      }),
  });
  const layer = Layer.effectContext(
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const hosts = Hosts.layer.pipe(
        Layer.provide(http),
        Layer.provide(
          Layer.succeed(Credentials, {
            of: () =>
              Effect.succeed(
                Option.some({
                  kind: "basic" as const,
                  email: "ada@example.com",
                  token: Redacted.make("ATATT"),
                }),
              ),
          }),
        ),
        Layer.provide(
          Layer.succeed(Programs, { command: () => Effect.die("No program runs here") } as never),
        ),
      );
      let built!: Context.Context<PrLane | Hosts>;
      yield* startQuark(
        defineQuark({
          services: [],
          tools: [],
          uses: [],
          start: Effect.gen(function* () {
            built = yield* Layer.buildWithScope(Layer.provideMerge(PrLane.layer, hosts), scope);
            return [];
          }),
        }),
      );
      return built;
    }),
  );
  return { world, layer };
};
