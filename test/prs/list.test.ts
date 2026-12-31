// The Pull requests page's list as Code serves it: the window's list while
// shown, its Refresh, and an agent's `list_pull_requests`, read through the
// one pull request lane from the hosts' recorded answers. GitHub's are the
// test account's real searches (two private repositories, recorded
// 2026-11-18); Bitbucket's are atlassian/aui's real list answers, read as
// one of its reviewers.

import { appendFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { FIELDS, predicatesOf } from "../../src/domain/hosts/bitbucket-list.ts";
import { listService, type PrList } from "../../src/prs/list-service.ts";
import { connectionsService, repositoriesService } from "../../src/repositories/service.ts";
import { fixture, type Recorded } from "../domain/testing.ts";
import {
  BITBUCKET_PULLS,
  BITBUCKET_SOURCE,
  withBitbucket,
  withGitHub,
} from "../git/git-testing.ts";
import { cloned } from "../threads-testing.ts";
import { eventually } from "./prs-testing.ts";

const ME = "pat-example";
const SOURCE = `https://github.com/${ME}/review-sandbox`;
const SEARCH = "POST https://api.github.com/graphql#PullRequestSearch";
const AUTHORED = `is:pr is:open author:${ME} sort:updated-desc`;
const REVIEWING = `is:pr is:open review-requested:${ME} sort:updated-desc`;

const gitHubAnswers = () => ({
  "https://api.github.com/user": {
    body: JSON.stringify({ login: ME, id: 1000001, type: "User" }),
  },
  [`${SEARCH} ${AUTHORED}`]: "github/search-authored.json",
  [`${SEARCH} ${REVIEWING}`]: "github/search-review-requested.json",
  // The merge readiness sort reads the rows' sizes, as T3 does.
  "POST https://api.github.com/graphql#PullRequestStats": "github/stats-with-missing.json",
});

const scope = { state: "open", involvement: "all", query: "", filters: {} } as const;

/** Code with the first test repository alone, GitHub connected as the
 * test account, its requests answered from `answers` as they change. */
const withOurs = (answers: Record<string, unknown> = gitHubAnswers()) =>
  Effect.gen(function* () {
    const recorded = answers as ReturnType<typeof gitHubAnswers>;
    // A token typed where Code asks for one: another sign-in than gh's.
    const typed: Readonly<Record<string, string>> = {
      "Personal access token": "ghp_another",
      "Atlassian account email": "sam@example.com",
      "Atlassian API token": "ATATT",
    };
    const person = {
      answer: (asked: { readonly input?: { readonly label?: string } }) => {
        const value = typed[asked.input?.label ?? ""];
        return value === undefined
          ? ("confirmed" as const)
          : ({ decision: "confirmed", inputValue: value } as const);
      },
    };
    const code = yield* withGitHub({ answers: recorded }, person, recorded, true, SOURCE);
    const searches = () =>
      code.sent.filter((each) =>
        ((each.body as { query?: string } | undefined)?.query ?? "").startsWith(
          "query PullRequestSearch",
        ),
      ).length;
    return { ...code, searches };
  });

describe("The Pull requests page's list on GitHub", () => {
  it.effect("is two searches across the host, Code's repositories' rows alone", () =>
    Effect.gen(function* () {
      const { quark, searches } = yield* withOurs();
      const answer = yield* quark.call(listService.listPullRequests, {});
      assert.strictEqual(searches(), 2);
      const { authored, reviewRequested } = answer.untrusted;
      // The second repository's #2 isn't Code's: it is left out.
      assert.lengthOf(authored, 10);
      assert.isTrue(authored.every((row) => row.url.startsWith(`${SOURCE}/pull/`)));
      assert.lengthOf(reviewRequested, 0);
      // Merge readiness: the two whose checks pass first, the newest first.
      assert.deepStrictEqual(
        authored.slice(0, 2).map((row) => row.url),
        [`${SOURCE}/pull/11`, `${SOURCE}/pull/3`],
      );
      // Its size as GitHub's stats answer says it, which merge readiness reads.
      const { additions: _added, deletions: _removed, ...third } = authored[2] ?? { url: "" };
      assert.deepStrictEqual(third, {
        url: `${SOURCE}/pull/8`,
        title: "Greet people by name",
        author: ME,
        state: "open",
        draft: false,
        mergeability: "mergeable",
        review: null,
        checks: "failing",
        labels: ["bug", "documentation", "enhancement"],
        head: "code/add-a-file-docs-notes-md",
        base: "main",
        updatedAt: "2026-11-18T01:46:21Z",
      });
      assert.isNull(answer.next);
      assert.deepStrictEqual(
        answer.hosts.map((each) => [each.host, each.failure]),
        [["github.com", null]],
      );
    }),
  );

  it.effect("answers an agent's read within its 30 s as held, and reads again after", () =>
    Effect.gen(function* () {
      const { quark, searches } = yield* withOurs();
      const first = yield* quark.call(listService.listPullRequests, {});
      yield* TestClock.adjust("20 seconds");
      const again = yield* quark.call(listService.listPullRequests, {});
      assert.strictEqual(searches(), 2);
      assert.deepStrictEqual(again.hosts, first.hosts);
      yield* TestClock.adjust("11 seconds");
      yield* quark.call(listService.listPullRequests, {});
      assert.strictEqual(searches(), 4);
    }),
  );

  it.effect("searches one group for one involvement, with the typed qualifiers", () =>
    Effect.gen(function* () {
      const labelled = `is:pr is:open author:${ME} label:"bug" sort:updated-desc`;
      const answers = {
        ...gitHubAnswers(),
        [`${SEARCH} ${labelled}`]: "github/search-authored.json",
      };
      const { quark, sent } = yield* withOurs(answers);
      const answer = yield* quark.call(listService.listPullRequests, {
        involvement: "authored",
        query: "label:bug",
        sort: "updated",
      });
      const asked = sent.flatMap((each) => {
        const q = (each.body as { variables?: { q?: unknown } } | undefined)?.variables?.q;
        return typeof q === "string" ? [q] : [];
      });
      assert.deepStrictEqual(asked, [labelled]);
      // GitHub's answer is checked again: only rows labelled bug stay.
      assert.deepStrictEqual(
        answer.untrusted.authored.map((row) => row.url.split("/").at(-1)),
        ["8", "7", "4"],
      );
    }),
  );

  it.effect("keeps a shown list read every 30 s, Refresh reading now, until it closes", () =>
    Effect.gen(function* () {
      const { quark, searches } = yield* withOurs();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const list = yield* quark.follow(listService.list, scope);
          const shown = yield* list.until((value) => value?.hosts[0]?.list != null);
          assert.lengthOf(shown?.hosts[0]?.list?.authored ?? [], 10);
          assert.isNull(shown?.hosts[0]?.failure ?? null);
          const read = searches();
          yield* TestClock.adjust("20 seconds");
          assert.strictEqual(searches(), read);
          yield* TestClock.adjust("15 seconds");
          yield* list.until(() => searches() > read);
          const paced = searches();
          // The person's Refresh reads now, within the pace.
          yield* quark.call(listService.refresh, scope);
          assert.strictEqual(searches(), paced + 2);
        }),
      );
      const after = searches();
      yield* TestClock.adjust("3 minutes");
      assert.strictEqual(searches(), after);
    }),
  );

  it.effect("keeps each row a new order moves, and sends the one that changed", () =>
    Effect.gen(function* () {
      const answers: Record<string, unknown> = gitHubAnswers();
      const { quark } = yield* withOurs(answers);
      const list = yield* quark.follow(listService.list, scope);
      const before = yield* list.until((value) => value?.hosts[0]?.list != null);
      const rows = before?.hosts[0]?.list?.authored ?? [];
      const read = JSON.parse(fixture("github/search-authored.json"));
      const last = read.data.search.nodes.pop();
      read.data.search.nodes.unshift({ ...last, title: "Moved up" });
      answers[`${SEARCH} ${AUTHORED}`] = { body: JSON.stringify(read) };
      yield* quark.call(listService.refresh, scope);
      const after = yield* list.until(
        (value) => value?.hosts[0]?.list?.authored[0]?.title === "Moved up",
      );
      const now = after?.hosts[0]?.list?.authored ?? [];
      assert.lengthOf(now, rows.length);
      assert.isTrue(now.slice(1).every((row, index) => row === rows[index]));
    }),
  );

  it.effect("says a host it couldn't read, and keeps the rows it read last", () =>
    Effect.gen(function* () {
      const answers: Record<string, unknown> = gitHubAnswers();
      const { quark } = yield* withOurs(answers);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const list = yield* quark.follow(listService.list, scope);
          yield* list.until((value) => value?.hosts[0]?.list != null);
          Object.assign(answers, {
            [`${SEARCH} ${AUTHORED}`]: {
              body: JSON.stringify({ errors: [{ message: "Something went wrong" }] }),
            },
          });
          yield* quark.call(listService.refresh, scope);
          const stale = yield* list.until((value) => value?.hosts[0]?.failure != null);
          assert.strictEqual(stale?.hosts[0]?.failure?.code, "HOST_REFUSED");
          assert.lengthOf(stale?.hosts[0]?.list?.authored ?? [], 10);
        }),
      );
      // An agent's read past the list's pace says why, with no rows to act on.
      yield* TestClock.adjust("31 seconds");
      const answer = yield* quark.call(listService.listPullRequests, {});
      assert.strictEqual(answer.hosts[0]?.failure?.code, "HOST_REFUSED");
      // GitHub's own words are under untrusted, never in the reason.
      assert.deepStrictEqual(answer.hosts[0]?.failure?.untrusted, { said: "Something went wrong" });
      assert.notInclude(answer.hosts[0]?.failure?.reason ?? "", "Something went wrong");
      assert.lengthOf(answer.untrusted.authored, 0);
      assert.match(answer.nextStep, /couldn't be read/);
    }),
  );

  it.effect("waits out one backoff after a failure for an agent's calls and the page alike", () =>
    Effect.gen(function* () {
      const answers: Record<string, unknown> = gitHubAnswers();
      const { quark, searches } = yield* withOurs(answers);
      Object.assign(answers, {
        [`${SEARCH} ${AUTHORED}`]: {
          body: JSON.stringify({ errors: [{ message: "Something went wrong" }] }),
        },
      });
      const failed = () =>
        Effect.map(quark.call(listService.listPullRequests, {}), (answer) => {
          assert.strictEqual(answer.hosts[0]?.failure?.code, "HOST_REFUSED");
          return answer.hosts[0]?.failure?.at;
        });
      const first = yield* failed();
      const asked = searches();
      // Within the first 30 s nothing is asked again, and the failure keeps its time.
      yield* TestClock.adjust("20 seconds");
      assert.strictEqual(yield* failed(), first);
      assert.strictEqual(searches(), asked);
      // Past it, a read fails again: the next wait is a minute.
      yield* TestClock.adjust("11 seconds");
      const second = yield* failed();
      const again = searches();
      assert.isAbove(again, asked);
      yield* TestClock.adjust("45 seconds");
      assert.strictEqual(yield* failed(), second);
      assert.strictEqual(searches(), again);
      // The page showing the same list waits it out too, saying why.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const list = yield* quark.follow(listService.list, scope);
          const shown = yield* list.until((value) => value?.hosts[0]?.failure != null);
          assert.strictEqual(shown?.hosts[0]?.failure?.at, second);
          assert.strictEqual(searches(), again);
          // The person's Refresh still asks the host.
          yield* quark.call(listService.refresh, scope);
          assert.isAbove(searches(), again);
        }),
      );
    }),
  );
});

