// What the windows say, worked out without a window: a repository's row, a
// worktree's setup, the Worktrees list's words, the start page's targets, a
// thread's mark in the list, and the names a new repository and thread take.
import { describe, expect, test } from "vitest";
import type { SyncRecord } from "../src/domain/sync/records.ts";
import { Worktree } from "../src/domain/thread.ts";
import type { RepositoryProgress } from "../src/repositories/service.ts";
import { isAddress, titleFrom } from "../src/repositories/title.ts";
import type { RepositoryId } from "../src/stored/ids.ts";
import type { Repository } from "../src/stored/repositories.ts";
import type { Membership, SetupEnded } from "../src/stored/threads.ts";
import { fallbackName } from "../src/threads/naming.ts";
import type { EngineChoice, SettingUp } from "../src/threads/service.ts";
import { endedOf, heard, overflow } from "../src/threads/setups.ts";
import { deletionWords } from "../src/threads/worktree-words.ts";
import {
  asksTrust,
  canCloneAgain,
  canRetry,
  isBusy,
  isCloned,
  matching,
  sourceOf,
  stateOf,
} from "../ui/repositories/repository-state.ts";
import {
  choicesOf,
  cloneWords,
  fannedOut,
  repositoryFor,
  SCRATCH,
  targetsOf,
  targetWords,
} from "../ui/start/targets.ts";
import { waitWords } from "../ui/thread/Chat.tsx";
import {
  needsLook,
  notesOf,
  noteWords,
  outputOf,
  plainOutput,
  standingOf,
  standingWords,
  trustAsked,
} from "../ui/thread/setup-state.ts";
import {
  deletable,
  matchingWorktrees,
  settlingWords,
  sizeWords,
  statusWords,
} from "../ui/worktrees/words.ts";

const R1 = "rrepository01" as RepositoryId;

const row = (given: Partial<Repository> = {}): Repository => ({
  id: R1,
  title: "App",
  source: { _tag: "remote", url: "git@github.com:acme/app.git" },
  trust: { _tag: "untrusted" },
  trustedSettings: [],
  ...given,
});
const fetchedRecord: SyncRecord = { fetchedAt: 1, failure: null };
const failing = (fetchedAt: number | null): SyncRecord => ({
  fetchedAt,
  failure: {
    code: "GIT_AUTH",
    output: "Permission denied (publickey).",
    at: 2,
    attempts: 1,
    retryAt: 9,
  },
});
const at = (stage: RepositoryProgress["stage"]): RepositoryProgress[] => [
  { repositoryId: R1, stage },
  { repositoryId: "rother0000000" as RepositoryId, stage: { _tag: "working" } },
];

