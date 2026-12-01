// The one button's logic, as the window draws it.
import { describe, expect, test } from "vitest";
import { type PrStatus, ReadHead } from "../../src/domain/prs/model.ts";
import {
  asksTrust,
  faceOf,
  pickedAfter,
  prWordsOf,
  shownPaths,
  signInWords,
  watchLineOf,
} from "../../ui/git/button.ts";
import { chosenOf } from "../../ui/git/chosen.ts";

const HEAD = ReadHead.make("a".repeat(40));

describe("The button", () => {
  test("says what pressing it does for each way a branch stands", () => {
    expect(faceOf({ _tag: "changes", files: 1, unpushed: null })).toMatchObject({
      label: "Commit",
      action: "commit",
    });
    expect(faceOf({ _tag: "unpushed", head: HEAD, branch: "code/x", commits: 1 })).toMatchObject({
      label: "Push",
      action: "push",
    });
    expect(
      faceOf({ _tag: "pushed", head: HEAD, branch: "code/x", host: "github.com" }),
    ).toMatchObject({ label: "Create PR", action: "createPr" });
    expect(faceOf({ _tag: "pr", number: 7, page: "https://github.com/a/b/pull/7" })).toMatchObject({
      label: "View PR #7",
      action: "viewPr",
    });
  });

  test("keeps Commit first with changes, and offers Push too where commits wait to go", () => {
    const both = faceOf({ _tag: "changes", files: 1, unpushed: { head: HEAD, branch: "code/x" } });
    expect(both).toMatchObject({ label: "Commit", action: "commit" });
    expect(both.also).toEqual({ action: "push", head: HEAD, branch: "code/x" });
    expect(faceOf({ _tag: "changes", files: 1, unpushed: null }).also).toBeNull();
    expect(faceOf({ _tag: "unpushed", head: HEAD, branch: "code/x", commits: 1 }).also).toBeNull();
  });

  test("is off, saying why, where nothing can be done", () => {
    const diverged = faceOf({ _tag: "diverged", branch: "code/x", command: "git pull" });
    expect(diverged.action).toBe("mergeOrigin");
    expect(diverged.hint).toContain("Merge them before pushing");
    expect(faceOf({ _tag: "pushed", head: HEAD, branch: "code/x", host: null }).action).toBeNull();
    expect(faceOf({ _tag: "nothing" }).action).toBeNull();
    expect(faceOf({ _tag: "local" }).hint).toContain("nowhere to push");
    expect(faceOf({ _tag: "detached" }).action).toBeNull();
  });

  test("offers trust where the person's trust is the way on, and only there", () => {
    expect(asksTrust("REPOSITORY_UNTRUSTED")).toBe(true);
    expect(asksTrust("GIT_SETTINGS_UNTRUSTED")).toBe(true);
    expect(asksTrust("COMMIT_FAILED")).toBe(false);
  });

  test("names the one command for a push Git couldn't sign in for", () => {
    expect(signInWords("GIT_AUTH", true)).toContain("gh auth setup-git");
    expect(signInWords("GIT_AUTH", false)).not.toContain("gh");
    expect(signInWords("PUSH_DIVERGED", true)).toBeNull();
  });
});

describe("The commit dialog", () => {
  test("keeps what was picked when it reads the worktree again, and picks what is new", () => {
    expect([
      ...pickedAfter(
        new Set(["a.txt"]),
        ["a.txt", "b.txt", "gone.txt"],
        ["a.txt", "b.txt", "new.txt"],
      ),
    ]).toEqual(["a.txt", "new.txt"]);
  });

  test("names a renamed file by both its paths, so the commit takes the old one away", () => {
    expect(
      shownPaths([
        { path: "a.txt", from: null },
        { path: "new.txt", from: "old.txt" },
      ]),
    ).toEqual(["a.txt", "new.txt", "old.txt"]);
  });
});