/** An instant `minutes` before the recorded day began, as GitHub writes one. */
const minutesBefore = (minutes: number) =>
  new Date(Date.UTC(2026, 10, 18) - minutes * 60_000).toISOString().replace(".000Z", "Z");

/** GitHub's search answer for `count` pull requests of the first test
 * repository, built from its recorded row (#11), one a minute older each
 * from `from` on: more than a page holds, which the account doesn't have. */
const searchOf = (from: number, count: number, more: boolean) => {
  const [row] = JSON.parse(fixture("github/search-authored.json")).data.search.nodes;
  const nodes = Array.from({ length: count }, (_, at) => {
    const number = 1000 + from + at;
    const updatedAt = minutesBefore(from + at);
    return { ...row, number, title: `Change ${number}`, createdAt: updatedAt, updatedAt };
  });
  const pageInfo = { hasNextPage: more, endCursor: more ? "built" : null };
  return { body: JSON.stringify({ data: { search: { pageInfo, nodes } } }) };
};
/** The first page stops at its 99th row: the next goes on from that row's instant. */
const ONWARDS = `is:pr is:open author:${ME} updated:<=${minutesBefore(98)} sort:updated-desc`;
const manyAnswers = () => ({
  ...gitHubAnswers(),
  [`${SEARCH} ${AUTHORED}`]: searchOf(0, 100, true),
  [`${SEARCH} ${ONWARDS}`]: searchOf(98, 50, false),
});
const urlsOf = (answer: {
  readonly untrusted: {
    readonly authored: readonly { readonly url: string }[];
    readonly reviewRequested: readonly { readonly url: string }[];
  };
}) => [...answer.untrusted.authored, ...answer.untrusted.reviewRequested].map((row) => row.url);
const numbersOf = (rows: readonly { readonly url: string }[]) =>
  rows.map((row) => Number(row.url.split("/").at(-1)));

