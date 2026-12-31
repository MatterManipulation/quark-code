// Git, as every service of Code runs it: exact arguments, no shell, no
// terminal, a deadline, an output limit, and a coded failure for each way it
// can fail.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { inLane, makeLanes } from "../lanes.ts";
import { type NotStarted, Programs } from "../programs.ts";
import { Trust } from "../trust.ts";
import { withoutUserinfo } from "../userinfo.ts";
import {
  classify,
  FolderMissing,
  GitFailed,
  type GitFailure,
  GitHooksPathUnusable,
  GitNotStarted,
  GitOutputTooLarge,
  GitSettingsUntrusted,
  GitTimeout,
  GitUnavailable,
} from "./failures.ts";
import { folderOf, hooksArePersons, hooksIn, shownFolder } from "./hooks.ts";
import {
  LIST_SETTINGS,
  namesOf,
  type OwnSetting,
  originsFrom,
  ownSettingsFrom,
  parseOwn,
} from "./settings.ts";

const isWindows = process.platform === "win32";

/**
 * Settings ahead of every command. No hook runs, the person's global ones
 * included, so a repository can't run code through Code, and nothing is
 * signed; the `ext::` transport, which runs a command named in the URL, stays
 * refused; nothing Git starts detaches from the program's group (an
 * fsmonitor daemon, background maintenance), so it all ends with it; nothing
 * may prompt, as no one would answer; Windows paths may pass 260 characters;
 * a repository nested in a worktree isn't looked into by default (see
 * `NOT_INTO_NESTED`, which is what holds).
 * A command run `asPerson` (a commit) keeps the person's hooks and signing.
 */
const SAFETY = [
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "diff.ignoreSubmodules=all",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "gc.autoDetach=false",
  "-c",
  "maintenance.autoDetach=false",
  "-c",
  "credential.interactive=false",
  ...(isWindows ? ["-c", "core.longpaths=true"] : []),
];
/** Git tidies a clone behind a commit, fetch or merge once it holds some 6,700
 * loose objects, and the command ends only after: seconds, each time, in a
 * large one. None of Code's does, the person's own included (and what their
 * hooks run): Code tidies on its own, with nobody waiting (`sync/tidy.ts`).
 * The first setting stops Git's own; the second, a hook's `git gc --auto`. */
const NO_TIDYING = ["-c", "maintenance.auto=false", "-c", "gc.auto=0"];

/** History as it is, for the reads that decide whose a commit is: where a
 * clone came from (`sync/clone-files.ts`), and what only a clone holds
 * (Clone again's guard, Remove's card). No replace ref
 * (`GIT_NO_REPLACE_OBJECTS`, as `--no-replace-objects`) and no grafts file,
 * either of which could make a commit only there look like the remote's.
 * Every other command reads the repository as the person's own Git does. */
export const RAW_HISTORY = {
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_GRAFT_FILE: isWindows ? "NUL" : "/dev/null",
} as const;

/** A repository nested in a worktree has settings of its own, and looking
 * into it (is it changed?) runs its filters. The setting above is only a
 * default, which `.gitmodules`, a plain file in the worktree, overrides
 * (`ignore = none`); the flag on the command itself is what nothing in the
 * worktree can undo. So every command that compares a worktree's files
 * carries it, put there here and never by its caller. */
const NOT_INTO_NESTED = "--ignore-submodules=all";

/** What a subcommand is to the rules here. */
type Use =
  /** Compares a worktree's files: it carries `NOT_INTO_NESTED`. */
  | "compares"
  /** Reads refs, objects, an index or configuration. */
  | "reads"
  /** Writes refs, objects, an index or a worktree's files. */
  | "writes"
  /** Talks to a remote, through Git's own sign-in: it ends on silence. */
  | "remote"
  /** The person's own: run as them (`asPerson`), their hooks and signing
   * applying; nothing else is. */
  | "person";

/**
 * Every Git subcommand Code runs, with what it is. `Git.run` runs no other:
 * one missing here is a defect at its call, so a new one is decided where it
 * is added (does it compare a worktree's files, talk to a remote, run as the
 * person?), never let through by default.
 */
