// A thread on several repositories as its header, switcher and Changes
// overview say it: the names' shared start, the branch, each repository's
// group and why, the pills and their counts, search, and the overview's sums.
import { describe, expect, test } from "vitest";
import type { DiffFile } from "../../src/domain/diffs/shapes.ts";
import { ReadHead } from "../../src/domain/prs/model.ts";
import {
  branchesOf,
  elapsed,
  groupOfPill,
  type Known,
  matches,
  pillsOf,
  rowOf,
  sharedPrefix,
  splitName,
  waitingLabel,
} from "../../ui/git/switcher.ts";
import { filesWords, foldWords, statOf } from "../../ui/review/stat.ts";

const HEAD = ReadHead.make("a".repeat(40));

describe("The names' shared start", () => {
  test("is the longest that ends at a dot, dash or slash and every name has", () => {
    expect(
      sharedPrefix([
        "acmecloud.service.pay.api",
        "acmecloud.service.pay.internal-api",
        "acmecloud.service.pay.aggregation-engine",
      ]),
    ).toBe("acmecloud.service.pay.");
    expect(sharedPrefix(["acmecloud.service.pay.api", "acmecloud.lib.pay.postgres"])).toBe(
      "acmecloud.",
    );
    expect(sharedPrefix(["web-app", "web-api"])).toBe("web-");
    expect(sharedPrefix(["acme/web", "acme/api"])).toBe("acme/");
  });

  test("never takes a whole name, a word cut mid-way, one name alone or a name not read yet", () => {
    // "api." is all of the second name past the dot: nothing would be left.
    expect(sharedPrefix(["api.v2", "api."])).toBe("");
    // They share "serv", which ends at no separator.
    expect(sharedPrefix(["server", "service"])).toBe("");
    expect(sharedPrefix(["acmecloud.api"])).toBe("");
    expect(sharedPrefix(["acmecloud.api", ""])).toBe("");
    expect(sharedPrefix(["web", "api"])).toBe("");
  });

  test("splits a name into the start and the part of its own", () => {
    expect(splitName("acmecloud.service.pay.api", "acmecloud.service.pay.")).toEqual({
      prefix: "acmecloud.service.pay.",
      own: "api",
    });
    expect(splitName("web", "")).toEqual({ prefix: "", own: "web" });
  });
});

describe("The branch", () => {
  test("shows once when every repository is on it, else how many, each named", () => {
    expect(branchesOf(["code/dark-mode", "code/dark-mode", null])).toEqual({
      label: "code/dark-mode",
      all: ["code/dark-mode"],
    });
    expect(branchesOf(["code/a", "code/b", "code/a", "code/c"])).toEqual({
      label: "3 branches",
      all: ["code/a", "code/b", "code/c"],
    });
    expect(branchesOf([null, null])).toBeNull();
  });
});

const ready = { kind: "ready" } as const;
const known = (over: Partial<Known>): Known => ({
  id: "m1",
  title: "acme.api",
  branch: "code/x",
  present: true,
  setup: ready,
  standing: { _tag: "nothing" },
  kept: undefined,
  live: undefined,
  ...over,
});
const kept = {
  ref: { repo: { host: "github.com", owner: "acme", name: "api" }, number: 88 },
  branch: "code/x",
  mergedAt: null,
} as const;
const status = (checks: readonly { state: "failed" | "passed" | "pending" }[]) =>
  ({
    status: {
      ref: kept.ref,
      title: "Add dark mode",
      state: "open",
      head: HEAD,
      base: "main",
      checks: checks.map((check, at) => ({ name: `c${at}`, state: check.state, url: null })),
      review: "none",
      comments: [],
      unresolved: null,
      merge: { can: true },
    },
    readAt: 1,
    failure: null,
  }) as const;

