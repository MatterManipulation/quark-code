// What the tests share: real Git in temporary repositories, removed with the
// test's scope, and stand-ins for Trust, hosts and Matter's Poller.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Poller } from "@matter/sdk/backend";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";
import { Caught } from "../../src/domain/coded.ts";
import { Git } from "../../src/domain/git/git.ts";
import type { Credential } from "../../src/domain/hosts/api.ts";
import { Http } from "../../src/domain/hosts/http.ts";
import { type ProgramOptions, Programs } from "../../src/domain/programs.ts";
import { PORTS, Worktree } from "../../src/domain/thread.ts";
import { Trust } from "../../src/domain/trust.ts";
import { nodePrograms, ProgramNotStarted } from "./node-programs.ts";

/** A `Trust` whose commands answer as `trusts` says, with every clone made
 * from the address it names and its own settings trusted as `settings` says. */
export const trustOf = (
  trusts: Trust["Service"]["trusts"],
  settings: () => boolean = () => false,
) =>
  Layer.succeed(
    Trust,
    Trust.of({
      trusts,
      madeFrom: () => Effect.succeed(true),
      settings: () => Effect.sync(() => (settings() ? EVERY : NONE)),
    }),
  );

const NONE: ReadonlySet<string> = new Set();
/** Every setting there could be. */
const EVERY: ReadonlySet<string> = new (class extends Set<string> {
  override has() {
    return true;
  }
})();

/** No repository trusted: neither its commands nor its clone's own settings. */
export const untrusted = trustOf(() => Effect.succeed(false));

/** Every repository trusted, its clone's own settings too. */
export const trusted = trustOf(
  () => Effect.succeed(true),
  () => true,
);

/** Git over real programs, checking each clone's own settings against
 * `trust`. Fresh: a layer is built once for everything a test provides, so
 * two of these would otherwise be one Git, on the first one's trust. */
export const gitOver = (trust: Layer.Layer<Trust>) =>
  Layer.fresh(Git.layer).pipe(Layer.provide(trust), Layer.provideMerge(nodePrograms));

export const gitLayer = gitOver(untrusted);
export const trustedGitLayer = gitOver(trusted);
/** Git over a Trust that trusts the repository and exactly `digests` of its own. */
export const gitTrusting = (digests: ReadonlySet<string>) =>
  gitOver(
    Layer.succeed(
      Trust,
      Trust.of({
        trusts: () => Effect.succeed(true),
        madeFrom: () => Effect.succeed(true),
        settings: () => Effect.succeed(digests),
      }),
    ),
  );

/** A point a test holds Code at: `wait` says it was reached, then goes on once
 * the test gives `release`. */
export const heldPoint = Effect.gen(function* () {
  const reached = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  const wait = Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release));
  return { reached, release, wait };
});

/** A folder of its own, removed when the scope ends. */
export const tempDir = Effect.acquireRelease(
  Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "code-domain-")))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);

export const IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

/** The test's own hand in a repository: plain Git, never Code's, with no
 * hook and nothing signed. */
const runGit = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
      "-c",
      "commit.gpgSign=false",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...IDENTITY, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" },
    },
  );

/** `runGit` as a step of a test. */
export const sh = (cwd: string, ...args: string[]) => Effect.sync(() => runGit(cwd, ...args));

export const write = (root: string, files: Readonly<Record<string, string>>) =>
  Effect.sync(() => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
  });

const DOMAIN_REPO_TEMPLATES_KEY = Symbol.for("@matter/code/test/domainRepoTemplates");
const domainRepoTemplates = globalThis as { [DOMAIN_REPO_TEMPLATES_KEY]?: Map<string, string> };
const MAX_DOMAIN_REPO_TEMPLATES = 32;

interface Identified {
  /** Whether the repository names its own user, as a clone copies one. */
  readonly named?: boolean;
}

function firstCommit(dir: string, files: Readonly<Record<string, string>>, named: boolean) {
  runGit(dir, "init", "--quiet", "--initial-branch=main");
  if (named) {
    runGit(dir, "config", "user.name", "Test");
    runGit(dir, "config", "user.email", "test@example.invalid");
  }
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  runGit(dir, "add", "--all");
  runGit(dir, "commit", "--quiet", "-m", "first");
}

function getDomainRepoTemplate(
  files: Readonly<Record<string, string>>,
  named: boolean,
): string | null {
  let cache = domainRepoTemplates[DOMAIN_REPO_TEMPLATES_KEY];
  if (cache === undefined) {
    cache = new Map();
    domainRepoTemplates[DOMAIN_REPO_TEMPLATES_KEY] = cache;
    const dirs = cache;
    process.once("exit", () => {
      for (const dir of dirs.values()) rmSync(dir, { recursive: true, force: true });
    });
  }
  const entries = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const key = JSON.stringify([named, entries]);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  if (cache.size >= MAX_DOMAIN_REPO_TEMPLATES) return null;
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "code-domain-tpl-")));
  try {
    firstCommit(dir, files, named);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  cache.set(key, dir);
  return dir;
}