export const SUBCOMMANDS = {
  "--version": "reads",
  status: "compares",
  diff: "compares",
  "diff-files": "compares",
  "cat-file": "reads",
  "check-attr": "reads",
  "check-ref-format": "reads",
  config: "reads",
  // Trees alone, never a worktree's files.
  "diff-tree": "reads",
  "for-each-ref": "reads",
  "ls-files": "reads",
  "ls-tree": "reads",
  // A branch's commits by `--format`, or the paths they touched (`--name-only`,
  // `diffs/authored.ts`): never a patch, and no signature checked.
  log: "reads",
  "merge-base": "reads",
  "rev-list": "reads",
  "rev-parse": "reads",
  "show-ref": "reads",
  "symbolic-ref": "reads",
  add: "writes",
  "commit-tree": "writes",
  /** Code's own tidying of a clone (`sync/tidy.ts`), by the person's settings for it. */
  maintenance: "writes",
  init: "writes",
  mktree: "writes",
  "read-tree": "writes",
  reset: "writes",
  switch: "writes",
  "update-index": "writes",
  "update-ref": "writes",
  worktree: "writes",
  "write-tree": "writes",
  clone: "remote",
  fetch: "remote",
  /** A folder given to add: whether Git finds a repository there to clone.
   * A clone's own remote: which tags it has. */
  "ls-remote": "remote",
  remote: "remote",
  /** A trusted code.json's `submodules`: it clones them in a new worktree. */
  submodule: "remote",
  commit: "person",
  push: "person",
  merge: "person",
} as const satisfies Record<string, Use>;

/** A clone advances without hooks, auto-stashing or ignored-file overwrites. */
export const CLONE_FAST_FORWARD = [
  "merge",
  "--ff-only",
  "--no-overwrite-ignore",
  "--no-autostash",
  "--quiet",
  "--",
] as const;

/** The kinds that end on silence rather than at a total. */
const endsOnSilence = (kind: GitKind) => KINDS[kind].silence !== undefined;

/** Where the subcommand is in `args`: after the settings a call puts ahead of it. */
const subcommandAt = (args: readonly string[]) => {
  let at = 0;
  while (args[at] === "-c") at += 2;
  return at;
};

const purposeOf = (command: string | undefined): Use | undefined =>
  command !== undefined && Object.hasOwn(SUBCOMMANDS, command)
    ? SUBCOMMANDS[command as keyof typeof SUBCOMMANDS]
    : undefined;

/** Why Git didn't start, as Matter says it. Only no such program is Git
 * not installed; any other reason is said as it is, with Try again. */
const notStarted = (command: string, cause: NotStarted) =>
  cause.reason === "COMMAND_NOT_FOUND"
    ? new GitUnavailable({ command, cause })
    : new GitNotStarted({ command, reason: cause.message });

/** Why `args` can't run as `call` says, when they can't: a bug at the call. */
const misuse = (args: readonly string[], call: GitCall): string | undefined => {
  const command = args[subcommandAt(args)];
  // This exact fast-forward form updates only a clean clone, with hooks and
  // signing off. Every other merge is the person's action, with their hooks.
  const at = subcommandAt(args);
  const fastForward =
    args.length === at + CLONE_FAST_FORWARD.length + 1 &&
    CLONE_FAST_FORWARD.every((arg, index) => args[at + index] === arg);
  const use = fastForward ? "writes" : purposeOf(command);
  if (use === undefined) return `Code runs no git ${command}: add it to SUBCOMMANDS with its use`;
  if ((use === "person") !== (call.asPerson === true))
    return `git ${command} ${use === "person" ? "runs only" : "never runs"} as the person`;
  if (use === "remote" && !endsOnSilence(call.kind ?? "read"))
    return `git ${command} talks to a remote, so its kind ends on silence`;
  return undefined;
};

/** `args` with the flag after its subcommand, when it is one that compares
 * a worktree's files. Settings a call puts ahead of its subcommand stay ahead. */