describe("A repository's row", () => {
  test("says what waits to be committed or pushed, counted", () => {
    expect(
      rowOf(known({ standing: { _tag: "changes", files: 3, unpushed: null } }), 0),
    ).toMatchObject({ group: "waits", why: "3 files to commit", pill: "commit", mark: "warn" });
    expect(rowOf(known({ standing: { _tag: "changes", files: 1, unpushed: null } }), 0).why).toBe(
      "1 file to commit",
    );
    expect(
      rowOf(known({ standing: { _tag: "unpushed", head: HEAD, branch: "code/x", commits: 2 } }), 0),
    ).toMatchObject({ group: "waits", why: "2 commits to push", pill: "commit", waits: "push" });
    expect(
      rowOf(
        known({ standing: { _tag: "pushed", head: HEAD, branch: "code/x", host: "github.com" } }),
        0,
      ),
    ).toMatchObject({ group: "waits", why: "Ready for a pull request", pill: null });
    expect(rowOf(known({}), 0)).toMatchObject({
      group: "nothing",
      why: "No changes yet",
      mark: null,
    });
  });

  test("puts failing checks first, with the pull request's number and dot", () => {
    const row = rowOf(
      known({
        standing: { _tag: "changes", files: 2, unpushed: null },
        kept,
        live: status([{ state: "failed" }]),
      }),
      0,
    );
    expect(row).toMatchObject({
      group: "waits",
      mark: "danger",
      pill: "failing",
      why: "Checks failing on #88",
      pr: { number: 88, tone: "danger" },
    });
    // Checks running wait on no one.
    expect(
      rowOf(
        known({
          standing: { _tag: "pr", number: 88, page: "https://github.com/acme/api/pull/88" },
          kept,
          live: status([{ state: "pending" }]),
        }),
        0,
      ),
    ).toMatchObject({ group: "nothing", why: "Checks running", pr: { number: 88, tone: "ok" } });
  });

  test("a setup running is Setting up, its step counted in seconds", () => {
    expect(
      rowOf(
        known({ setup: { kind: "running", step: "setup" }, stepSince: 1_000, standing: undefined }),
        43_500,
      ),
    ).toMatchObject({ group: "setup", mark: "working", pill: "setup", why: "Run setup · 42 s" });
    expect(elapsed(5_000, 1_000)).toBe("0 s");
  });

  test("a setup that failed waits on the person with its reason", () => {
    expect(
      rowOf(
        known({
          setup: { kind: "failed", step: "setup", code: "SETUP_FAILED", reason: "npm ci exited 1" },
        }),
        0,
      ),
    ).toMatchObject({ group: "waits", mark: "danger", why: "npm ci exited 1", pill: null });
  });

  test("a status Git couldn't read says so in its why line", () => {
    expect(rowOf(known({ standing: undefined, unread: "Git timed out." }), 0)).toMatchObject({
      group: "waits",
      why: "Couldn’t read Git: Git timed out.",
    });
    // A standing kept from an earlier read gives way to the latest read's failure.
    expect(
      rowOf(known({ standing: { _tag: "nothing" }, unread: "Git timed out." }), 0),
    ).toMatchObject({ group: "waits", why: "Couldn’t read Git: Git timed out." });
    expect(rowOf(known({ standing: undefined }), 0)).toMatchObject({
      group: "nothing",
      why: "Reading…",
    });
  });
});

describe("The header's pills", () => {
  const row = (over: Partial<Known>) => rowOf(known(over), 0);
  const changes = { _tag: "changes", files: 1, unpushed: null } as const;
  const unpushed = { _tag: "unpushed", head: HEAD, branch: "code/x", commits: 1 } as const;
  const running = { kind: "running", step: "fetch" } as const;

  test("count failing, then to commit or push, then setting up, only above zero", () => {
    const rows = [
      row({ standing: changes }),
      row({ standing: changes }),
      row({ standing: unpushed }),
      row({ setup: running }),
      row({ kept, live: status([{ state: "failed" }]) }),
      row({}),
    ];
    expect(pillsOf(rows).map((pill) => pill.label)).toEqual([
      "1 failing",
      "3 to commit or push",
      "1 setting up",
    ]);
    expect(pillsOf([row({ standing: changes })]).map((pill) => pill.label)).toEqual([
      "1 to commit",
    ]);
    expect(pillsOf([row({ standing: unpushed })]).map((pill) => pill.label)).toEqual(["1 to push"]);
    expect(pillsOf([row({})])).toEqual([]);
  });

  test("stay three, whatever the count, and merge into one when narrow", () => {
    const forty = Array.from({ length: 40 }, () => row({ standing: changes }));
    const pills = pillsOf([...forty, row({ setup: running })]);
    expect(pills.map((pill) => pill.label)).toEqual(["40 to commit", "1 setting up"]);
    expect(waitingLabel(pills)).toBe("41 waiting");
    expect(waitingLabel([])).toBeNull();
  });

  test("open the switcher on their group", () => {
    expect(groupOfPill("failing")).toBe("waits");
    expect(groupOfPill("commit")).toBe("waits");
    expect(groupOfPill("setup")).toBe("setup");
  });
});

describe("The switcher's search", () => {
  test("matches the name's own part and the branch as typed", () => {
    expect(matches("internal-api", "code/x", "inter")).toBe(true);
    expect(matches("internal-api", "code/x", "API")).toBe(true);
    expect(matches("internal-api", "feature/PROJ-1234", "proj")).toBe(true);
    // The shared start every name has finds nothing apart.
    expect(matches("internal-api", "code/x", "acmecloud")).toBe(false);
    expect(matches("api", null, "  ")).toBe(true);
  });
});

describe("The overview's sums", () => {
  const file = (path: string, additions: number, deletions: number, test = false): DiffFile => ({
    path,
    from: null,
    status: "modified",
    kind: "text",
    additions,
    deletions,
    pair: `${path}-pair`,
    test,
  });
  const files = [file("a.ts", 10, 2), file("b.ts", 3, 0), file("a.test.ts", 5, 5, true)];

  test("adds up files, lines and the viewed, without tests while they are hidden", () => {
    const viewed = (each: DiffFile) => each.path === "a.ts";
    expect(statOf(files, false, viewed, false)).toEqual({
      files: 3,
      additions: 18,
      deletions: 7,
      viewed: 1,
      more: false,
    });
    expect(statOf(files, true, viewed, false)).toMatchObject({
      files: 2,
      additions: 13,
      deletions: 2,
    });
  });

  test("says its files, and what the fold hides", () => {
    expect(filesWords({ files: 7, more: false })).toBe("7 files");
    expect(filesWords({ files: 1, more: false })).toBe("1 file");
    expect(filesWords({ files: 200, more: true })).toBe("200+ files");
    expect(foldWords(4, 6)).toBe("4 more changed · 6 unchanged");
    expect(foldWords(0, 6)).toBe("6 unchanged");
    expect(foldWords(2, 0)).toBe("2 more changed");
    expect(foldWords(0, 0)).toBeNull();
  });
});