/** A repository with one commit of `files` on `main`. */
export const repo = (
  files: Readonly<Record<string, string>> = { "README.md": "hello\n" },
  { named = true }: Identified = {},
) =>
  Effect.gen(function* () {
    const dir = yield* tempDir;
    const template = getDomainRepoTemplate(files, named);
    if (template !== null) {
      cpSync(template, dir, { recursive: true });
      return dir;
    }
    yield* Effect.sync(() => firstCommit(dir, files, named));
    return dir;
  });

/** A clone of `origin` as Code keeps one: `origin/HEAD` names the default branch. */
export const clone = (origin: string) =>
  Effect.gen(function* () {
    const dir = yield* tempDir;
    yield* sh(
      dir,
      "clone",
      "--quiet",
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      origin,
      "clone",
    );
    return join(dir, "clone");
  });

/** Real programs that run `note` as each has started. */
export const programsNoting = (
  note: (file: string, args: readonly string[], options?: ProgramOptions) => Effect.Effect<unknown>,
) =>
  Layer.effect(
    Programs,
    Effect.map(Effect.service(Programs), (real) =>
      Programs.of({
        command: (file, args, options) =>
          Effect.tap(real.command(file, args, options), () => note(file, args, options)),
      }),
    ),
  ).pipe(Layer.provide(nodePrograms));

/** An executable hook in the clone at `clone`. */
export const hook = (clone: string, name: string, script: string) => {
  const path = join(clone, ".git", "hooks", name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
};

/** Programs that also say when each one has started, for tests that move
 * the clock while a real program runs. */
export const signalledPrograms = Effect.gen(function* () {
  const started = yield* Deferred.make<void>();
  const layer = programsNoting((_, args) =>
    args.at(-1) === "--version" ? Effect.void : Deferred.succeed(started, undefined),
  );
  return { started, layer: Git.layer.pipe(Layer.provide(untrusted), Layer.provideMerge(layer)) };
});

/** Git whose first command matching `holds` waits, once started, to be let go. */
export const holding = (holds: (args: readonly string[]) => boolean) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const go = yield* Deferred.make<void>();
    let held = false;
    const programs = Layer.effect(
      Programs,
      Effect.map(Effect.service(Programs), (real) =>
        Programs.of({
          command: (file, args, options) => {
            if (held || !holds(args)) return real.command(file, args, options);
            held = true;
            return Effect.andThen(
              Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(go)),
              real.command(file, args, options),
            );
          },
        }),
      ),
    ).pipe(Layer.provide(nodePrograms));
    const git = Layer.fresh(Git.layer).pipe(Layer.provide([untrusted, programs]));
    return { started, go, git };
  });

/** A thread's worktree of `origin`, made with Git as Code would make it. */
export const worktreeOf = (origin: string, folder: string, name = "app") =>
  Effect.gen(function* () {
    const at = yield* clone(origin);
    const path = join(folder, name);
    const base = (yield* sh(at, "rev-parse", "origin/main")).trim();
    yield* sh(at, "worktree", "add", "--quiet", "-b", `code/${name}`, "--", path, base);
    return new Worktree({
      repositoryId: name,
      repository: name,
      clone: at,
      path,
      branch: `code/${name}`,
      base,
      start: null,
      port: PORTS.from,
    });
  });

/** The typed failure an exit ended in, for a test to read its fields. */
export const failureOf = <A, E>(exit: Exit.Exit<A, E>) => {
  const reason = Exit.isFailure(exit)
    ? exit.cause.reasons.find((each) => each._tag === "Fail")
    : undefined;
  if (reason?._tag !== "Fail") throw new Error(`Expected a failure, got ${String(exit)}`);
  return reason.error as E & { readonly _tag: string };
};

export interface Recorded {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  /** A file under `fixtures/`, or the body itself. */
  readonly file?: string;
  readonly body?: string;
  /** What the host waits for before it answers, so a test holds a request mid-way. */
  readonly wait?: Effect.Effect<void>;
  /** The answer to the next request of the same address, and on: a host
   * that changed between two requests. Its last answers every one after. */
  readonly after?: Recorded;
}