const guarded = (args: readonly string[]): readonly string[] => {
  const at = subcommandAt(args);
  return purposeOf(args[at]) === "compares"
    ? [...args.slice(0, at + 1), NOT_INTO_NESTED, ...args.slice(at + 1)]
    : args;
};

const NO_HOOKS = [
  "-c",
  `core.hooksPath=${isWindows ? "NUL" : "/dev/null"}`,
  "-c",
  "commit.gpgSign=false",
  "-c",
  "tag.gpgSign=false",
];

/** Commands that see the person's own settings for tidying: Code's tidying,
 * and what asks for them. */
const TIDYING_AS_SET = new Set(["maintenance", "config"]);

/** The settings Code puts ahead of `args`. */
const settingsFor = (args: readonly string[], call: GitCall) => [
  ...SAFETY,
  ...(TIDYING_AS_SET.has(args[subcommandAt(args)] ?? "") ? [] : NO_TIDYING),
  ...(call.asPerson ? [] : NO_HOOKS),
];

/** How long each kind of command may take: in all (`timeout`), and with
 * nothing heard from it (`silence`), for one that talks to a remote, which
 * may take long in all and is ended once it goes quiet. */
export type GitKind = "read" | "write" | "fetch" | "clone" | "commit" | "push" | "tidy";
const KINDS: Readonly<
  Record<
    GitKind,
    {
      readonly timeout?: Duration.Duration;
      readonly silence?: Duration.Duration;
      readonly interruptible: boolean;
    }
  >
> = {
  read: { timeout: Duration.seconds(60), interruptible: true },
  write: { timeout: Duration.seconds(120), interruptible: false },
  fetch: { silence: Duration.minutes(5), interruptible: true },
  clone: { silence: Duration.minutes(15), interruptible: true },
  /** The person's own commit, which their hooks or a signing prompt may hold:
   * ended with its caller too, since it works on a private index and Git
   * moves HEAD in one step. */
  commit: { timeout: Duration.minutes(10), interruptible: true },
  /** The person's own push: ended on silence as a fetch is, and at ten
   * minutes whatever, since their pre-push hook may hold it; ended with its
   * caller too, since the remote moves a ref in one step. */
  push: { silence: Duration.minutes(5), timeout: Duration.minutes(10), interruptible: true },
  /** Nobody waits for it, and one ended early begins again from nothing. */
  tidy: { timeout: Duration.hours(1), interruptible: true },
};

/** Git commands run at once. Matter refuses a quark's 33rd program, and setups,
 * scripts and `gh` need places too. */
const AT_ONCE = 16;

/** What each stream keeps at most, unless a call says less. */
export const OUTPUT_LIMIT = 32 * 1024 * 1024;
/** What of Git's error output a failure carries. */
const FAILURE_OUTPUT = 4096;

export interface GitCall {
  readonly cwd: string;
  /** The repository whose clone or worktree `cwd` is. Its own settings are
   * checked before the command (`settings.ts`): beyond the plain ones and
   * not the person's trusted ones, the command is refused and never starts.
   * `null` only where no clone's settings can apply: a folder Code is cloning
   * into or has just made. */
  readonly repository: string | null;
  /** A read is cancelled with its caller; a write runs to its end or its
   * deadline, since Git ended midway leaves its lock files behind. */
  readonly kind?: GitKind;
  /** Such as GIT_INDEX_FILE, for a private index. */
  readonly env?: Readonly<Record<string, string>>;
  readonly limit?: number;
  /** What the command reads from its input (`--stdin`); none otherwise. */
  readonly input?: string;
  /** Exit codes that are answers, not failures (as 1 is for `merge-base --is-ancestor`). */
  readonly ok?: readonly number[];
  /** The person's hooks and signing apply, as they do in their terminal. */
  readonly asPerson?: boolean;
  /** Hears each line Git prints about its progress, as it prints it. */
  readonly progress?: (line: string) => Effect.Effect<void>;
}