describe("A repository's row", () => {
  test("is cloned when made here, or once a clone of its remote ended well", () => {
    expect(isCloned(row({ source: { _tag: "created" } }), undefined)).toBe(true);
    expect(isCloned(row(), undefined)).toBe(false);
    expect(isCloned(row(), failing(null))).toBe(false);
    expect(isCloned(row(), failing(1))).toBe(true);
  });

  test("the lane's work shows before the record's last failure", () => {
    expect(stateOf(row(), failing(1), [])).toEqual({
      kind: "failed",
      code: "GIT_AUTH",
      reason: "Permission denied (publickey).",
    });
    expect(stateOf(row(), failing(1), at({ _tag: "waiting" }))).toEqual({ kind: "waiting" });
    expect(stateOf(row(), failing(1), at({ _tag: "working" }))).toEqual({ kind: "fetching" });
    expect(stateOf(row(), fetchedRecord, at({ _tag: "working" }).slice(1))).toEqual({
      kind: "ready",
    });
  });

  test("a clone says how far it is, and none of it before Git has said", () => {
    expect(stateOf(row(), undefined, [])).toEqual({ kind: "uncloned" });
    expect(stateOf(row(), undefined, at({ _tag: "working" }))).toEqual({
      kind: "cloning",
      step: "Starting",
      fraction: undefined,
    });
    expect(
      stateOf(
        row(),
        undefined,
        at({ _tag: "cloning", step: "Receiving objects", completed: 450, total: 1000 }),
      ),
    ).toEqual({ kind: "cloning", step: "Receiving objects", fraction: 0.45 });
    expect(
      stateOf(row(), undefined, at({ _tag: "cloning", step: "Counting", completed: 3, total: 0 })),
    ).toEqual({ kind: "cloning", step: "Counting", fraction: undefined });
  });

  test("Try again is for a failing or uncloned remote; Clone again for a clone that fails or whose remote's branch was rewritten", () => {
    const offered = (
      given: Repository,
      record: SyncRecord | undefined,
      progress = [] as RepositoryProgress[],
    ) => {
      const state = stateOf(given, record, progress);
      return [canRetry(given, state), canCloneAgain(given, record, state), isBusy(state)];
    };
    expect(offered(row(), fetchedRecord)).toEqual([false, false, false]);
    expect(offered(row(), failing(1))).toEqual([true, true, false]);
    expect(offered(row(), failing(null))).toEqual([true, false, false]);
    expect(offered(row(), undefined)).toEqual([true, false, false]);
    expect(offered(row(), failing(1), at({ _tag: "working" }))).toEqual([false, false, true]);
    expect(offered(row({ source: { _tag: "created" } }), undefined)).toEqual([false, false, false]);
    const behind = (reason: string, rewritten?: true): SyncRecord => ({
      ...fetchedRecord,
      files: {
        defaultBranch: "main",
        commit: null,
        files: { _tag: "behind", reason, ...(rewritten ? { rewritten } : {}) },
      },
    });
    expect(
      offered(row(), behind("The remote's branch was rewritten. Clone again follows it.", true)),
    ).toEqual([false, true, false]);
    expect(offered(row(), behind("The clone has commits of its own."))).toEqual([
      false,
      false,
      false,
    ]);
  });

  test("refused for the clone's own Git settings, it offers the trust review in place of Try again", () => {
    const refused: SyncRecord = {
      fetchedAt: 1,
      failure: {
        code: "GIT_SETTINGS_UNTRUSTED",
        output: "This repository has Git settings of its own that you haven't trusted.",
        at: 2,
        attempts: 1,
        retryAt: 9,
      },
    };
    const state = stateOf(row(), refused, []);
    expect([asksTrust(state), canRetry(row(), state)]).toEqual([true, false]);
    // Git reads nothing in it meanwhile, so Code can't tell what a fresh clone would lose.
    expect(canCloneAgain(row(), refused, state)).toBe(false);
    const failed = stateOf(row(), failing(1), []);
    expect([asksTrust(failed), canRetry(row(), failed)]).toEqual([false, true]);
  });

  test("search keeps rows holding every word, in the title or the address", () => {
    const rows = [
      row(),
      row({
        id: "rsite00000000" as RepositoryId,
        title: "Site",
        source: { _tag: "remote", url: "https://bitbucket.org/acme/web.git" },
      }),
      row({ id: "rnotes0000000" as RepositoryId, title: "Notes", source: { _tag: "created" } }),
    ];
    const titles = (query: string) => matching(rows, query).map((each) => each.title);
    expect(titles("")).toEqual(["App", "Site", "Notes"]);
    expect(titles("ACME")).toEqual(["App", "Site"]);
    expect(titles("acme web")).toEqual(["Site"]);
    expect(titles("made in code")).toEqual(["Notes"]);
    expect(titles("nothing")).toEqual([]);
    expect(sourceOf(rows[2] as Repository)).toBe("Made in Code");
  });
});

describe("What the person typed to add a repository", () => {
  test("is an address with a slash, colon or at sign, else a name", () => {
    expect(isAddress("https://github.com/acme/app.git")).toBe(true);
    expect(isAddress("git@github.com:acme/app.git")).toBe(true);
    expect(isAddress("/srv/repos/tools")).toBe(true);
    expect(isAddress("C:\\repos\\thing")).toBe(true);
    expect(isAddress("My notes")).toBe(false);
  });

  test("names the repository from the address's last part", () => {
    expect(titleFrom("https://github.com/acme/app.git")).toBe("app");
    expect(titleFrom("git@github.com:acme/web.GIT")).toBe("web");
    expect(titleFrom("git@host:solo.git")).toBe("solo");
    expect(titleFrom(" /srv/repos/tools/ ")).toBe("tools");
    expect(titleFrom("C:\\repos\\thing")).toBe("thing");
    expect(titleFrom(`/x/${"a".repeat(90)}`)).toBe("a".repeat(80));
    expect(titleFrom("")).toBe("");
  });
});