describe("Where the list goes on", () => {
  it.effect("is kept by Code: an agent gets a handle, and one made up is refused", () =>
    Effect.gen(function* () {
      const { quark, sent } = yield* withOurs(manyAnswers());
      const first = yield* quark.call(listService.listPullRequests, {});
      assert.lengthOf(first.untrusted.authored, 99);
      assert.match(first.next ?? "", /^[0-9a-f-]{36}$/);
      // Nothing of where it goes on is in the answer.
      assert.notInclude(JSON.stringify(first), "updatedBefore");
      const second = yield* quark.call(listService.listPullRequests, {
        after: first.next ?? "",
      });
      assert.deepStrictEqual(
        numbersOf(second.untrusted.authored).toSorted(),
        Array.from({ length: 49 }, (_, at) => 1099 + at),
      );
      assert.isNull(second.next);
      assert.isTrue(
        sent.some(
          (each) => (each.body as { variables?: { q?: string } })?.variables?.q === ONWARDS,
        ),
      );
      const made = yield* Effect.flip(
        quark.call(listService.listPullRequests, { after: "00000000-0000-4000-8000-000000000000" }),
      );
      assert.strictEqual(made._tag, "PAGE_STALE");
      // A handle for one list is no other's.
      const other = yield* Effect.flip(
        quark.call(listService.listPullRequests, { after: first.next ?? "", state: "merged" }),
      );
      assert.strictEqual(other._tag, "PAGE_STALE");
    }),
  );

  it.effect("tells the window only that there is more, and Load more reads on from there", () =>
    Effect.gen(function* () {
      const { quark, searches } = yield* withOurs(manyAnswers());
      yield* Effect.scoped(
        Effect.gen(function* () {
          const list = yield* quark.follow(listService.list, scope);
          const shown = yield* list.until((value) => value?.hosts[0]?.list != null);
          assert.lengthOf(shown?.hosts[0]?.list?.authored ?? [], 99);
          assert.isTrue(shown?.hosts[0]?.list?.more);
          assert.notInclude(JSON.stringify(shown), "updatedBefore");
          const read = searches();
          yield* quark.call(listService.more, scope);
          const more = yield* list.until(
            (value) => (value?.hosts[0]?.list?.authored.length ?? 0) > 99,
          );
          const rows = more?.hosts[0]?.list?.authored ?? [];
          assert.lengthOf(rows, 148);
          assert.lengthOf(new Set(rows.map((row) => row.ref.number)), 148);
          assert.isFalse(more?.hosts[0]?.list?.more);
          // Only the next page was read: the first is held for its 30 s.
          assert.strictEqual(searches(), read + 1);
        }),
      );
    }),
  );
});

it.effect("Load more waits for a reopened scope to answer live", () =>
  Effect.gen(function* () {
    const answers = manyAnswers();
    const { quark, sent } = yield* withOurs(answers);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const list = yield* quark.follow(listService.list, scope);
        yield* list.until((value) => value?.hosts[0]?.list?.more === true);
      }),
    );
    const gate = yield* Deferred.make<void>();
    Object.assign(answers, {
      [`${SEARCH} ${AUTHORED}`]: { ...searchOf(0, 100, true), wait: Deferred.await(gate) },
    });
    yield* TestClock.adjust("31 seconds");
    yield* Effect.scoped(
      Effect.gen(function* () {
        const reopened = yield* quark.follow(listService.list, scope);
        yield* quark.call(listService.more, scope);
        yield* Deferred.succeed(gate, undefined);
        const first = yield* reopened.until((value) => value?.hosts[0]?.list != null);
        assert.lengthOf(first?.hosts[0]?.list?.authored ?? [], 99);
        assert.isFalse(sent.some((call) => JSON.stringify(call.body ?? null).includes(ONWARDS)));
        yield* quark.call(listService.more, scope);
        yield* reopened.until((value) => value?.hosts[0]?.list?.authored.length === 148);
      }),
    );
  }),
);