export interface GitVersion {
  readonly text: string;
  readonly followsRemoteHead: boolean;
}

export interface Ran {
  readonly code: number;
  readonly stdout: Uint8Array;
  /** What Git said as it ran, for a call that reads a failure's words
   * itself (`ok`): a hook's output, a remote's refusal. */
  readonly stderr: Uint8Array;
}

/** The subcommand and its first argument, without a URL's userinfo. */
export const summary = (args: readonly string[]) =>
  `git ${args
    .slice(subcommandAt(args), subcommandAt(args) + 2)
    .map(withoutUserinfo)
    .join(" ")}`;

/** What Git said went wrong, without the line a clone starts with, which
 * names only the folder Code is cloning into. */
export const reasonOf = (stderr: string) =>
  stderr
    .split("\n")
    .filter((line) => !/^Cloning into '.*'\.\.\.\s*$/.test(line))
    .join("\n")
    .trim();

const decoder = new TextDecoder();
export const text = (bytes: Uint8Array) => decoder.decode(bytes);

/** Passing a stream's bound fails immediately, ending the scoped process tree. */
const collect = (stream: Stream.Stream<Uint8Array>, limit: number, command: string) =>
  Effect.gen(function* () {
    const chunks: Uint8Array[] = [];
    let size = 0;
    yield* Stream.runForEach(stream, (chunk) => {
      size += chunk.length;
      if (size > limit) return Effect.fail(new GitOutputTooLarge({ command, limit }));
      chunks.push(chunk);
      return Effect.void;
    });
    return Buffer.concat(chunks);
  });

/** Each folder's settings as Git listed them and each gate verdict for the
 * work of one `Git.listingOnce`, kept for that work alone. */
interface LookCache {
  readonly listings: Ref.Ref<HashMap.HashMap<string, Effect.Effect<Ran, GitFailure>>>;
  readonly gates: Ref.Ref<HashMap.HashMap<string, Effect.Effect<void, GitFailure>>>;
}

class Listings extends Context.Service<Listings, LookCache>()("@matter/code/GitListings") {}

const CONFIG_CACHE_MAX = 256;
const CONFIG_MAX_BYTES = 64 * 1024;
/** Conservative guard: any config containing `include` (including `[include]` /
 * `[includeIf]`) bypasses the byte-verified digest cache and runs Git directly. */
const MAY_INCLUDE = /include/i;

/** Reads a plain non-symlink file up to `limit` bytes; `null` if absent (`ENOENT`),
 * `undefined` if symlink, directory, oversized, or unreadable (fail-closed). */
async function readPlainFile(
  path: string,
  limit: number,
  optional: boolean,
): Promise<Buffer | null | undefined> {
  try {
    const stat = await lstat(path);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > limit) return undefined;
    return await readFile(path);
  } catch (error) {
    if (optional && error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    return undefined;
  }
}

/** Byte-verified SHA-256 fingerprint of a clone or worktree's own local and
 * worktree Git config files. Returns `null` (forcing a real `git config --list`
 * spawn) on any symlink, missing `.git`, `include` directive, or read error. */