describe("A new thread's fallback name", () => {
  test("is its message's first line, and its first four words for the branch", () => {
    expect(fallbackName("\n  Add dark mode to the settings page please  \nand more")).toEqual({
      title: "Add dark mode to the settings page please",
      branch: "Add dark mode to",
    });
    // Words with no letter or digit aren't branch words.
    expect(fallbackName("Fix — the login").branch).toBe("Fix the login");
    expect(fallbackName("   \n ")).toEqual({ title: "New thread", branch: "" });
  });

  test("cuts a long first line at a name's 64 characters", () => {
    const title = fallbackName("word ".repeat(30)).title;
    expect([...title].length).toBe(64);
    expect(title.endsWith("…")).toBe(true);
  });

  test("keeps inline code's words without its backtick marks, before truncating", () => {
    expect(fallbackName("Add a function `total(items)` to budget.ts").title).toBe(
      "Add a function total(items) to budget.ts",
    );
    expect(fallbackName("Use ``total(items)`` in a title").title).toBe(
      "Use total(items) in a title",
    );
  });
});

/** A setup as far as it has got, as it begins at a step. */
const begun = (step: SettingUp["step"]) =>
  ({ step, notes: [], output: "", command: "none", exited: 0 }) as const;

const worktree = (branch: string) =>
  new Worktree({
    repositoryId: "r",
    repository: "App",
    clone: "/c",
    path: "/t/w",
    branch,
    base: "a".repeat(40),
    start: null,
    port: 4100,
  });

describe("A setup's progress", () => {
  test("follows its steps, and notes a taken branch and a file it couldn't copy", () => {
    const so = [
      { kind: "running", step: "worktree" },
      { kind: "made", worktree: worktree("code/tidy-2"), wanted: "code/tidy" },
      { kind: "running", step: "include" },
      { kind: "included", copied: 1, problem: ".env couldn't be copied" },
      { kind: "note", note: { _tag: "remade" } },
      { kind: "ready" },
    ] as const;
    expect(so.reduce(heard, begun("fetch"))).toEqual({
      ...begun("include"),
      notes: [
        { _tag: "branchTaken", wanted: "code/tidy", branch: "code/tidy-2" },
        { _tag: "notCopied", problem: ".env couldn't be copied" },
        { _tag: "remade" },
      ],
    });
    // A branch that was free, or a copy with no problem, notes nothing.
    expect(
      heard(
        heard(begun("worktree"), { kind: "made", worktree: worktree("code/a"), wanted: "code/a" }),
        { kind: "included", copied: 0, problem: null },
      ),
    ).toEqual(begun("worktree"));
  });

  test("keeps the end of what the command printed, and how it ended", () => {
    const ran = [
      { kind: "running", step: "setup" },
      { kind: "output", text: "x".repeat(64 * 1024) },
      { kind: "output", text: "the end" },
      { kind: "setup ended", code: 0 },
    ] as const;
    const so = ran.reduce(heard, begun("fetch"));
    expect(so.output.length).toBe(64 * 1024);
    expect(so.output.endsWith("the end")).toBe(true);
    expect([so.step, so.command, so.exited]).toEqual(["setup", "ran", 0]);
    expect(heard(begun("setup"), { kind: "setup skipped", reason: "untrusted" }).command).toBe(
      "untrusted",
    );
  });

  test("a running setup's output drops pieces from the front once past what it keeps", () => {
    const piece = "x".repeat(24 * 1024);
    expect(overflow([])).toBe(0);
    expect(overflow([piece, piece])).toBe(0);
    // Three pieces pass 64 KB: the first goes, and the rest fit.
    expect(overflow([piece, piece, piece])).toBe(1);
    // One piece larger than everything kept stays, alone.
    expect(overflow([piece, "y".repeat(80 * 1024)])).toBe(1);
  });

  test("ends done when its command exited 0 or there was none, else failed at setup", () => {
    const notes = [{ _tag: "remade" }] as const;
    expect(endedOf({ ...begun("include"), notes: [...notes] }, 5)).toEqual({
      _tag: "done",
      command: "none",
      notes,
    });
    expect(endedOf({ ...begun("setup"), command: "ran", exited: 0 }, 5)).toEqual({
      _tag: "done",
      command: "ran",
      notes: [],
    });
    const failed = endedOf({ ...begun("setup"), command: "ran", exited: 3, output: "boom" }, 5);
    expect(failed).toEqual({
      _tag: "failed",
      step: "setup",
      failure: {
        code: "SETUP_FAILED",
        reason: "The repository's setup command ended with exit code 3.",
        at: 5,
      },
      notes: [],
      output: "boom",
    });
    const killed = endedOf({ ...begun("setup"), command: "ran", exited: null }, 5);
    expect(killed._tag === "failed" && killed.failure.reason).toBe(
      "The repository's setup command was ended before it finished.",
    );
  });
});