describe("What a list shows, as Code's connections and repositories change", () => {
  it.effect("drops a host's rows when its connection goes, and says it isn't signed in", () =>
    Effect.gen(function* () {
      const { quark } = yield* withOurs();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const list = yield* quark.follow(listService.list, scope);
          yield* list.until((value) => value?.hosts[0]?.list != null);
          const [connection] = yield* quark.read(connectionsService.connections);
          yield* quark.call(connectionsService.remove, { id: connection?.id ?? "" } as never);
          const gone = yield* list.until((value) => value?.hosts[0]?.failure != null);
          assert.strictEqual(gone?.hosts[0]?.failure?.code, "SIGNED_OUT");
          assert.isNull(gone?.hosts[0]?.list ?? null);
        }),
      );
      // Within the 30 s of the read before, an agent isn't answered from it either.
      const answer = yield* quark.call(listService.listPullRequests, {});
      assert.strictEqual(answer.hosts[0]?.failure?.code, "SIGNED_OUT");
      assert.lengthOf(answer.untrusted.authored, 0);
    }),
  );

  it.effect("a checked account swap drops held lists even when the connection id stays", () =>
    Effect.gen(function* () {
      const answers = {
        ...gitHubAnswers(),
        // The same rows for the next account, which wrote none of them.
        [`${SEARCH} ${AUTHORED.replace(ME, "someone-else")}`]: "github/search-authored.json",
        [`${SEARCH} ${REVIEWING.replace(ME, "someone-else")}`]:
          "github/search-review-requested.json",
      };
      const { quark, searches } = yield* withOurs(answers);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const list = yield* quark.follow(listService.list, scope);
          yield* list.until((value) => (value?.hosts[0]?.list?.authored.length ?? 0) > 0);
          const held = yield* quark.call(listService.listPullRequests, {});
          assert.isNotEmpty(held.untrusted.authored);
          assert.strictEqual(searches(), 2);
          const [connection] = yield* quark.read(connectionsService.connections);
          if (connection === undefined) return yield* Effect.die("Expected a GitHub connection");
          answers["https://api.github.com/user"] = {
            body: JSON.stringify({ login: "someone-else", id: 2, type: "User" }),
          };
          yield* quark.call(connectionsService.check, { id: connection.id });
          // Within the 30 s an answer is held: the window's list is read again
          // at once, and an agent isn't answered from the account before's.
          yield* list.until((value) => value?.hosts[0]?.list?.authored.length === 0);
          const [after] = yield* quark.read(connectionsService.connections);
          assert.strictEqual(after?.id, connection.id);
          const now = yield* quark.call(listService.listPullRequests, {});
          assert.lengthOf(now.untrusted.authored, 0);
          assert.strictEqual(searches(), 4);
        }),
      );
    }),
  );

  it.effect("drops a removed repository's rows at once", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withOurs();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const all = yield* quark.follow(listService.list, scope);
          yield* all.until((value) => value?.hosts[0]?.list != null);
          yield* quark.call(repositoriesService.remove, { id: repository.id });
          yield* all.until((value) => value?.hosts.length === 0);
        }),
      );
    }),
  );
});

describe("A list read that failed", () => {
  it.effect("waits as long as the host's Retry-After says, for an agent's calls", () =>
    Effect.gen(function* () {
      const answers: Record<string, unknown> = gitHubAnswers();
      const { quark, searches } = yield* withOurs(answers);
      Object.assign(answers, {
        [`${SEARCH} ${AUTHORED}`]: {
          status: 503,
          headers: { "retry-after": "120" },
          body: JSON.stringify({ message: "Service unavailable" }),
        },
      });
      const code = Effect.map(
        quark.call(listService.listPullRequests, {}),
        (answer) => answer.hosts[0]?.failure?.code,
      );
      assert.strictEqual(yield* code, "HOST_REFUSED");
      const asked = searches();
      yield* TestClock.adjust("100 seconds");
      assert.strictEqual(yield* code, "HOST_REFUSED");
      assert.strictEqual(searches(), asked);
      yield* TestClock.adjust("21 seconds");
      yield* code;
      assert.isAbove(searches(), asked);
    }),
  );

  it.effect("says a host's own words, and what it says it needs, apart from Code's", () =>
    Effect.gen(function* () {
      const answers = {
        ...gitHubAnswers(),
        [`${SEARCH} ${AUTHORED}`]: {
          status: 403,
          headers: { "x-accepted-oauth-scopes": "repo" },
          body: JSON.stringify({ message: "Resource not accessible by integration" }),
        },
      };
      const { quark } = yield* withOurs(answers);
      const failure = (yield* quark.call(listService.listPullRequests, {})).hosts[0]?.failure;
      assert.strictEqual(failure?.code, "HOST_REFUSED");
      assert.deepStrictEqual(failure?.untrusted, {
        said: "Resource not accessible by integration",
        needs: "repo",
      });
      assert.notInclude(`${failure?.reason} ${failure?.guidance}`, "Resource");
      assert.notInclude(failure?.guidance ?? "", "repo");
    }),
  );
});

