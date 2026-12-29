// What the pull request tests share: Code with a thread whose pull request
// 15001 it made on GitHub, and Matter's pace moved on until a read lands.
import { execFileSync } from "node:child_process";
import type { PersonOptions } from "@matter/testing";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { prKey } from "../../src/domain/prs/model.ts";
import { gitService, lastSaidOf } from "../../src/git/service.ts";
import { fixture, write } from "../domain/testing.ts";
import { openPulls, PULLS, threadIn, withGitHub } from "../git/git-testing.ts";
import type { Outside } from "../harness.ts";

export const REF = {
  repo: { host: "github.com", owner: "acme", name: "app" },
  number: 15001,
} as const;
export const KEY = prKey(REF);

/** Code with a thread whose pull request 15001 it made, GitHub answering
 * from `answers`, which a test may change. */
export const withPr = (
  answers: NonNullable<Outside["answers"]>,
  outside: Outside = {},
  person: PersonOptions = {},
) =>
  Effect.gen(function* () {
    Object.assign(answers, {
      [openPulls("code/fix-login")]: { body: "[]" },
      [`POST ${PULLS}`]: "github/pull-15001.json",
    });
    return yield* withPrOn(yield* withGitHub({ ...outside, answers }, person));
  });

/** Commits and pushes `files` in `worktree` via plain Git so PR test setup
 * skips the 50+ Git subprocesses of `looked` + `gitService.commit` + `push`
 * (which `test/git/` tests directly). */
const commitAndPush = (
  worktree: string,
  gitConfig: string,
  files: Readonly<Record<string, string>>,
  message: string,
) =>
  Effect.gen(function* () {
    yield* write(worktree, files);
    const run = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: worktree,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          GIT_CONFIG_GLOBAL: gitConfig,
          LC_ALL: "C",
          GIT_TERMINAL_PROMPT: "0",
        },
      }).trim();
    run("add", "--all");
    run("commit", "--quiet", "-m", message);
    const commit = run("rev-parse", "HEAD");
    const branch = run("symbolic-ref", "--short", "HEAD");
    run("push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
    return { commit, branch };
  });

/** In Code as `code` started it, a thread whose pull request Code made. */
export const withPrOn = <C extends Effect.Success<ReturnType<typeof withGitHub>>>(code: C) =>
  Effect.gen(function* () {
    const { quark, repository } = code;
    const { at, worktree } = yield* threadIn(quark, repository.id);
    const { commit } = yield* commitAndPush(
      worktree,
      code.gitConfig,
      { "a.txt": "two\n" },
      "Fix it",
    );
    yield* quark.call(gitService.createPr, {
      ...at,
      head: commit,
      title: "Fix the login",
      body: "",
      draft: false,
    });
    return { ...code, at, worktree };
  });

/** Moves Matter's pace on until the snapshot holds a read of the pull request that `holds`. */
export const readUntil = (
  quark: Effect.Success<ReturnType<typeof withGitHub>>["quark"],
  holds: (state: string | undefined) => boolean,
  key = KEY,
) =>
  Effect.gen(function* () {
    yield* TestClock.adjust("1 minute");
    return yield* quark.until(gitService.prStatuses, (all) => holds(lastSaidOf(all[key])?.state));
  });

/** Moves Matter's pace on, ten seconds at a time, until the lane has read
 * the pull request again: a pace that started again behind a call (a Watch
 * going on) waits its own minute, from whenever it started. */
export const readAgain = (
  quark: Effect.Success<ReturnType<typeof withGitHub>>["quark"],
  key = KEY,
) =>
  Effect.gen(function* () {
    const readAt = Effect.map(quark.read(gitService.prStatuses), (all) => all[key]?.readAt ?? null);
    const before = yield* readAt;
    for (let steps = 0; steps < 60; steps += 1) {
      yield* TestClock.adjust("10 seconds");
      yield* Effect.promise(() => new Promise((done) => setTimeout(done, 2)));
      if ((yield* readAt) !== before) return;
    }
    throw new Error("The lane never read the pull request again");
  });

/** Waits for what Code does after a read it was told, which no window
 * waits on: `holds` checked as real time passes, failing past ten seconds. */
export const eventually = (holds: () => boolean | Effect.Effect<boolean>, what: string) =>
  Effect.gen(function* () {
    const check = Effect.suspend(() => {
      const now = holds();
      return typeof now === "boolean" ? Effect.succeed(now) : now;
    });
    for (let tries = 0; tries < 5000; tries += 1) {
      if (yield* check) return;
      yield* Effect.promise(() => new Promise((done) => setTimeout(done, 2)));
    }
    throw new Error(`Never happened: ${what}`);
  });

/** In Code as `code` started it, another thread of the same repository with
 * pull request `number` of its own, open at its pushed commit, GitHub
 * answering for it from `answers`. */
export const anotherPr = <C extends Effect.Success<ReturnType<typeof withGitHub>>>(
  code: C,
  answers: Record<string, unknown>,
  number: number,
) =>
  Effect.gen(function* () {
    const { quark, repository } = code;
    const { at, worktree } = yield* threadIn(quark, repository.id);
    const { commit, branch } = yield* commitAndPush(
      worktree,
      code.gitConfig,
      { [`pr-${number}.txt`]: `${number}\n` },
      "More",
    );
    const pull = JSON.parse(fixture("github/pull-15001.json"));
    const body = JSON.stringify({
      ...pull,
      number,
      html_url: `https://github.com/acme/app/pull/${number}`,
      head: { ...pull.head, sha: commit, ref: branch },
    });
    const API = "https://api.github.com/repos/acme/app";
    Object.assign(answers, {
      [openPulls(branch)]: { body: "[]" },
      [`POST ${PULLS}`]: { body },
      [`${API}/pulls/${number}`]: { body },
      [`${API}/commits/${commit}/check-runs?per_page=100`]: { body: '{"check_runs":[]}' },
      [`${API}/commits/${commit}/status?per_page=100`]: { body: '{"statuses":[]}' },
      [`${API}/issues/${number}/comments?per_page=100`]: { body: "[]" },
      [`${API}/pulls/${number}/comments?per_page=100`]: { body: "[]" },
      [`${API}/pulls/${number}/reviews?per_page=100`]: { body: "[]" },
      [`PUT ${PULLS}/${number}/merge`]: { body: "{}" },
    });
    yield* quark.call(gitService.createPr, {
      ...at,
      head: commit,
      title: `Pull request ${number}`,
      body: "",
      draft: false,
    });
    return { at, head: commit };
  });