const present = { _tag: "present", branch: "code/a", base: "a".repeat(40), port: 4100 } as const;
const failedSetup: SetupEnded = {
  _tag: "failed",
  step: "include",
  failure: { code: "GIT_FAILED", reason: "Git said no.", at: 1 },
  notes: [{ _tag: "remade" }],
  output: "\u001b[31mred\u001b[0m\nloading 10%\rloading 100%\n",
};
const membership = (
  worktreeState: Membership["worktree"],
  setup: SetupEnded | null,
): Pick<Membership, "worktree" | "setup"> => ({ worktree: worktreeState, setup });

describe("A worktree's setup on the thread's page", () => {
  test("stands as it runs, as it last ended, or as its row says with neither", () => {
    const running: SettingUp = { step: "setup", stepSince: 0, notes: [], output: [] };
    expect(standingOf(membership(present, failedSetup), running)).toEqual({
      kind: "running",
      step: "setup",
    });
    expect(standingOf(membership({ _tag: "planned" }, null), undefined)).toEqual({
      kind: "unmade",
    });
    expect(standingOf(membership(present, null), undefined)).toEqual({ kind: "unfinished" });
    expect(
      standingOf(
        membership({ _tag: "removed", branch: "code/a", base: "a".repeat(40) }, failedSetup),
        undefined,
      ),
    ).toEqual({ kind: "removed", branch: "code/a" });
    expect(standingOf(membership(present, failedSetup), undefined)).toEqual({
      kind: "failed",
      step: "include",
      code: "GIT_FAILED",
      reason: "Git said no.",
    });
    const done = (command: "ran" | "none" | "untrusted" | "held" | "invalid") =>
      standingOf(membership(present, { _tag: "done", command, notes: [] }), undefined).kind;
    expect(
      ["ran", "none", "untrusted", "held", "invalid"].map((each) => done(each as never)),
    ).toEqual(["ready", "ready", "untrusted", "held", "invalid"]);
    // A file that asks only for submodules waits for the person's trust as a setup does.
    expect(trustAsked({ kind: "held" })).toBe("commands");
  });

  test("says each standing in a few words", () => {
    expect(standingWords({ kind: "running", step: "worktree" })).toBe("Make the worktree…");
    expect(
      standingWords({ kind: "failed", step: "include", code: "GIT_FAILED", reason: "x" }),
    ).toBe("Failed at step 3");
    expect(standingWords({ kind: "untrusted" })).toBe("Setup not run");
    expect(standingWords({ kind: "held" })).toBe("Commands not trusted");
    expect(standingWords({ kind: "invalid" })).toBe("Setup not run");
    expect(standingWords({ kind: "unmade" })).toBe("Worktree not made");
    expect(standingWords({ kind: "unfinished" })).toBe("Setup not finished");
    expect(standingWords({ kind: "removed", branch: "code/a" })).toBe("Worktree removed");
    expect(standingWords({ kind: "ready" })).toBe("Ready");
  });

  test("shows the running setup's notes and output, else the last one's", () => {
    const running: SettingUp = { step: "setup", stepSince: 0, notes: [], output: ["so ", "far"] };
    const last = membership(present, failedSetup);
    expect(notesOf(last, running)).toEqual([]);
    expect(notesOf(last, undefined)).toEqual([{ _tag: "remade" }]);
    expect(notesOf(membership(present, null), undefined)).toEqual([]);
    expect(outputOf(last, running)).toBe("so far");
    expect(outputOf(last, undefined)).toBe(failedSetup._tag === "failed" ? failedSetup.output : "");
    expect(
      outputOf(membership(present, { _tag: "done", command: "ran", notes: [] }), undefined),
    ).toBe("");
  });

  test("after a setup that ended well, keeps only what went wrong on the way", () => {
    const notCopied = { _tag: "notCopied", problem: ".env is too large" } as const;
    const done = membership(present, {
      _tag: "done",
      command: "ran",
      notes: [{ _tag: "branchTaken", wanted: "code/a", branch: "code/a-2" }, notCopied],
    });
    expect(notesOf(done, undefined)).toEqual([notCopied]);
  });

  test("a held first message says what it waits for", () => {
    expect(waitWords(null)).toBe("Not sent yet: its worktree isn't ready.");
    expect(waitWords("worktree")).toBe("Sent to the agent as soon as its worktree is ready.");
    expect(waitWords("setup")).toBe("Sent to the agent once the repository's setup has finished.");
  });

  test("asks for the person's trust for commands that haven't run, or settings Git was refused for", () => {
    const failedFor = (code: string) =>
      standingOf(
        membership(present, { ...failedSetup, failure: { code, reason: "x", at: 1 } }),
        undefined,
      );
    expect(trustAsked({ kind: "untrusted" })).toBe("commands");
    expect(trustAsked(failedFor("GIT_SETTINGS_UNTRUSTED"))).toBe("settings");
    expect(trustAsked(failedFor("GIT_FAILED"))).toBeUndefined();
    expect(trustAsked({ kind: "ready" })).toBeUndefined();
  });

  test("asks for a look unless it is ready with nothing to say", () => {
    expect(needsLook({ kind: "ready" }, [])).toBe(false);
    expect(needsLook({ kind: "ready" }, [{ _tag: "remade" }])).toBe(true);
    expect(needsLook({ kind: "unfinished" }, [])).toBe(true);
  });

  test("words each note, and prints output as plain text", () => {
    expect(noteWords({ _tag: "branchTaken", wanted: "code/a", branch: "code/a-2" })).toBe(
      "The branch code/a was taken, so this one is code/a-2.",
    );
    expect(noteWords({ _tag: "notCopied", problem: ".env is too large" })).toBe(
      ".env is too large",
    );
    expect(noteWords({ _tag: "remade" })).toContain("made again");
    expect(plainOutput("\u001b[31mred\u001b[0m\nloading 10%\rloading 100%\r\nend")).toBe(
      "red\nloading 100%\nend",
    );
  });
});