describe("The tool's order and authors", () => {
  it.effect("sorts by size from the lane's diff stats", () =>
    Effect.gen(function* () {
      const answers = {
        ...gitHubAnswers(),
        // GitHub's aliased stats answer, as recorded (`stats-with-missing.json`), for each row asked.
        "POST https://api.github.com/graphql#PullRequestStats": {
          body: JSON.stringify({
            data: Object.fromEntries(
              Array.from({ length: 10 }, (_, at) => [
                `p${at}`,
                { pullRequest: { additions: at === 4 ? 500 : at, deletions: 0 } },
              ]),
            ),
          }),
        },
      };
      const { quark, sent } = yield* withOurs(answers);
      const answer = yield* quark.call(listService.listPullRequests, { sort: "largest" });
      const stats = sent.find((each) =>
        ((each.body as { query?: string })?.query ?? "").startsWith("query PullRequestStats"),
      );
      const asked = (stats?.body as { variables?: Record<string, unknown> } | undefined)?.variables;
      // The row asked fifth is the largest, so it comes first.
      assert.strictEqual(answer.untrusted.authored[0]?.url, `${SOURCE}/pull/${asked?.k4}`);
    }),
  );

  it.effect("puts only the viewer's own in Authored when another author is asked for", () =>
    Effect.gen(function* () {
      const theirs = `is:pr is:open review-requested:${ME} author:"someone" sort:updated-desc`;
      const answers = {
        ...gitHubAnswers(),
        [`${SEARCH} ${theirs}`]: "github/search-authored.json",
      };
      const { quark, sent } = yield* withOurs(answers);
      const answer = yield* quark.call(listService.listPullRequests, { query: "author:someone" });
      const asked = sent.flatMap((each) => {
        const q = (each.body as { variables?: { q?: unknown } } | undefined)?.variables?.q;
        return typeof q === "string" ? [q] : [];
      });
      // No authored search: GitHub would OR the two authors.
      assert.deepStrictEqual(asked, [theirs]);
      assert.lengthOf(answer.untrusted.authored, 0);
    }),
  );
});

const SAM = { id: "{e9c176b0-d88f-4e03-ab3c-fd7472391e5a}", name: "Sam Example" };
const open = { state: "open", involvement: "all", text: "", filters: {} } as const;
const list = `${BITBUCKET_PULLS}?pagelen=50&sort=-updated_on&fields=${FIELDS}&q=${encodeURIComponent(
  predicatesOf(
    { host: "bitbucket.org", owner: "atlassian", name: "aui" },
    SAM,
    open,
    undefined,
  ).join(" AND "),
)}`;
const user = JSON.stringify({ uuid: SAM.id, display_name: SAM.name });

describe("The Pull requests page's list on Bitbucket", () => {
  it.effect("is one read of each repository, in both groups", () =>
    Effect.gen(function* () {
      const answers = { [list]: "bitbucket/pulls-involving-open.json" };
      const { quark, sent } = yield* withBitbucket(answers, user);
      const reads = () => sent.filter((each) => each.url.startsWith(BITBUCKET_PULLS)).length;
      const answer = yield* quark.call(listService.listPullRequests, {});
      assert.strictEqual(reads(), 1);
      const { authored, reviewRequested } = answer.untrusted;
      assert.strictEqual(authored.length + reviewRequested.length, 27);
      assert.isTrue(authored.length > 0 && reviewRequested.length > 0);
      assert.isTrue(
        [...authored, ...reviewRequested].every((row) =>
          row.url.startsWith("https://bitbucket.org/atlassian/aui/pull-requests/"),
        ),
      );
      // Bitbucket's list says nothing of review or checks.
      assert.isTrue(reviewRequested.every((row) => row.review === null && row.checks === null));
    }),
  );

  it.effect("waits out a repository's own refusal for that repository alone", () =>
    Effect.gen(function* () {
      const answers = {
        [list]: { status: 500, headers: { "retry-after": "300" }, body: "{}" },
      };
      const { quark, sent } = yield* withBitbucket(answers, user);
      const reads = () => sent.filter((each) => each.url === list).length;
      const first = yield* quark.call(listService.listPullRequests, {});
      assert.strictEqual(first.failures[0]?.repository, "bitbucket.org/atlassian/aui");
      const read = reads();
      // Past the list's 30 s, the repository is still left alone, its failure said again.
      yield* TestClock.adjust("31 seconds");
      const again = yield* quark.call(listService.listPullRequests, {});
      assert.strictEqual(again.failures[0]?.failure.code, "HOST_REFUSED");
      assert.strictEqual(reads(), read);
    }),
  );

  it.effect(
    "refreshes a refused repository before its backoff ends after replacing the token",
    () =>
      Effect.gen(function* () {
        const answers: Record<string, Recorded | string> = {
          [list]: {
            status: 403,
            file: "bitbucket/lacks-scopes-reported.json",
          },
        };
        let token = "ATATT-old";
        const { quark } = yield* withBitbucket(answers, user, () => token);
        const page = yield* quark.follow(listService.list, scope);
        yield* page.until(
          (value) => value?.hosts[0]?.list?.failures[0]?.failure.needs !== undefined,
        );

        answers[list] = "bitbucket/pulls-involving-open.json";
        token = "ATATT-new";
        yield* quark.call(connectionsService.connect, { way: "bitbucket-token" });
        yield* quark.call(listService.refresh, scope);
        const now = yield* quark.call(listService.listPullRequests, {});
        assert.isEmpty(now.failures);
        assert.lengthOf([...now.untrusted.authored, ...now.untrusted.reviewRequested], 27);
        const shown = yield* page.until(
          (value) => (value?.hosts[0]?.list?.authored.length ?? 0) > 0,
        );
        assert.isEmpty(shown?.hosts[0]?.list?.failures ?? []);
      }),
  );

  it.effect("says the host refused its sign-in, with no rows", () =>
    Effect.gen(function* () {
      const answers = { [list]: { status: 401, body: "{}" } };
      const { quark } = yield* withBitbucket(answers, user);
      const answer = yield* quark.call(listService.listPullRequests, {});
      assert.strictEqual(answer.hosts[0]?.failure?.code, "SIGNED_OUT");
      assert.lengthOf(answer.untrusted.reviewRequested, 0);
    }),
  );
});

/** Clones a repository from the test's one origin, as if from `source`. */
const added = (code: Effect.Success<ReturnType<typeof withOurs>>, source: string) =>
  Effect.gen(function* () {
    appendFileSync(code.gitConfig, `[url "${code.origin}"]\n\tinsteadOf = ${source}\n`);
    const { id } = yield* cloned(code.quark, source);
    yield* code.quark.call(repositoriesService.trust, { id });
  });
