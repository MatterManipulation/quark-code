// What the service tests share: Code with a cloned repository, a thread's
// rows as the window reads them, a setup waited to its end, and Code's
// database read, or changed while Code is stopped.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GenerateUnavailable } from "@matter/sdk";
import type { PersonOptions } from "@matter/testing";
import Database from "better-sqlite3";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { SETTLE_UNDO_MS, threadListService } from "../src/list/service.ts";
import { repositoriesService } from "../src/repositories/service.ts";
import { reviewService } from "../src/review/service.ts";
import type { MembershipId, RepositoryId, ThreadId } from "../src/stored/ids.ts";
import { STORE_FILE } from "../src/stored/store.ts";
import type { Membership } from "../src/stored/threads.ts";
import { type Started, threadsService } from "../src/threads/service.ts";
import { tempDir, write } from "./domain/testing.ts";
import { type Outside, startCode } from "./harness.ts";

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** Commits `files` in `cwd`, as the repository's own people would. */
export const commit = (cwd: string, files: Readonly<Record<string, string>>, message = "change") =>
  Effect.gen(function* () {
    yield* write(cwd, files);
    git(cwd, "add", "--all");
    git(cwd, "-c", "user.name=T", "-c", "user.email=t@t", "commit", "--quiet", "-m", message);
  });

const ORIGIN_TEMPLATES_KEY = Symbol.for("@matter/code/test/originTemplates");
const originTemplates = globalThis as { [ORIGIN_TEMPLATES_KEY]?: Map<string, string> };
const MAX_ORIGIN_TEMPLATES = 32;

/** Builds and caches one single-commit Git template per worker for each unique
 * `files` map so repeated `originRepo(files)` calls copy via `cpSync` instead
 * of spawning `git init` + `add` + `commit` each time. */
function getOriginTemplate(files: Readonly<Record<string, string>>): string | null {
  let cache = originTemplates[ORIGIN_TEMPLATES_KEY];
  if (cache === undefined) {
    cache = new Map();
    originTemplates[ORIGIN_TEMPLATES_KEY] = cache;
    const dirs = cache;
    process.once("exit", () => {
      for (const dir of dirs.values()) rmSync(dir, { recursive: true, force: true });
    });
  }
  const entries = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const key = JSON.stringify(entries);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  if (cache.size >= MAX_ORIGIN_TEMPLATES) return null;
  const dir = mkdtempSync(join(tmpdir(), "code-origin-tpl-"));
  try {
    execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: dir });
    for (const [path, content] of entries) {
      const target = join(dir, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    execFileSync("git", ["add", "--all"], { cwd: dir });
    execFileSync(
      "git",
      ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "--quiet", "-m", "first"],
      { cwd: dir },
    );
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  cache.set(key, dir);
  return dir;
}

/** A repository with one commit of `files` on `main`, made with Git outside
 * Code. Never through the domain's Git layer: provided to a test, it would be
 * the one Code builds too, over real programs, past the harness's. */
export const originRepo = (files: Readonly<Record<string, string>> = { "README.md": "hello\n" }) =>
  Effect.gen(function* () {
    const dir = yield* tempDir;
    const template = getOriginTemplate(files);
    if (template !== null) {
      cpSync(template, dir, { recursive: true });
      return dir;
    }
    git(dir, "init", "--quiet", "--initial-branch=main");
    yield* commit(dir, files, "first");
    return dir;
  });

/** A variable as the repository's commands read it: they run in cmd.exe on Windows. */
export const v = (name: string) => (process.platform === "win32" ? `%${name}%` : `"$${name}"`);

/** A command that goes on until it is ended, on any system. */
export const FOREVER = `"${process.execPath}" -e "setTimeout(() => {}, 600000)"`;

/** A quick answer naming the thread `name`, as `Generate.nameFor` asks it. */
export const named = (name: string) => () => Effect.succeed({ name });
export const unnamed: NonNullable<PersonOptions["generate"]> = () =>
  Effect.fail(new GenerateUnavailable({ reason: "signed-out" }));

/** The person's yes, given once `work` ran while they read the card. Asked for
 * as the card opens, so a test can say what it is after Code started. */
export const confirmedAfter = (work: () => Effect.Effect<unknown>) => () =>
  Effect.as(Effect.suspend(work), "confirmed" as const);

export type Code = Effect.Success<ReturnType<typeof startCode>>["quark"];

/** Code with no repository yet. */
export const withCode = (person: PersonOptions = {}, outside: Outside = {}) =>
  startCode(outside, { generate: unnamed, ...person });

/** Clones `origin` into Code and waits for its clone to end. */
export const cloned = (quark: Code, origin: string) =>
  Effect.gen(function* () {
    const repository = yield* quark.call(repositoriesService.clone, { source: origin });
    yield* quark.until(
      repositoriesService.syncRecords,
      (records) => (records[repository.id]?.fetchedAt ?? null) !== null,
    );
    yield* quark.until(repositoriesService.progress, (progress) => progress.length === 0);
    return repository;
  });

/** Code running with one cloned repository whose default branch has `files`. */
export const withRepository = (
  files: Readonly<Record<string, string>> = {},
  person: PersonOptions = {},
  outside: Outside = {},
) =>
  Effect.gen(function* () {
    const from = yield* originRepo({ "README.md": "hello\n", ...files });
    const code = yield* withCode(person, outside);
    const repository = yield* cloned(code.quark, from);
    return { ...code, origin: from, repository };
  });

export const startedIn = (rows: readonly Started[]): ThreadId[] =>
  rows.flatMap((row) => (row._tag === "started" ? [row.threadId] : []));

/** Starts one thread as the person does from the start page, on Claude, and
 * answers its id. An agent's start is `threadListService.startThread`, which
 * needs the allowed action `start-threads`. */