describe("The Worktrees list's words", () => {
  test("a size in the largest unit under 1024, and over it when the walk stopped", () => {
    expect(sizeWords(512)).toBeNull();
    expect(sizeWords(1536)).toBeNull();
    expect(sizeWords(1024 ** 3 - 1)).toBeNull();
    expect(sizeWords(1024 ** 3)).toBe("1 GB");
    expect(sizeWords(3 * 1024 ** 3, false)).toBe("over 3 GB");
  });

  test("what settling will do, why one was kept, and what Delete now takes", () => {
    const clean = {
      changed: 0,
      untracked: 0,
      loose: 0,
      ignored: 0,
      settling: "removes",
    } as const;
    const ignoredOnly = { ...clean, ignored: 2 };
    const dirty = {
      changed: 1,
      untracked: 2,
      loose: 0,
      ignored: 0,
      settling: "keeps",
    } as const;
    const loose = { ...clean, loose: 2, settling: "keeps" } as const;
    const both = { ...dirty, loose: 1 } as const;
    // Where the folder stands now; what settling does is its details.
    expect(statusWords(false, clean)).toBe("Active · No uncommitted changes");
    expect(statusWords(true, dirty)).toBe("Kept after settling · 3 files with uncommitted changes");
    // In a settled thread a clean one is in use again: never "removed".
    expect(statusWords(true, clean)).toBe("Active · No uncommitted changes");
    expect(settlingWords(false, clean)).toBe("Settling removes the folder; the branch stays.");
    expect(settlingWords(false, ignoredOnly)).toBe(
      "Settling removes the folder and its ignored files; the branch stays.",
    );
    expect(settlingWords(false, dirty)).toBe("Settling keeps it while it has uncommitted changes.");
    // Commits on no branch are work that stays too.
    expect(statusWords(true, loose)).toBe("Kept after settling · 2 commits on no branch");
    expect(statusWords(false, both)).toBe(
      "Active · 3 files with uncommitted changes, 1 commit on no branch",
    );
    expect(settlingWords(true, dirty)).toBe(
      "Settling kept it: it has uncommitted changes. Its branch stays when it goes.",
    );
    expect(settlingWords(true, loose)).toBe(
      "Settling kept it: it has commits on no branch. Its branch stays when it goes.",
    );
    expect(settlingWords(false, both)).toBe(
      "Settling keeps it while it has uncommitted changes and commits on no branch.",
    );
    expect(deletable(true, loose)).toBe(true);
    expect(deletable(true, dirty)).toBe(true);
    expect(deletable(true, clean)).toBe(false);
    expect(deletable(false, dirty)).toBe(false);
    // A subagent's, in a settled thread, goes clean or not.
    expect(deletable(true, clean, true)).toBe(true);
    expect(deletable(true, dirty, true)).toBe(true);
    expect(deletionWords(clean)).toBe("It has no changed or untracked files.");
    expect(deletionWords(loose)).toBe("2 commits on no branch will be deleted for good.");
    expect(deletionWords({ changed: 1, untracked: 1, loose: 1 })).toBe(
      "1 changed file, 1 untracked file and 1 commit on no branch will be deleted for good.",
    );
    expect(deletionWords({ changed: 1, untracked: 0, loose: 0 })).toBe(
      "1 changed file will be deleted for good.",
    );
    expect(deletionWords({ changed: 2, untracked: 1, loose: 0 })).toBe(
      "2 changed files and 1 untracked file will be deleted for good.",
    );
  });
});