async function configFingerprint(cwd: string): Promise<string | null> {
  try {
    const dotGitPath = join(cwd, ".git");
    const dotGitStat = await lstat(dotGitPath);
    if (dotGitStat.isSymbolicLink()) return null;
    let gitDir: string;
    if (dotGitStat.isDirectory()) {
      gitDir = dotGitPath;
    } else if (dotGitStat.isFile() && dotGitStat.size <= 4096) {
      const pointer = (await readFile(dotGitPath, "utf8")).trim();
      const match = /^gitdir:\s*(.+)$/.exec(pointer);
      if (match === null || match[1] === undefined) return null;
      gitDir = resolve(cwd, match[1].trim());
      const gitDirStat = await lstat(gitDir);
      if (gitDirStat.isSymbolicLink() || !gitDirStat.isDirectory()) return null;
    } else {
      return null;
    }
    const commonBytes = await readPlainFile(join(gitDir, "commondir"), 4096, true);
    if (commonBytes === undefined) return null;
    let commonDir: string;
    if (commonBytes === null) {
      commonDir = gitDir;
    } else {
      const raw = commonBytes.toString("utf8").replace(/\r?\n$/, "");
      // Git strips only trailing newlines from `commondir`, preserving spaces; fail closed on whitespace edges.
      if (raw.length === 0 || raw !== raw.trim()) return null;
      commonDir = resolve(gitDir, raw);
    }
    if (commonDir !== gitDir) {
      const commonStat = await lstat(commonDir);
      if (commonStat.isSymbolicLink() || !commonStat.isDirectory()) return null;
    }
    const [commonConfig, worktreeConfig] = await Promise.all([
      readPlainFile(join(commonDir, "config"), CONFIG_MAX_BYTES, false),
      readPlainFile(join(gitDir, "config.worktree"), CONFIG_MAX_BYTES, true),
    ]);
    if (commonConfig === undefined || commonConfig === null || worktreeConfig === undefined)
      return null;
    if (
      MAY_INCLUDE.test(commonConfig.toString("latin1")) ||
      (worktreeConfig !== null && MAY_INCLUDE.test(worktreeConfig.toString("latin1")))
    )
      return null;
    const hash = createHash("sha256");
    hash.update(gitDir).update("\0").update(commonDir).update("\0").update(commonConfig);
    if (worktreeConfig !== null) hash.update("\0w\0").update(worktreeConfig);
    return hash.digest("hex");
  } catch {
    return null;
  }
}