export const start = (quark: Code, repositoryId: RepositoryId | null, message = "Go") =>
  Effect.gen(function* () {
    const [id] = startedIn(
      yield* quark.call(threadsService.begin, {
        repositoryId,
        message: { id: crypto.randomUUID(), text: message },
        targets: [{ engine: "claude" }],
      }),
    );
    if (id === undefined) throw new Error("the thread didn't start");
    return id;
  });

/** The thread as Code keeps it now. */
export const threadOf = (quark: Code, id: ThreadId) =>
  Effect.map(quark.read(threadsService.threads), (threads) => {
    const thread = threads.find((each) => each.id === id);
    if (thread === undefined) throw new Error("no such thread");
    return thread;
  });

/** The agents Matter keeps that were made by forking another. */
export const forksOf = (quark: Code) =>
  quark.agents.opened.filter((agent) => agent.origin !== undefined);

/** The thread's membership, its first unless said. */
export const membershipOf = (quark: Code, id: ThreadId, index = 0) =>
  Effect.map(threadOf(quark, id), (thread) => {
    const membership = thread.repositories[index];
    if (membership === undefined) throw new Error("no such membership");
    return membership;
  });

/** Waits until no setup runs for the membership, and answers it as its row says now. */
export const setupEnded = (quark: Code, id: ThreadId, membership: MembershipId) =>
  Effect.gen(function* () {
    yield* quark.until(threadsService.settingUp, (running) => running[membership] === undefined);
    const thread = yield* threadOf(quark, id);
    const found = thread.repositories.find((each) => each.id === membership);
    if (found === undefined) throw new Error("no such membership");
    return found;
  });

/** Starts a thread and waits for its first worktree's setup to end. */
export const startedThread = (quark: Code, repositoryId: RepositoryId, message = "Go") =>
  Effect.gen(function* () {
    const id = yield* start(quark, repositoryId, message);
    const membership = yield* setupEnded(quark, id, (yield* membershipOf(quark, id)).id);
    return { id, membership };
  });

/** Waits until Code lists the agent as open, and running a turn or at rest. */
export const running = (quark: Code, key: string, now: boolean) =>
  quark.until(threadsService.agents, (agents) => {
    const agent = agents[key];
    return agent?._tag === "open" && agent.running === now;
  });

/** A thread whose agent wrote `a.txt` in two turns, each checked at its start and end. */
export const twoTurns = (
  code: Effect.Success<ReturnType<typeof withRepository>>,
  message?: string,
) =>
  Effect.gen(function* () {
    const { id, membership } = yield* startedThread(code.quark, code.repository.id, message);
    const { agentKey } = yield* threadOf(code.quark, id);
    const folder = folderOf(code.quark, id, membership);
    for (let n = 1; n <= 2; n++) {
      yield* code.turn(agentKey, true);
      yield* code.quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= n * 2 - 1);
      writeFileSync(join(folder, "a.txt"), `turn ${n}\n`);
      yield* code.turn(agentKey, false);
      yield* code.quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= n * 2);
    }
    return { id, membership, folder, agentKey };
  });

/** A membership's worktree folder, by the name it was given when it joined. */
export const folderOf = (quark: Code, thread: ThreadId, membership: { readonly folder: string }) =>
  join(quark.dataDir, "t", thread, membership.folder);

export const portOf = (membership: Membership) => {
  if (membership.worktree._tag !== "present")
    throw new Error(`its worktree is ${membership.worktree._tag}`);
  return membership.worktree.port;
};

/** Reads Code's database as it is now. */
export const inStore = <A>(quark: Code, work: (db: Database.Database) => A) => {
  const db = new Database(join(quark.dataDir, STORE_FILE), { readonly: true });
  try {
    return work(db);
  } finally {
    db.close();
  }
};

/** Settles a thread by hand. Its worktrees are left alone until the test
 * moves the clock past the settle's undo time. */
export const settled = (quark: Code, id: ThreadId) =>
  quark.call(threadListService.settle, { threadId: id });

/** Settles and waits for the worktree actions after Undo. */
export const settledWorktrees = (quark: Code, id: ThreadId) =>
  Effect.gen(function* () {
    yield* settled(quark, id);
    yield* TestClock.adjust(SETTLE_UNDO_MS);
    yield* quark.until(
      threadsService.threads,
      (threads) =>
        threads
          .find((thread) => thread.id === id)
          ?.repositories.every(
            ({ worktree }) => worktree._tag !== "present" || worktree.settling !== "pending",
          ) === true,
    );
  });

/** Sync work on a repository waited to its end: Git's `command` is held
 * until the lane shows the work, so the wait can't end on the lane's idle
 * before it began. */
export const holding = (command: "fetch" | "clone") => {
  let held: Deferred.Deferred<void> | undefined;
  const outside: Outside = {
    gitWaits: (args) =>
      args[0] === command && held !== undefined ? Deferred.await(held) : undefined,
  };
  const through = <E>(quark: Code, id: RepositoryId, ask: Effect.Effect<void, E>) =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      held = gate;
      yield* ask;
      yield* quark.until(repositoriesService.progress, (progress) =>
        progress.some((each) => each.repositoryId === id),
      );
      held = undefined;
      yield* Deferred.succeed(gate, undefined);
      yield* quark.until(repositoriesService.progress, (progress) => progress.length === 0);
    });
  return { outside, through };
};

/** Fetching a repository again (Try again), waited to its end. */
export const refetching = () => {
  const { outside, through } = holding("fetch");
  const refetch = (quark: Code, id: RepositoryId) =>
    through(quark, id, quark.call(repositoriesService.retry, { id }));
  return { outside, refetch };
};