const ENGINES: EngineChoice[] = [
  { engine: "claude", name: "Claude", models: [{ value: "opus", name: "Opus" }] },
  { engine: "codex", name: "Codex", models: [] },
];

describe("The start page's targets", () => {
  test("offer named models once and leave agents without a ready catalogue out", () => {
    expect(choicesOf(ENGINES).map((choice) => choice.label)).toEqual(["Claude · Opus"]);
  });

  test("a selection stands for its targets in the picker's order, whatever order it was chosen in", () => {
    const keys = choicesOf(ENGINES).map((choice) => choice.key);
    expect(targetsOf(ENGINES, new Set([keys[0]] as string[]))).toEqual([
      { engine: "claude", model: "opus" },
    ]);
    expect(targetsOf(ENGINES, new Set())).toEqual([]);
  });

  test("start in the first repository until the person picks, and never swap their pick", () => {
    const cloned = [{ id: "rfirst" }, { id: "rsecond" }];
    expect(repositoryFor(undefined, cloned)).toBe("rfirst");
    expect(repositoryFor(undefined, [])).toBeNull();
    expect(repositoryFor("rsecond", cloned)).toBe("rsecond");
    expect(repositoryFor(SCRATCH, cloned)).toBeNull();
    // The one they picked has gone: theirs to choose again.
    expect(repositoryFor("rgone", cloned)).toBeUndefined();
  });

  test("a failed row names its target, the person's own agent with none", () => {
    expect(targetWords(ENGINES, null)).toBe("Your agent");
    expect(targetWords(ENGINES, { engine: "codex" })).toBe("Codex");
    expect(targetWords(ENGINES, { engine: "claude", model: "opus" })).toBe("Claude · Opus");
    expect(targetWords(ENGINES, { engine: "codex", model: "gone" })).toBe("codex · gone");
  });

  test("one message goes to the box's pick with its choices, then each more target", () => {
    expect(fannedOut({ engine: "claude", choices: {} }, [])).toEqual([{ engine: "claude" }]);
    expect(fannedOut({ engine: "claude", choices: { model: "opus", effort: "low" } }, [])).toEqual([
      { engine: "claude", choices: { model: "opus", effort: "low" } },
    ]);
    expect(targetWords(ENGINES, { engine: "claude", choices: { model: "opus" } })).toBe(
      "Claude · Opus",
    );
  });

  test("a repository still cloning says how far it is beside its name", () => {
    expect(cloneWords({ kind: "cloning", fraction: 0.424 })).toBe("cloning 42%");
    expect(cloneWords({ kind: "cloning", fraction: undefined })).toBe("cloning…");
    expect(cloneWords({ kind: "waiting" })).toBe("waiting to clone");
    expect(cloneWords({ kind: "failed" })).toBe("clone failed");
    expect(cloneWords({ kind: "ready" })).toBeNull();
    expect(cloneWords({ kind: "fetching" })).toBeNull();
  });
});

test("worktree search combines words across the repository, branch and thread", () => {
  const search = { repository: "Atlas", branch: "code/search-layout", title: "Polish navigation" };
  const api = { repository: "Atlas API", branch: "code/auth", title: "Repair login" };
  const docs = { repository: "Docs", branch: "code/search", title: "Write the guide" };
  const rows = [search, api, docs];
  expect(matchingWorktrees(rows, "  ATLAS   navigation ")).toEqual([search]);
  expect(matchingWorktrees(rows, "search")).toEqual([search, docs]);
  expect(matchingWorktrees(rows, "login")).toEqual([api]);
  expect(matchingWorktrees(rows, "missing")).toEqual([]);
  expect(matchingWorktrees(rows, "  ")).toEqual(rows);
});