export class Git extends Context.Service<
  Git,
  {
    /** Read lazily on first access and cached; a failed probe remains a visible failure. */
    readonly version: Effect.Effect<GitVersion, GitFailure>;
    /** What the person trusts of the clone or worktree at `cwd`, as it is
     * now: its settings of its own beyond the plain ones, and the hook files
     * the person's own commit and push would run (`hooks.ts`). */
    readonly settings: (
      cwd: string,
      repository: string,
    ) => Effect.Effect<readonly OwnSetting[], GitFailure>;
    /** Refuses as the person's own command (`asPerson`) would be refused at
     * `cwd`: asked before an act changes anything ahead of that command (a
     * commit's new branch), so a refusal there leaves the worktree as it was. */
    readonly asPerson: (cwd: string, repository: string) => Effect.Effect<void, GitFailure>;
    /** Runs one command and answers its exit code and output. */
    readonly run: (args: readonly string[], call: GitCall) => Effect.Effect<Ran, GitFailure>;
    /** Runs one command and answers what it printed, as text. */
    readonly read: (args: readonly string[], call: GitCall) => Effect.Effect<string, GitFailure>;
    /** Runs `work` once no other work of Code's holds the repository whose
     * Git directory is `gitDir`: its worktrees share it, so Code changes one
     * repository one step at a time, but for the person's own commands
     * (`serialAsPerson`). Holds never nest. */
    readonly serial: (
      gitDir: string,
    ) => <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /** Runs `work`, the person's own commit, push or merge in a worktree, once
     * no other of those runs in that repository: their hooks may share what is
     * in it (lint-staged keeps a backup in its stash). A turn apart from
     * `serial`'s: a hook or the network can take minutes, and a new worktree
     * or a fetch doesn't wait for it; a worktree's setup does, before it runs. */
    readonly serialAsPerson: (
      gitDir: string,
    ) => <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /** Runs `work`, one look that asks Git many times, with each folder's
     * settings listed once for all of it: a setting added meanwhile is seen
     * by the next look, never by this one. Nothing listed outlives `work`,
     * and a look inside it lists anew. A look is commands run back to back
     * in one place, never across a wait. */
    readonly listingOnce: <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /** Runs `work` as part of the look under way, or as a look of its own:
     * for a few commands run back to back that a look may hold. */
    readonly inLook: <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("@matter/code/Git") {
  static readonly layer = Layer.effect(
    Git,
    Effect.gen(function* () {
      const programs = yield* Programs;
      const trust = yield* Trust;
      const lanes = yield* makeLanes<string>();
      const places = yield* Semaphore.make(AT_ONCE);

      const once = (args: readonly string[], call: GitCall, silence?: Duration.Input) =>
        Effect.scoped(
          Effect.gen(function* () {
            const command = summary(args);
            if (!existsSync(call.cwd)) return yield* new FolderMissing({ path: call.cwd });
            const program = yield* programs
              .command("git", [...settingsFor(args, call), ...guarded(args)], {
                cwd: call.cwd,
                ...(call.input === undefined ? {} : { input: call.input }),
                env: {
                  // The quark's environment names no repository of its own.
                  GIT_DIR: undefined,
                  GIT_WORK_TREE: undefined,
                  GIT_INDEX_FILE: undefined,
                  GIT_COMMON_DIR: undefined,
                  // `git config` alone reads this file in place of the
                  // repository's: the listing would check other settings
                  // than the command then reads.
                  GIT_CONFIG: undefined,
                  LC_ALL: "C",
                  GIT_TERMINAL_PROMPT: "0",
                  GIT_ASKPASS: "",
                  SSH_ASKPASS_REQUIRE: "never",
                  // A read takes no optional lock, so it never trips a write.
                  ...((call.kind ?? "read") === "read" ? { GIT_OPTIONAL_LOCKS: "0" } : {}),
                  // Outside any clone, Git looks for a repository in its folder
                  // alone: one above it (the person's home kept in Git, a
                  // folder given to add inside another repository) is never
                  // found, so none of its settings run before any trust.
                  ...(call.repository === null
                    ? { GIT_CEILING_DIRECTORIES: dirname(call.cwd) }
                    : {}),
                  ...call.env,
                },
              })
              .pipe(Effect.mapError((cause) => notStarted(command, cause)));
            const limit = call.limit ?? OUTPUT_LIMIT;
            const { progress } = call;
            // Git ends a progress line with a carriage return to write over it.
            const said =
              progress === undefined
                ? program.stderr
                : program.stderr.pipe(
                    Stream.tap((chunk) =>
                      Effect.forEach(text(chunk).split(/[\r\n]+/), progress, { discard: true }),
                    ),
                  );
            const activity = yield* Queue.make<void>({ capacity: 1, strategy: "sliding" });
            const heard = (stream: Stream.Stream<Uint8Array>) =>
              silence === undefined
                ? stream
                : stream.pipe(Stream.tap(() => Queue.offer(activity, undefined)));
            const output = Effect.all(
              [
                collect(heard(program.stdout), limit, command),
                collect(heard(said), OUTPUT_LIMIT, command),
                program.exited,
              ],
              { concurrency: "unbounded" },
            );
            const [stdout, stderr, ended] = yield* silence === undefined
              ? output
              : Effect.raceFirst(
                  output,
                  Effect.forever(
                    Queue.take(activity).pipe(
                      Effect.timeoutOrElse({
                        duration: silence,
                        orElse: () =>
                          Effect.fail(
                            new GitTimeout({ command, seconds: Duration.toSeconds(silence) }),
                          ),
                      }),
                    ),
                  ),
                );
            const code = ended.kind === "exited" ? ended.code : -1;
            if (code === 0 || call.ok?.includes(code)) return { code, stdout, stderr };
            const words = reasonOf(text(stderr)).slice(-FAILURE_OUTPUT);
            return yield* Effect.fail(classify(command, words, code));
          }),
        );

      /** One command to its end or its deadline, with no look at the
       * clone's settings first. */
      const unchecked = (args: readonly string[], call: GitCall) => {
        const kind = KINDS[call.kind ?? "read"];
        const work = Effect.interruptible(once(args, call, kind.silence));
        const { timeout } = kind;
        const timed =
          timeout === undefined
            ? work
            : Effect.timeoutOrElse(work, {
                duration: timeout,
                orElse: () =>
                  Effect.fail(
                    new GitTimeout({
                      command: summary(args),
                      seconds: Duration.toSeconds(timeout),
                    }),
                  ),
              });
        // The deadline still ends a write; its caller going away doesn't.
        const whole = kind.interruptible ? timed : Effect.uninterruptible(timed);
        // Its deadline begins once it has a place.
        return places.withPermits(1)(whole);
      };

      const configCache = new Map<string, { readonly fingerprint: string; readonly ran: Ran }>();

      /** Runs `LIST_SETTINGS`, or reuses the last verified listing for `cwd`
       * when `useCache` is true (non-`asPerson` checks that inspect only local
       * and worktree scopes) and every local/worktree config file is byte-for-byte
       * identical with no `include` directive. */
      const listConfig = (cwd: string, useCache: boolean) =>
        Effect.gen(function* () {
          if (!useCache) return yield* unchecked(LIST_SETTINGS, { cwd, repository: null });
          const fpBefore = yield* Effect.promise(() => configFingerprint(cwd));
          if (fpBefore !== null) {
            const cached = configCache.get(cwd);
            if (cached !== undefined && cached.fingerprint === fpBefore) {
              configCache.delete(cwd);
              configCache.set(cwd, cached);
              return cached.ran;
            }
          }
          const ran = yield* unchecked(LIST_SETTINGS, { cwd, repository: null });
          if (fpBefore !== null && ran.code === 0) {
            const fpAfter = yield* Effect.promise(() => configFingerprint(cwd));
            if (fpAfter === fpBefore) {
              configCache.delete(cwd);
              configCache.set(cwd, { fingerprint: fpBefore, ran });
              if (configCache.size > CONFIG_CACHE_MAX) {
                const oldest = configCache.keys().next().value;
                if (oldest !== undefined) configCache.delete(oldest);
              }
            }
          }
          return ran;
        });

      /** What Git lists of the settings at `cwd`: listed now, or once for
       * the look under way (`listingOnce`). */
      const listing = (cwd: string, useCache: boolean) =>
        Effect.flatMap(
          Effect.serviceOption(Listings),
          Option.match({
            onNone: () => listConfig(cwd, useCache),
            onSome: ({ listings }) =>
              Effect.gen(function* () {
                const key = useCache ? cwd : `fresh\0${cwd}`;
                const fresh = yield* Effect.cached(listConfig(cwd, useCache));
                // The first to ask lists them; whoever asks after it shares that listing.
                return yield* yield* Ref.modify(listings, (all) =>
                  Option.match(HashMap.get(all, key), {
                    onSome: (listed) => [listed, all],
                    onNone: () => [fresh, HashMap.set(all, key, fresh)],
                  }),
                );
              }),
          }),
        );

      /** The settings of its own beyond the plain ones, from `listed`. */
      const configured = (repository: string, listed: Uint8Array) => {
        const parsed = parseOwn(listed);
        return Effect.map(
          Effect.filter(originsFrom(parsed), (address) => trust.madeFrom(repository, address)),
          (made) => ownSettingsFrom(parsed, (address) => made.includes(address)),
        );
      };

      /** The hook files Git would run as the person in the worktree at
       * `cwd`, in the folder Git itself says it runs them from (every form
       * of `core.hooksPath` resolved by Git): none from a folder the person
       * set themselves. Where Git can't say, its failure refuses. */
      const hooksAt = (cwd: string, listed: Uint8Array) =>
        Effect.gen(function* () {
          if (hooksArePersons(listed)) return [];
          // As the person's commit reads it: without the hooks folder Code
          // puts on its own commands (`NO_HOOKS`). It runs nothing itself.
          const folder = yield* unchecked(
            ["rev-parse", "--path-format=absolute", "--git-path", "hooks"],
            { cwd, repository: null, asPerson: true },
          );
          const path = folderOf(folder.stdout);
          if (path === null)
            return yield* new GitHooksPathUnusable({ folder: shownFolder(folder.stdout).trim() });
          return yield* hooksIn(path);
        });

      const settings = Effect.fn("Git.settings")(function* (cwd: string, repository: string) {
        // As bytes: two values that differ only in bytes that aren't text are two settings.
        const listed = (yield* listing(cwd, false)).stdout;
        return [...(yield* configured(repository, listed)), ...(yield* hooksAt(cwd, listed))];
      });

      /** Refuses where the clone's own settings, and for the person's own
       * command its hooks too, aren't trusted as they are now. */
      const gateNow = (cwd: string, repository: string, asPerson: boolean) =>
        Effect.gen(function* () {
          const listed = (yield* listing(cwd, !asPerson)).stdout;
          // Hooks run only in the person's own commands: those also answer for them.
          const own = [
            ...(yield* configured(repository, listed)),
            ...(asPerson ? yield* hooksAt(cwd, listed) : []),
          ];
          if (own.length === 0) return;
          const trusted = yield* trust.settings(repository);
          const untrusted = own.filter((each) => !trusted.has(each.digest));
          if (untrusted.length > 0)
            return yield* new GitSettingsUntrusted({ keys: namesOf(untrusted) });
        });

      /** Gate check, cached per `(cwd, repository, asPerson)` inside an active look. */
      const gate = (cwd: string, repository: string, asPerson: boolean) =>
        Effect.flatMap(
          Effect.serviceOption(Listings),
          Option.match({
            onNone: () => gateNow(cwd, repository, asPerson),
            onSome: (cache) =>
              Effect.gen(function* () {
                const key = `${asPerson ? "1" : "0"}\0${repository}\0${cwd}`;
                const fresh = yield* Effect.cached(
                  Effect.provideService(gateNow(cwd, repository, asPerson), Listings, cache),
                );
                return yield* yield* Ref.modify(cache.gates, (all) =>
                  Option.match(HashMap.get(all, key), {
                    onSome: (verdict) => [verdict, all],
                    onNone: () => [fresh, HashMap.set(all, key, fresh)],
                  }),
                );
              }),
          }),
        );

      const run = Effect.fn("Git.run")(function* (args: readonly string[], call: GitCall) {
        const wrong = misuse(args, call);
        if (wrong !== undefined) return yield* Effect.die(new Error(wrong));
        if (call.repository !== null)
          yield* gate(call.cwd, call.repository, call.asPerson === true);
        return yield* unchecked(args, call);
      });

      const read = (args: readonly string[], call: GitCall) =>
        run(args, call).pipe(Effect.map((ran) => text(ran.stdout)));

      const serial = (gitDir: string) => inLane(lanes, gitDir);
      const personLanes = yield* makeLanes<string>();
      const serialAsPerson = (gitDir: string) => inLane(personLanes, gitDir);

      const version = yield* Effect.cached(
        Effect.gen(function* () {
          const ran = yield* run(["--version"], { cwd: process.cwd(), repository: null });
          const printed = text(ran.stdout).trim();
          const numbers = /^git version (\d+)\.(\d+)/.exec(printed);
          if (numbers === null)
            return yield* new GitFailed({
              command: "git --version",
              output: printed,
              exitCode: 0,
            });
          const major = Number(numbers[1]);
          const minor = Number(numbers[2]);
          return {
            text: printed,
            followsRemoteHead: major > 2 || (major === 2 && minor >= 48),
          } satisfies GitVersion;
        }),
      );
      const look = <A, E, R>(work: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          const cache: LookCache = {
            listings: yield* Ref.make(HashMap.empty<string, Effect.Effect<Ran, GitFailure>>()),
            gates: yield* Ref.make(HashMap.empty<string, Effect.Effect<void, GitFailure>>()),
          };
          return yield* Effect.provideService(work, Listings, cache);
        });
      return Git.of({
        settings,
        asPerson: (cwd, repository) => gate(cwd, repository, true),
        run,
        read,
        serial,
        serialAsPerson,
        version,
        listingOnce: look,
        inLook: (work) =>
          Effect.flatMap(
            Effect.serviceOption(Listings),
            Option.match({ onSome: () => work, onNone: () => look(work) }),
          ),
      });
    }),
  );
}
