// A repository's own commands (`.matter/code.json`), read from its default
// branch as last fetched, never from a worktree an agent can edit, and run
// only once the person trusts that exact text.
import { createHash } from "node:crypto";
import { userInfo } from "node:os";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { commitOf } from "../git/commit-of.ts";
import { Git } from "../git/git.ts";
import { Programs } from "../programs.ts";
import { ORIGIN_HEAD } from "../thread.ts";
import { Trust } from "../trust.ts";
import { CommandNotStarted, NoLoginShell } from "./failures.ts";

export const COMMANDS_PATH = ".matter/code.json";
/** Past this, the file isn't read. */
const COMMANDS_BYTES = 64 * 1024;

const Command = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096));

/** An address on this computer only, where the worktree's dev server
 * answers: `$PORT` is the worktree's own port. */
const Preview = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.isPattern(/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:([0-9]{1,5}|\$PORT))?(\/\S*)?$/u),
);

export const CommandsFile = Schema.Struct({
  /** Where an editor finds this schema; Code reads nothing from it. */
  $schema: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
  /** Runs in each new worktree, as it is made. */
  setup: Schema.optionalKey(Command),
  /** Runs in a worktree before Code removes it. */
  teardown: Schema.optionalKey(Command),
  /** Runs in each of a thread's worktrees as the thread settles. */
  settle: Schema.optionalKey(Command),
  /** The agent waits for setup before its first turn. */
  waitForSetup: Schema.optionalKey(Schema.Boolean),
  /** Each new worktree gets the repository's submodules, as Git checks them out. */
  submodules: Schema.optionalKey(Schema.Boolean),
  /** The worktree's dev server's page, which Open in offers. */
  preview: Schema.optionalKey(Preview),
  /** Named commands the thread's details card runs in a worktree on the
   * person's click: T3's project scripts. */
  scripts: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(60)),
        command: Command,
      }),
    ).check(Schema.isMaxLength(20)),
  ),
});
export type CommandsFile = typeof CommandsFile.Type;

const decode = Schema.decodeUnknownExit(Schema.fromJsonString(CommandsFile), {
  onExcessProperty: "error",
});

/** The file's commands, or why it doesn't fit its schema. */
export const commandsOf = (text: string): CommandsFile | string => {
  const read = decode(text);
  return read._tag === "Success" ? read.value : `${COMMANDS_PATH} doesn't fit its schema`;
};

/** The one schema Code reads the file by, as JSON Schema: published as
 * `schemas/code.json`, which a test keeps the same. */
export const codeJsonSchema = (() => {
  const document = Schema.toJsonSchemaDocument(CommandsFile, { onExcessProperty: "error" });
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: ".matter/code.json",
    description:
      "A repository's commands for Code: each runs only once the person has read and trusted this file's exact text.",
    ...document.schema,
    ...(Object.keys(document.definitions).length === 0 ? {} : { $defs: document.definitions }),
  };
})();

/** The preview address with the worktree's port in it. */
export const previewUrl = (preview: string, port: number): string =>
  preview.replaceAll("$PORT", String(port));

/** A repository's commands as its default branch has them now. */
export type Commands =
  | { readonly kind: "none" }
  | { readonly kind: "invalid"; readonly reason: string }
  | {
      readonly kind: "untrusted" | "trusted";
      readonly commands: CommandsFile;
      /** What the person trusts: this exact text. */
      readonly hash: string;
      readonly text: string;
    };

export const commandsHash = (text: string) => createHash("sha256").update(text).digest("hex");

/** The ref a clone's default branch is read at: the remote's HEAD as last
 * fetched, or the clone's own `HEAD` when it has no remote (made here). */
export const defaultRef = Effect.fn("Commands.defaultRef")(function* (
  repository: string,
  clone: string,
) {
  const git = yield* Git;
  const remote = yield* git.run(["config", "--get", "remote.origin.url"], {
    cwd: clone,
    repository,
    ok: [1],
  });
  return remote.code === 0 ? ORIGIN_HEAD : "HEAD";
});

/** The name of a clone's default branch, by the same rule: origin's, or the
 * clone's own `HEAD`'s when it has no remote. */