const bitbucketRepo = (name: string) => `https://bitbucket.org/atlassian/${name}`;

/** Code with a repository on each host, both connected; `others` are more of
 * Bitbucket's, by name. */
const withBoth = (answers: Record<string, unknown>, others: readonly string[] = []) =>
  Effect.gen(function* () {
    Object.assign(answers, { "https://api.bitbucket.org/2.0/user": { body: user } });
    const code = yield* withOurs(answers);
    const { quark } = code;
    for (const source of [BITBUCKET_SOURCE, ...others.map(bitbucketRepo)])
      yield* added(code, source);
    yield* quark.call(connectionsService.connect, { way: "bitbucket-token" });
    yield* quark.until(connectionsService.checking, (ids) => ids.length === 0);
    return code;
  });

/** How many rows a host shows, or none while it hasn't answered. */
const rowsIn = (shown: PrList | null | undefined, host: string) => {
  const list = shown?.hosts.find((each) => each.host === host)?.list;
  return list == null ? null : list.authored.length + list.reviewRequested.length;
};

/** What `wait` answers, the clock moved on a second at a time until it does. */
const passing = <A, E, R>(wait: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const waiting = yield* Effect.forkChild(wait);
    yield* eventually(
      () => Effect.map(TestClock.adjust("1 second"), () => waiting.pollUnsafe() !== undefined),
      "the list shows it",
    );
    return yield* Fiber.join(waiting);
  });

describe("One host slower than the other", () => {
  it.effect(
    "shows the first's rows while the other is read, an agent's list waiting for both",
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const answers: Record<string, unknown> = {
          ...gitHubAnswers(),
          [list]: { file: "bitbucket/pulls-involving-open.json", wait: Deferred.await(gate) },
        };
        const { quark } = yield* withBoth(answers);
        const page = yield* quark.follow(listService.list, scope);
        const first = yield* page.until((value) => rowsIn(value, "github.com") === 10);
        assert.deepStrictEqual(first?.hosts[1], {
          host: "bitbucket.org",
          list: null,
          readAt: null,
          failure: null,
        });
        const asking = yield* Effect.forkChild(quark.call(listService.listPullRequests, {}));
        // Another filter picked meanwhile answers too, not once Bitbucket has.
        const authored = yield* quark.follow(listService.list, {
          ...scope,
          involvement: "authored",
        });
        yield* authored.until((value) => rowsIn(value, "github.com") === 10);
        assert.isUndefined(asking.pollUnsafe());
        yield* Deferred.succeed(gate, undefined);
        yield* page.until((value) => rowsIn(value, "bitbucket.org") === 27);
        const answer = yield* Fiber.join(asking);
        assert.lengthOf(urlsOf(answer), 10 + 27);

        // Refreshed, Bitbucket's rows stay until it answers again.
        const again = yield* Deferred.make<void>();
        answers[list] = {
          file: "bitbucket/pulls-involving-open.json",
          wait: Deferred.await(again),
        };
        answers[`${SEARCH} ${AUTHORED}`] = "github/search-review-requested.json";
        const refreshing = yield* Effect.forkChild(quark.call(listService.refresh, scope));
        const refreshed = yield* page.until((value) => rowsIn(value, "github.com") === 0);
        assert.strictEqual(rowsIn(refreshed, "bitbucket.org"), 27);
        yield* Deferred.succeed(again, undefined);
        yield* Fiber.join(refreshing);
      }),
  );

  it.effect("keeps the rows of Bitbucket's other repositories when one gives no answer", () =>
    Effect.gen(function* () {
      const other = list.replace("/aui/", "/other/");
      const answered = "bitbucket/pulls-involving-open.json";
      const answers: Record<string, unknown> = {
        ...gitHubAnswers(),
        [list]: answered,
        [other]: answered,
      };
      const { quark } = yield* withBoth(answers, ["other"]);
      const page = yield* quark.follow(listService.list, scope);
      yield* page.until((value) => rowsIn(value, "bitbucket.org") === 54);
      // One hangs until its request is given up; the other takes a second.
      answers[list] = { file: answered, wait: Effect.sleep("1 second") };
      answers[other] = { file: answered, wait: Effect.never };
      const kept = yield* passing(
        page.until((value) => (value?.hosts[1]?.list?.failures.length ?? 0) > 0),
      );
      assert.isNull(kept?.hosts[1]?.failure ?? null);
      assert.strictEqual(kept?.hosts[1]?.list?.failures[0]?.repo, "atlassian/other");
      // The window keeps its rows last read; an agent is told they aren't here.
      assert.strictEqual(rowsIn(kept, "bitbucket.org"), 54);
      const answer = yield* quark.call(listService.listPullRequests, { host: "bitbucket.org" });
      assert.lengthOf(urlsOf(answer), 27);
      assert.deepStrictEqual(
        answer.failures.map((each) => [each.repository, each.failure.code]),
        [["bitbucket.org/atlassian/other", "HOST_UNREACHABLE"]],
      );
    }),
  );

  it.effect("fails Bitbucket as a whole when none of its repositories answers", () =>
    Effect.gen(function* () {
      const other = list.replace("/aui/", "/other/");
      const hangs = { body: "{}", wait: Effect.never };
      const { quark } = yield* withBoth({ ...gitHubAnswers(), [list]: hangs, [other]: hangs }, [
        "other",
      ]);
      const page = yield* quark.follow(listService.list, scope);
      yield* page.until((value) => rowsIn(value, "github.com") === 10);
      const failed = yield* passing(page.until((value) => value?.hosts[1]?.failure != null));
      assert.strictEqual(failed?.hosts[1]?.failure?.code, "HOST_UNREACHABLE");
    }),
  );
});