describe("The header's repository", () => {
  const memberships = (worktrees: readonly string[]) =>
    worktrees.map((_tag, n) => ({ id: `m${n}`, worktree: { _tag } }));

  test("is the one the person chose, else the first whose worktree is there", () => {
    expect(chosenOf(memberships(["planned", "present", "present"]), undefined).membership?.id).toBe(
      "m1",
    );
    expect(chosenOf(memberships(["present", "present"]), "m1").membership?.id).toBe("m1");
    // One no longer there gives way to the first that is.
    expect(chosenOf(memberships(["present", "planned"]), "m1").membership?.id).toBe("m0");
    expect(chosenOf(memberships(["planned"]), undefined).membership).toBeUndefined();
  });
});

describe("A pull request's line", () => {
  const kept = {
    ref: { repo: { host: "github.com", owner: "acme", name: "app" }, number: 7 },
    branch: "code/x",
    mergedAt: null,
  } as const;
  const status = (over: Partial<PrStatus> = {}): PrStatus => ({
    ref: kept.ref,
    title: "Fix it",
    state: "open",
    head: HEAD,
    base: "main",
    checks: [],
    review: "none",
    comments: [],
    unresolved: null,
    merge: { can: true },
    ...over,
  });
  const live = (over: Partial<PrStatus> = {}) => ({
    status: status(over),
    readAt: 1,
    failure: null,
  });
  const failed = { name: "unit", state: "failed", url: null } as const;

  test("says merged from what Code keeps, whatever was last read", () => {
    expect(prWordsOf({ ...kept, mergedAt: 5 }, live())).toMatchObject({
      word: "Merged",
      canMerge: false,
    });
  });

  test("offers Fix for failing checks and Merge where the host can merge", () => {
    expect(prWordsOf(kept, live({ checks: [failed] }))).toMatchObject({
      word: "1 check failed",
      tone: "danger",
      canMerge: true,
    });
    expect(prWordsOf(kept, live({ review: "approved" }))).toMatchObject({
      word: "Ready to merge",
    });
    // A draft, or one the host says can't merge, offers no Merge.
    expect(prWordsOf(kept, live({ state: "draft" })).canMerge).toBe(false);
    expect(prWordsOf(kept, live({ merge: { can: false, why: "conflicts" } })).canMerge).toBe(false);
  });

  test("offers no Merge on Bitbucket, whose merge can't be bound to the head you saw", () => {
    const repo = { host: "bitbucket.org", owner: "acme", name: "app" } as const;
    const onBitbucket = { ...kept, ref: { repo, number: 7 } };
    expect(
      prWordsOf(onBitbucket, live({ ref: onBitbucket.ref, merge: { can: null } })),
    ).toMatchObject({ canMerge: false });
  });

  test("says why it couldn't be read, and closed is no merge", () => {
    expect(
      prWordsOf(kept, {
        status: null,
        readAt: null,
        failure: { code: "SIGNED_OUT", reason: "Code isn't signed in to GitHub.", at: 1 },
      }).word,
    ).toBe("Couldn’t read its status: Code isn't signed in to GitHub.");
    expect(prWordsOf(kept, live({ state: "closed" }))).toMatchObject({
      word: "Closed",
      canMerge: false,
    });
  });
});

describe("The Watch PR line", () => {
  test("is offered only where there is an open pull request to watch, or a Watch to turn off", () => {
    expect(watchLineOf(undefined, 0)).toBeNull();
    expect(watchLineOf(undefined, 1)).toMatchObject({ on: false, paused: false });
    expect(watchLineOf("on", 2)).toMatchObject({ on: true, paused: false });
    // A Watch is always there to turn off, whatever the pull requests do.
    expect(watchLineOf("on", 0)).toMatchObject({ on: true });
  });

  test("says why it paused, with Resume", () => {
    const paused = watchLineOf("paused", 1);
    expect(paused).toMatchObject({ on: true, paused: true });
    expect(paused?.words).toContain("three");
  });
});

test("a pushed partial commit can create a PR while scratch changes remain", () => {
  expect(
    faceOf({
      _tag: "changes",
      files: 1,
      unpushed: null,
      pushed: { head: HEAD, branch: "code/x", host: "github.com" },
    }).also,
  ).toEqual({ action: "createPr", head: HEAD, branch: "code/x" });
});