export interface Sent {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export const fixture = (file: string): string =>
  readFileSync(join(import.meta.dirname, "fixtures", file), "utf8");

/** Made-up sign-ins: no recorded answer needs a real one. */
export const GITHUB_TOKEN = "gho_test_token";
export const githubCredential: Credential = {
  host: "github.com",
  authorization: Redacted.make(`Bearer ${GITHUB_TOKEN}`),
  secrets: [Redacted.make(GITHUB_TOKEN)],
};
export const bitbucketCredential: Credential = {
  host: "bitbucket.org",
  authorization: Redacted.make("Basic dGVzdA=="),
  secrets: [Redacted.make("dGVzdA==")],
};

/** A client answering `answers[method + " " + url]` (or `answers[url]` for a
 * GET; `POST <url>#<name>` for a named GraphQL operation; `<url> <accept>`
 * for an answer in another form), and the requests it was sent, in order. */
export const replay = (answers: Readonly<Record<string, Recorded | string>>) => {
  const sent: Sent[] = [];
  const answeredBefore = new Map<Recorded | string, number>();
  const layer = Layer.succeed(Http, {
    send: (request, maxBytes, past = "fail") => {
      const body = request.body === undefined ? undefined : JSON.parse(request.body);
      sent.push({ method: request.method, url: request.url, headers: request.headers, body });
      // A named GraphQL operation may have an answer of its own: `POST <url>#<name>`.
      const operation = /^(?:query|mutation)\s+(\w+)/.exec(
        typeof body?.query === "string" ? body.query : "",
      )?.[1];
      // A search may have an answer of its own: `POST <url>#<name> <q>`.
      const q: unknown = body?.variables?.q;
      // An answer in another form (a diff, a raw file) may have one of its own: `<url> <accept>`.
      const accept = request.headers.accept;
      const found =
        (operation === undefined || typeof q !== "string"
          ? undefined
          : answers[`${request.method} ${request.url}#${operation} ${q}`]) ??
        (accept === undefined
          ? undefined
          : answers[`${request.method} ${request.url} ${accept}`]) ??
        (accept === undefined || request.method !== "GET"
          ? undefined
          : answers[`${request.url} ${accept}`]) ??
        (operation === undefined
          ? undefined
          : answers[`${request.method} ${request.url}#${operation}`]) ??
        answers[`${request.method} ${request.url}`] ??
        (request.method === "GET" ? answers[request.url] : undefined);
      if (found === undefined)
        return Effect.die(new Error(`No recorded answer for ${request.method} ${request.url}`));
      let answer: Recorded = typeof found === "string" ? { file: found } : found;
      const asked = answeredBefore.get(found) ?? 0;
      answeredBefore.set(found, asked + 1);
      for (let turn = 0; turn < asked && answer.after !== undefined; turn += 1)
        answer = answer.after;
      const text = answer.file === undefined ? (answer.body ?? "") : fixture(answer.file);
      // As the real client refuses an answer past the limit it was given, or cuts it there.
      const over = Buffer.byteLength(text) > maxBytes;
      if (over && past === "fail")
        return Effect.fail(new Caught({ cause: new Error("The answer passed its limit") }));
      const read = over ? Buffer.from(text).subarray(0, maxBytes).toString("utf8") : text;
      return Effect.andThen(
        answer.wait ?? Effect.void,
        Effect.succeed({
          status: answer.status ?? 200,
          headers: answer.headers ?? {},
          text: read,
          ...(over ? { cut: true as const } : {}),
        }),
      );
    },
  });
  return { layer, sent };
};

/** Matter's pace while no window shows, for a check that tells no one: it
 * runs only when checked now. */
export const paused = Layer.succeed(Poller, {
  every: (_gap, check) => Effect.succeed(Effect.scoped(check)),
});

/** Matter's pace with nothing of the quark on screen: a pace that tells
 * someone what changed (`tell`), or keeps shared work current (`unseen`),
 * runs a check `gap` after each one ends; any other runs only when checked
 * now. Never two checks at once. */
export const offScreen = Layer.succeed(Poller, {
  every: (gap, check, tell, unseen) =>
    Effect.gen(function* () {
      const one = yield* Semaphore.make(1);
      let last: Exit.Exit<unknown, unknown> | undefined;
      const run = one.withPermits(1)(
        Effect.gen(function* () {
          const now = yield* Effect.exit(Effect.scoped(check));
          if (tell !== undefined) yield* tell(now as never, last as never);
          last = now;
          return yield* now;
        }),
      );
      if (tell !== undefined || unseen === true)
        yield* Effect.forkScoped(
          Effect.forever(Effect.andThen(Effect.sleep(gap), Effect.exit(run))),
        );
      return run;
    }),
});

/** Matter's pace as `Poller.every` keeps it: a check at once, then `gap`
 * after each one ends, failed or not; checked now, it runs once more. */
export const pace = Layer.succeed(Poller, {
  every: (gap, check) =>
    Effect.forkScoped(
      Effect.forever(Effect.andThen(Effect.exit(Effect.scoped(check)), Effect.sleep(gap))),
    ).pipe(Effect.as(Effect.scoped(check))),
});

/** Real Git, with the Windows command-line ceiling enforced on Linux too. */
export const windowsGitLayer = Git.layer.pipe(
  Layer.provide(untrusted),
  Layer.provideMerge(
    Layer.effect(
      Programs,
      Effect.gen(function* () {
        const real = yield* Programs;
        return Programs.of({
          command: (file, args, options) =>
            [file, ...args].reduce((size, arg) => size + arg.length + 3, 0) > 32767
              ? Effect.fail(
                  new ProgramNotStarted({
                    command: file,
                    cause: new Error("Windows command line exceeds 32767 characters"),
                  }),
                )
              : real.command(file, args, options),
        });
      }),
    ).pipe(Layer.provide(nodePrograms)),
  ),
);