/** A list as shown once what was under way has had time to land. */
const settled = <A, E>(page: {
  readonly until: (holds: (value: A) => boolean) => Effect.Effect<A, E>;
}) =>
  Effect.andThen(
    Effect.promise(() => new Promise((done) => setTimeout(done, 150))),
    page.until(() => true),
  );
const INVOLVING = "bitbucket/pulls-involving-open.json";
const NONE = { body: JSON.stringify({ values: [] }) };
/** The list's address for another of Bitbucket's repositories. */
const listIn = (name: string) => list.replace("/aui/", `/${name}/`);

describe("Reads of one list that overlap", () => {
  it.effect("keeps a refresh's rows when a slower read from before it ends", () =>
    Effect.gen(function* () {
      const answers: Record<string, unknown> = { ...gitHubAnswers(), [list]: INVOLVING };
      const { quark, sent } = yield* withBoth(answers);
      const page = yield* quark.follow(listService.list, scope);
      yield* page.until((value) => rowsIn(value, "bitbucket.org") === 27);
      const gate = yield* Deferred.make<void>();
      answers[list] = { file: INVOLVING, wait: Deferred.await(gate) };
      const reads = () => sent.filter((each) => each.url === list).length;
      const before = reads();
      yield* TestClock.adjust("31 seconds");
      yield* eventually(() => reads() > before, "the paced read reaches Bitbucket");
      answers[list] = NONE;
      yield* quark.call(listService.refresh, scope);
      yield* page.until((value) => rowsIn(value, "bitbucket.org") === 0);
      yield* Deferred.succeed(gate, undefined);
      assert.strictEqual(rowsIn(yield* settled(page), "bitbucket.org"), 0);
    }),
  );

  it.effect("keeps the page Load more read when a refresh from before it ends, and its rows", () =>
    Effect.gen(function* () {
      const answers: Record<string, unknown> = manyAnswers();
      const { quark, searches } = yield* withOurs(answers);
      const page = yield* quark.follow(listService.list, scope);
      yield* page.until((value) => rowsIn(value, "github.com") === 99);
      const gate = yield* Deferred.make<void>();
      answers[`${SEARCH} ${AUTHORED}`] = {
        ...searchOf(0, 100, true),
        wait: Deferred.await(gate),
      };
      // Ten more ask the person's review by now.
      answers[`${SEARCH} ${REVIEWING}`] = "github/search-authored.json";
      const before = searches();
      const refreshing = yield* Effect.forkChild(quark.call(listService.refresh, scope));
      yield* eventually(() => searches() === before + 2, "the refresh reaches GitHub");
      yield* quark.call(listService.more, scope);
      yield* page.until((value) => rowsIn(value, "github.com") === 148);
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(refreshing);
      assert.strictEqual(rowsIn(yield* settled(page), "github.com"), 148 + 10);
    }),
  );

  it.effect("reads a host whose first repository comes while the other is slow", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const code = yield* withBoth({
        ...gitHubAnswers(),
        [list]: { file: INVOLVING, wait: Deferred.await(gate) },
      });
      const { quark, repository } = code;
      yield* quark.call(repositoriesService.remove, { id: repository.id });
      const page = yield* quark.follow(listService.list, scope);
      yield* eventually(() => code.sent.some((each) => each.url === list), "Bitbucket is asked");
      yield* added(code, SOURCE);
      yield* settled(page);
      yield* Deferred.succeed(gate, undefined);
      const shown = yield* settled(page);
      assert.strictEqual(rowsIn(shown, "github.com"), 10);
      assert.strictEqual(rowsIn(shown, "bitbucket.org"), 27);
    }),
  );

  it.effect("looks once more after a slow look, however much changed meanwhile", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const code = yield* withBoth({
        ...gitHubAnswers(),
        [list]: { file: INVOLVING, wait: Deferred.await(gate) },
        [listIn("one")]: NONE,
        [listIn("two")]: NONE,
        [listIn("three")]: NONE,
      });
      const page = yield* code.quark.follow(listService.list, scope);
      const looks = () => code.sent.filter((each) => each.url === list).length;
      yield* eventually(() => looks() === 1, "Bitbucket is asked");
      for (const name of ["one", "two", "three"]) yield* added(code, bitbucketRepo(name));
      yield* settled(page);
      assert.strictEqual(looks(), 1);
      yield* Deferred.succeed(gate, undefined);
      yield* eventually(
        () => code.sent.some((each) => each.url === listIn("three")),
        "the last repository is read",
      );
      yield* settled(page);
      assert.strictEqual(looks(), 2);
    }),
  );
});