export const defaultBranch = Effect.fn("Commands.defaultBranch")(function* (
  repository: string,
  clone: string,
) {
  const git = yield* Git;
  return yield* git.inLook(
    Effect.gen(function* () {
      const ref = yield* defaultRef(repository, clone);
      const name = (yield* git.read(["symbolic-ref", "--short", "--end-of-options", ref], {
        cwd: clone,
        repository,
      })).trim();
      return ref === ORIGIN_HEAD ? name.replace(/^origin\//, "") : name;
    }),
  );
});

/** The default branch as a ref any worktree of the clone reads: origin's
 * HEAD, or the branch the clone's own HEAD names when it has no remote. */
export const defaultBranchRef = Effect.fn("Commands.defaultBranchRef")(function* (
  repository: string,
  clone: string,
  cwd: string = clone,
) {
  const git = yield* Git;
  return yield* git.inLook(
    Effect.gen(function* () {
      const ref = yield* defaultRef(repository, cwd);
      return ref === ORIGIN_HEAD
        ? ORIGIN_HEAD
        : `refs/heads/${yield* defaultBranch(repository, clone)}`;
    }),
  );
});

/** Reads `.matter/code.json` from the clone's default branch and whether it
 * is trusted, with its text for the person to read before they trust it. */
export const readCommands = Effect.fn("Commands.read")(function* (
  repositoryId: string,
  clone: string,
) {
  const git = yield* Git;
  const trust = yield* Trust;
  return yield* git.inLook(
    Effect.gen(function* () {
      const ref = yield* defaultRef(repositoryId, clone);
      // A repository with no commit yet has no commands.
      if ((yield* commitOf(repositoryId, clone, ref)) === null) return { kind: "none" } as const;
      const listed = yield* git.read(["ls-tree", "-z", ref, "--", COMMANDS_PATH], {
        cwd: clone,
        repository: repositoryId,
      });
      const blob = /^100644 blob ([0-9a-f]+)\t/.exec(listed)?.[1];
      if (blob === undefined)
        return listed === ""
          ? ({ kind: "none" } as const)
          : ({ kind: "invalid", reason: `${COMMANDS_PATH} isn't a plain file` } as const);
      const text = yield* git
        .read(["cat-file", "blob", blob], {
          cwd: clone,
          repository: repositoryId,
          limit: COMMANDS_BYTES,
        })
        .pipe(Effect.catchTag("GIT_OUTPUT_TOO_LARGE", () => Effect.succeed(null)));
      if (text === null)
        return { kind: "invalid", reason: `${COMMANDS_PATH} is over 64 KB` } as const;
      const read = commandsOf(text);
      if (typeof read === "string") return { kind: "invalid", reason: read } as const;
      const hash = commandsHash(text);
      const trusted = yield* trust.trusts(repositoryId, hash);
      return { kind: trusted ? "trusted" : "untrusted", commands: read, hash, text } as const;
    }),
  );
});

/**
 * How a repository's command runs, as its authors expect: the person's login
 * shell on macOS and Linux (`$SHELL`, else the one their account names, never
 * one assumed), and `cmd.exe` on Windows, as npm runs package scripts there.
 */
export function shellOf(
  command: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (platform === "win32")
    return Effect.succeed({ file: env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", command] });
  const account = (() => {
    try {
      return userInfo().shell;
    } catch {
      return null;
    }
  })();
  const shell = [env.SHELL, account].find(
    (each): each is string => typeof each === "string" && each.startsWith("/"),
  );
  return shell === undefined
    ? Effect.fail(new NoLoginShell())
    : Effect.succeed({ file: shell, args: ["-lc", command] });
}

/** What a repository command printed, and how it ended. */
export type CommandEvent =
  | { readonly kind: "output"; readonly text: string }
  | { readonly kind: "ended"; readonly code: number | null };

/** Runs one of a repository's commands in `cwd`, its output as it comes and
 * then how it ended. Ending the stream ends the command and all it started. */
export const runCommand = (command: string, cwd: string, env: Readonly<Record<string, string>>) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const programs = yield* Programs;
      const { file, args } = yield* shellOf(command);
      const program = yield* programs
        .command(file, args, { cwd, env })
        .pipe(Effect.mapError((cause) => new CommandNotStarted({ shell: file, cause })));
      // Each stream decoded on its own, so a character split across chunks arrives whole.
      const output = Stream.merge(
        Stream.decodeText(program.stdout),
        Stream.decodeText(program.stderr),
      ).pipe(
        Stream.filter((text) => text !== ""),
        Stream.map((text): CommandEvent => ({ kind: "output", text })),
      );
      const ended = Stream.fromEffect(
        program.exited.pipe(
          Effect.map(
            (end): CommandEvent => ({
              kind: "ended",
              code: end.kind === "exited" ? end.code : null,
            }),
          ),
        ),
      );
      return Stream.concat(output, ended);
    }),
  );

/** What `submodules` has Git run in each new worktree: the card names it so. */
export const SUBMODULE_ARGS = ["submodule", "update", "--init", "--recursive"] as const;

/** What the setup's output says where a worktree's submodules are set up
 * already, so Code's Git leaves them be. */
export const SUBMODULES_THERE = `Submodules: already set up in this worktree, so Code left them as they are. To update them, run git ${SUBMODULE_ARGS.join(" ")} in the thread's terminal.\n`;

/** The trust card's rows: every field of the file, each as Code will run or
 * use it, so the yes is for what the person read. */
export const trustRows = (commands: CommandsFile): { label: string; value: string }[] => [
  ...(commands.setup === undefined
    ? []
    : [{ label: "Setup, in each new worktree", value: commands.setup }]),
  ...(commands.teardown === undefined
    ? []
    : [{ label: "Teardown, before one is removed", value: commands.teardown }]),
  ...(commands.settle === undefined
    ? []
    : [{ label: "Settle, in each worktree as its thread settles", value: commands.settle }]),
  ...(commands.submodules === true
    ? [{ label: "Submodules, in each new worktree", value: `git ${SUBMODULE_ARGS.join(" ")}` }]
    : []),
  ...(commands.waitForSetup === true
    ? [{ label: "Your first message", value: "Waits until setup has ended" }]
    : []),
  ...(commands.scripts ?? []).map(({ name, command }) => ({
    label: `Script ${name}, run from the thread's Thread details`,
    value: command,
  })),
  ...(commands.preview === undefined
    ? []
    : [
        {
          label: "Preview, offered in Open in",
          value: `${commands.preview} ($PORT: the worktree's port)`,
        },
      ]),
];

/** The page a worktree on `port` opens at, from its repository's trusted
 * commands: none when they name none, aren't trusted or can't be read. */
export const previewAt = (repository: string, clone: string, port: number) =>
  readCommands(repository, clone).pipe(
    Effect.map((commands) =>
      commands.kind === "trusted" && commands.commands.preview !== undefined
        ? previewUrl(commands.commands.preview, port)
        : null,
    ),
    Effect.catchCause((cause) =>
      Effect.as(Effect.logWarning("Code couldn't read the repository's commands", cause), null),
    ),
  );