describe("A Bitbucket repository that can't be reached", () => {
  const unreachable = { body: "{}", wait: Effect.fail(new Error("no route")) };
  const pageOf = (answers: Record<string, unknown>, others: readonly string[]) =>
    Effect.gen(function* () {
      const code = yield* withBoth(Object.assign(answers, gitHubAnswers()), others);
      const page = yield* code.quark.follow(listService.list, scope);
      const shown = yield* passing(
        page.until((value) => {
          const each = value?.hosts[1];
          return each !== undefined && (each.list !== null || each.failure !== null);
        }),
      );
      return { ...code, shown };
    });
  const failedIn = (shown: PrList | null) =>
    shown?.hosts[1]?.list?.failures.map((each) => each.repo);

  it.effect("fails alone when it is the last, the others having answered", () =>
    Effect.gen(function* () {
      const answers: Record<string, unknown> = {
        [list]: INVOLVING,
        [listIn("other")]: unreachable,
      };
      const { quark, shown } = yield* pageOf(answers, ["other"]);
      assert.deepStrictEqual(failedIn(shown), ["atlassian/other"]);
      assert.strictEqual(rowsIn(shown, "bitbucket.org"), 27);
      // Back, it is asked by Refresh at once, not once its wait is over.
      answers[listIn("other")] = NONE;
      const page = yield* quark.follow(listService.list, scope);
      yield* quark.call(listService.refresh, scope);
      assert.deepStrictEqual(failedIn(yield* settled(page)), []);
    }),
  );

  it.effect("fails alone when it is the first, before any other answers", () =>
    Effect.gen(function* () {
      const slow = { file: INVOLVING, wait: Effect.sleep("1 second") };
      const { shown } = yield* pageOf({ [list]: unreachable, [listIn("other")]: slow }, ["other"]);
      assert.deepStrictEqual(failedIn(shown), ["atlassian/aui"]);
      assert.strictEqual(rowsIn(shown, "bitbucket.org"), 27);
    }),
  );

  it.effect("fails the host after a few in a row, not one by one, and Refresh asks them all", () =>
    Effect.gen(function* () {
      const others = ["one", "two", "three", "four", "five", "six", "seven"];
      const urls = [list, ...others.map(listIn)];
      const answers: Record<string, unknown> = Object.fromEntries(
        urls.map((url) => [url, unreachable]),
      );
      const code = yield* withBoth(Object.assign(answers, gitHubAnswers()), others);
      const page = yield* code.quark.follow(listService.list, scope);
      const shown = yield* page.until((value) => value?.hosts[1]?.failure != null);
      assert.strictEqual(shown?.hosts[1]?.failure?.code, "HOST_UNREACHABLE");
      const asked = () => code.sent.filter((each) => urls.includes(each.url)).length;
      assert.isBelow(asked(), urls.length);
      // Back online: no repository waits out the outage by itself.
      for (const url of urls) answers[url] = NONE;
      const before = asked();
      yield* code.quark.call(listService.refresh, scope);
      assert.strictEqual(asked() - before, urls.length);
    }),
  );
});

it.effect("the 500 rows shown never cut what a host is remembered to have", () =>
  Effect.gen(function* () {
    // Bitbucket's five repositories have 99 each, all newer than GitHub's 99.
    const [item] = JSON.parse(fixture(INVOLVING)).values;
    const values = Array.from({ length: 99 }, (_, at) => ({
      ...item,
      id: 9000 + at,
      updated_on: new Date(Date.UTC(2026, 11, 1) - at * 60_000).toISOString(),
    }));
    const others = ["one", "two", "three", "four"];
    const urls = [list, ...others.map(listIn)];
    const full = { body: JSON.stringify({ values }) };
    const answers: Record<string, unknown> = {
      ...manyAnswers(),
      ...Object.fromEntries(urls.map((url) => [url, full])),
    };
    const { quark, searches } = yield* withBoth(answers, others);
    const page = yield* quark.follow(listService.list, scope);
    const capped = yield* page.until((value) => rowsIn(value, "github.com") === 5);
    assert.strictEqual(rowsIn(capped, "bitbucket.org"), 495);
    assert.isTrue(capped?.hosts[0]?.list?.capped);
    // Read again at its pace, GitHub answers first, Bitbucket then with far fewer.
    const gate = yield* Deferred.make<void>();
    for (const url of urls) answers[url] = { ...NONE, wait: Deferred.await(gate) };
    const before = searches();
    yield* TestClock.adjust("31 seconds");
    yield* eventually(() => searches() === before + 2, "GitHub is read again");
    yield* settled(page);
    yield* Deferred.succeed(gate, undefined);
    const shown = yield* settled(page);
    assert.strictEqual(rowsIn(shown, "github.com"), 99);
    assert.isTrue(shown?.hosts[0]?.list?.more);
    assert.isFalse(shown?.hosts[0]?.list?.capped);
  }),
);

describe("Paging across both hosts", () => {
  it.effect("goes on with the host that has more once the other ran out", () =>
    Effect.gen(function* () {
      const { quark } = yield* withBoth({
        ...manyAnswers(),
        [list]: "bitbucket/pulls-involving-open.json",
      });
      const first = yield* quark.call(listService.listPullRequests, {});
      assert.deepStrictEqual(
        first.hosts.map((each) => [each.host, each.failure]),
        [
          ["github.com", null],
          ["bitbucket.org", null],
        ],
      );
      let next = first.next;
      const seen = new Set(urlsOf(first));
      // Bitbucket ran out on its first page; GitHub has more past its 99.
      for (let page = 0; next !== null && page < 5; page += 1) {
        const more = yield* quark.call(listService.listPullRequests, { after: next });
        for (const url of urlsOf(more)) seen.add(url);
        next = more.next;
      }
      assert.isNull(next);
      assert.strictEqual(seen.size, 148 + 27);
    }),
  );
});

describe("A failed list read's wait", () => {
  it.effect("counts one refused request once, however many asked together", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const answers: Record<string, unknown> = gitHubAnswers();
      Object.assign(answers, {
        [`${SEARCH} ${AUTHORED}`]: {
          status: 500,
          body: JSON.stringify({ message: "Server error" }),
          wait: Deferred.await(gate),
        },
      });
      const { quark, searches } = yield* withOurs(answers);
      const asking = yield* Effect.forkChild(
        Effect.all(
          [1, 2, 3].map(() => quark.call(listService.listPullRequests, {})),
          { concurrency: "unbounded" },
        ),
      );
      yield* eventually(() => searches() >= 1, "the read reaches GitHub");
      yield* Deferred.succeed(gate, undefined);
      const answered = yield* Fiber.join(asking);
      assert.isTrue(answered.every((each) => each.hosts[0]?.failure?.code === "HOST_REFUSED"));
      const read = searches();
      // One failure: a 30 s wait, then it is asked again.
      yield* TestClock.adjust("31 seconds");
      yield* quark.call(listService.listPullRequests, {});
      assert.isAbove(searches(), read);
    }),
  );
});
