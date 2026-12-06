// Code's start run in the test, with what reaches outside Code stood in for:
// real Git on Node's own processes, a `gh` that answers as told, recorded
// host answers, and Matter's agents, some of which won't open.

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { browser } from "@matter/browser/browser";
import {
  type AgentEngineChoice,
  type AgentEngineOptions,
  type AgentEntry,
  type AgentJournal,
  type AgentNews,
  type CallAgent,
  DependencyUnavailable,
  type MatterFailure,
  type PaletteEntry,
} from "@matter/sdk";
import { Agents, Call, Palette, type Poller, Secrets, Settings } from "@matter/sdk/backend";
import { terminal } from "@matter/terminal/terminal";
import type { PersonOptions, StartQuarkOptions } from "@matter/testing";
import { startQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Desktop } from "../src/around/desktop.ts";
import { Ports } from "../src/around/ports.ts";
import { type ProgramOptions, Programs } from "../src/domain/programs.ts";
import definition from "../src/index.ts";
import { nodePrograms } from "./domain/node-programs.ts";
import { type Recorded, replay } from "./domain/testing.ts";

export interface Outside {
  /** What `gh auth token` prints, or none when gh is signed out. */
  readonly gh?: string;
  /** What gh waits for before it answers, so a test holds a check mid-way. */
  readonly ghWaits?: Effect.Effect<void>;
  /** How gh's browser sign-in ends, run by the stand-in `domain/gh-stand-in.mjs`
   * as a real process; left out, Code starting one is a bug. */
  readonly ghSignIn?: "approves" | "declines" | "expires" | "offline";
  /** What `gh --version` prints; gh 2.88.1's own otherwise. */
  readonly ghVersion?: string;
  /** gh isn't installed: none of its commands starts. */
  readonly ghMissing?: true;
  readonly answers?: Readonly<Record<string, Recorded | string>>;
  /** What Git prints as it fails (exit 128) for a command given these
   * arguments, in place of running it. */
  readonly gitFails?: (args: readonly string[]) => string | undefined;
  /** What Git waits for before it runs a command given these arguments, so a
   * test holds Code mid-way: a clone, a worktree being made. */
  readonly gitWaits?: (args: readonly string[]) => Effect.Effect<void> | undefined;
  /** The engines the person can start an agent on, as Matter lists them;
   * the runner's own four otherwise. */
  readonly engines?: readonly AgentEngineChoice[];
  /** The models each engine offers; none offers any otherwise. */
  readonly models?: Readonly<Record<string, readonly string[]>>;
  /** What Matter waits for before it opens an agent, so a test holds a thread mid-make. */
  readonly openWaits?: () => Effect.Effect<void> | undefined;
  /** Agents Matter refuses to open, by engine or by key: a test adds and removes them. */
  readonly refused?: Set<string>;
  /** The person has no default agent: Matter refuses an open that names no engine. */
  readonly noDefaultAgent?: true;
  /** The person's own Git settings (a file, as `~/.gitconfig`), as every
   * Git command Code starts reads them: a `url.<folder>.insteadOf` makes a
   * host's address a folder of the test's, as a person's rewrite would. */
  readonly gitConfig?: string;
  /** What each agent's journal holds, by key, in place of the runner's,
   * whose journals are empty: a test writes what was said. */
  readonly journal?: ReadonlyMap<string, readonly AgentEntry[]>;
  /** A journal frame as an upstream delivers it, including a send before its turn starts. */
  readonly journalView?: (value: AgentJournal) => Effect.Effect<AgentJournal>;
  /** The computer Open in looks for apps on; by default one it looks on for nothing. */
  readonly desktop?: (typeof Desktop)["Service"];
  /** What a program other than Git and gh prints and how it ends, in place
   * of running it; undefined runs it. */
  readonly programs?: (
    file: string,
    args: readonly string[],
  ) => { readonly stdout: string; readonly code: number } | undefined;
  /** Terminal, as Code's drawer reaches it through its contract; left out,
   * Terminal isn't installed and every call says so as Matter does. */
  readonly terminal?: (typeof terminal.v1)["Service"];
  /** What Matter knows of the items of providers Code holds (`Gluons.ref`):
   * Terminal's terminals. Left out, Terminal reads as not running. */
  readonly gluons?: StartQuarkOptions["gluons"];
  /** Code's settings as the person left them, by key, read each time: a test
   * changes one as the Settings page would. Left out, Matter's own. */
  readonly settings?: Map<string, unknown>;
  /** Matter's pace for the run: left out, Matter's own with a window on
   * screen; `offScreen` (domain/testing.ts) as with nothing of Code shown. */
  readonly poller?: Layer.Layer<Poller>;
  /** The ports something answers on, read each time a port is asked
   * (`asked`); none otherwise. */
  readonly ports?: (asked: number) => ReadonlySet<number>;
  /** What a port's answer waits for once it is known, so a test holds a look. */
  readonly portsWait?: (asked: number) => Effect.Effect<void> | undefined;
  /** Browser, as the Browser tab reaches it; left out, not installed. */
  readonly browser?: (typeof browser.v1)["Service"];
}

/** Code's settings read from `values`, each one's default where it has none. */
const settingsFrom = (values: Map<string, unknown>) =>
  Layer.succeed(Settings, {
    get: (ref) => Effect.sync(() => (values.has(ref.key) ? values.get(ref.key) : ref.spec.default)),
    changes: () => Stream.die(new Error("Code's settings fixture supports reads only.")),
  });

/** Browser not installed, as Matter answers a call through its contract then. */
const NO_BROWSER: (typeof browser.v1)["Service"] = {
  availability: Stream.make("unavailable"),
  open: () => Effect.fail(new DependencyUnavailable({ provider: "browser", state: "unavailable" })),
};

/** Terminal not installed, as Matter answers a call through its contract then. */
const NO_TERMINAL: (typeof terminal.v1)["Service"] = {
  availability: Stream.make("unavailable"),
  open: () =>
    Effect.fail(new DependencyUnavailable({ provider: "terminal", state: "unavailable" })),
};

/** A computer with no apps to look for: no system Open in knows. */
const NO_DESKTOP: (typeof Desktop)["Service"] = {
  platform: "aix",
  env: {},
  home: "/",
  user: "",
  hostname: "",
};

const encoder = new TextEncoder();

const GH_STAND_IN = fileURLToPath(new URL("domain/gh-stand-in.mjs", import.meta.url));
const GH_VERSION = readFileSync(new URL("domain/fixtures/gh/version.txt", import.meta.url), "utf8");

/** Code started for a test, beside a folder of gh's own that outlives
 * Code's restarts: what its sign-in stand-in noted, and the token it keeps. */
export const startCode = (outside: Outside = {}, person: PersonOptions = {}) =>
  Effect.flatMap(
    Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "code-gh-"))),
      (folder) => Effect.sync(() => rmSync(folder, { recursive: true, force: true })),
    ),
    (ghFolder) => startCodeWith(ghFolder, outside, person),
  );

/** gh as the test has it: `auth token` prints the token it was given or its
 * sign-in kept, `--version` its version, and `auth login` runs the stand-in. */
const ghCommand = (
  ghFolder: string,
  outside: Outside,
  real: (typeof Programs)["Service"],
  printing: (
    stdout: string,
    stderr: string,
    code: number,
  ) => ReturnType<(typeof Programs)["Service"]["command"]>,
  args: readonly string[],
  options: ProgramOptions | undefined,
): ReturnType<(typeof Programs)["Service"]["command"]> => {
  if (outside.ghMissing) return real.command(join(ghFolder, "gh-not-installed"), args, options);
  if (args[0] === "--version") return printing(outside.ghVersion ?? GH_VERSION, "", 0);
  if (args[0] === "auth" && args[1] === "login")
    return outside.ghSignIn === undefined
      ? Effect.die(new Error("The test didn't expect gh's sign-in"))
      : real.command(process.execPath, [GH_STAND_IN, ghFolder, outside.ghSignIn, ...args], options);
  return Effect.andThen(
    outside.ghWaits ?? Effect.void,
    Effect.suspend(() => {
      const kept = join(ghFolder, "token");
      const token = outside.gh ?? (existsSync(kept) ? readFileSync(kept, "utf8") : undefined);
      return token === undefined
        ? printing("", "no oauth token found for github.com\n", 1)
        : printing(`${token}\n`, "", 0);
    }),
  );
};

/** A connect's answer that connected: one that left the person signing in
 * the GitHub CLI is the test's bug wherever this is used. */
export const connected = <A extends { readonly signingIn: string } | { readonly id: string }>(
  answer: A,
): Exclude<A, { readonly signingIn: string }> => {
  if ("signingIn" in answer) throw new Error("The connect left the GitHub CLI signing in");
  return answer as Exclude<A, { readonly signingIn: string }>;
};

/** What gh's sign-in stand-in was started with, once it has started. */
export const ghStarted = (ghFolder: string) =>
  JSON.parse(readFileSync(join(ghFolder, "started.json"), "utf8")) as {
    readonly pid: number;
    readonly args: readonly string[];
    readonly prompt: string | null;
    readonly colour: string | null;
  };

const startCodeWith = (ghFolder: string, outside: Outside, person: PersonOptions) => {
  const host = replay(outside.answers ?? {});
  // The settings Code puts ahead of every command aren't the command.
  const commandOf = (args: readonly string[]) =>
    args.filter((arg, index) => arg !== "-c" && args[index - 1] !== "-c");
  const failing = (args: readonly string[]) => outside.gitFails?.(commandOf(args));
  /** Matter's secrets as the run has them, for a test to read what is kept. */
  let secrets: (typeof Secrets)["Service"] | undefined;
  const reading = Layer.effectDiscard(
    Effect.map(Effect.service(Secrets), (found) => {
      secrets = found;
    }),
  );
  const programs = Layer.effect(
    Programs,
    Effect.gen(function* () {
      const real = yield* Effect.provide(Effect.service(Programs), nodePrograms);
      const printing = (stdout: string, stderr: string, code: number) =>
        Effect.succeed({
          stdout: Stream.make(encoder.encode(stdout)),
          stderr: Stream.make(encoder.encode(stderr)),
          exited: Effect.succeed({ kind: "exited" as const, code }),
        });
      return Programs.of({
        command: (file, args, options) => {
          const failed = file === "git" ? failing(args) : undefined;
          if (failed !== undefined) return printing("", `${failed}\n`, 128);
          const answered =
            file === "git" || file === "gh" ? undefined : outside.programs?.(file, args);
          if (answered !== undefined) return printing(answered.stdout, "", answered.code);
          if (file === "gh") return ghCommand(ghFolder, outside, real, printing, args, options);
          const waits = file === "git" ? outside.gitWaits?.(commandOf(args)) : undefined;
          const run = real.command(
            file,
            args,
            outside.gitConfig === undefined
              ? options
              : { ...options, env: { ...options?.env, GIT_CONFIG_GLOBAL: outside.gitConfig } },
          );
          return waits === undefined ? run : Effect.andThen(waits, run);
        },
      });
    }),
  );
  /** Each message Code told an agent as its own, with the id it went by and
   * the writer it passed on (`from`), if any. */
  const quarkTold: {
    key: string;
    id?: string;
    text: string;
    context?: readonly unknown[];
    from?: CallAgent;
  }[] = [];
  const told: {
    readonly key: string;
    readonly id: string;
    readonly text: string;
    readonly context?: readonly unknown[];
  }[] = [];
  /** How many of them there are, for a test to wait on. */
  let sends: SubscriptionRef.SubscriptionRef<number> | undefined;
  /** The engine Code asked for each new agent, by key: Matter refuses by key. */
  const engines = new Map<string, string>();
  const nativeStops = new Map<string, Effect.Effect<void, MatterFailure>>();
  const refuseAgent: PersonOptions["refuseAgent"] = ({ op, key, engine: asked }) => {
    if (op === "open" && asked === undefined && outside.noDefaultAgent)
      return {
        code: "AGENT_NO_ENGINE",
        message: "No default agent: pass engine in its descriptor to agents.get.",
      };
    const engine = engines.get(key);
    return op === "open" &&
      (outside.refused?.has(key) || (engine !== undefined && outside.refused?.has(engine)))
      ? { code: "AGENT_ENGINE_DOWN", message: `${engine ?? key} isn't set up.` }
      : undefined;
  };
  /** The agents whose journal Code read, by key, once a read. */
  const journals: string[] = [];
  /** The agents running a turn, by key: the runner's own never run one. */
  let turning: SubscriptionRef.SubscriptionRef<ReadonlySet<string>> | undefined;
  /** The agents Code deleted, by key: the runner deletes none itself. */
  const deleted: string[] = [];
  /** Code's palette index as it last published it: the runner keeps none. */
  let published: SubscriptionRef.SubscriptionRef<readonly PaletteEntry[]> | undefined;
  const palette = Layer.effect(
    Palette,
    Effect.gen(function* () {
      const index = yield* SubscriptionRef.make<readonly PaletteEntry[]>([]);
      published = index;
      return Palette.of({ publish: (entries) => SubscriptionRef.set(index, entries) });
    }),
  );
  /** Each agent's ended turns, by key, as its journal lists them: the
   * runner's journals have none. */
  const ended = new Map<string, string[]>();
  /** The forks Code made: from which agent, at which turn, into which key. */
  const forks: { readonly from: string; readonly turn: string; readonly key: string }[] = [];
  const agents = Layer.effect(
    Agents,
    Effect.gen(function* () {
      const matter = yield* Agents;
      const sent = yield* SubscriptionRef.make(0);
      sends = sent;
      const running = yield* SubscriptionRef.make<ReadonlySet<string>>(new Set());
      turning = running;
      return Agents.of({
        ...matter,
        statuses: Stream.zipLatestWith(
          matter.statuses,
          SubscriptionRef.changes(running),
          // A turn the test runs stands working, as Matter's own status says it.
          (statuses, keys) =>
            new Map(
              [...statuses].map(([key, { standing, ...status }]) => {
                const running = keys.has(key);
                const now = running ? "working" : standing === "working" ? undefined : standing;
                return [key, { ...status, running, ...(now ? { standing: now } : {}) }];
              }),
            ),
        ),
        engines: outside.engines === undefined ? matter.engines : Effect.succeed(outside.engines),
        options: (engine) =>
          Effect.succeed<AgentEngineOptions>({
            options: [
              {
                id: "model",
                name: "Model",
                value: "default",
                values: (outside.models?.[engine] ?? []).map((value) => ({ value, name: value })),
              },
            ],
          }),
        open: (agent) =>
          Effect.suspend(() => {
            if (agent.engine !== undefined) engines.set(agent.key, agent.engine);
            return Effect.andThen(outside.openWaits?.() ?? Effect.void, matter.open(agent));
          }).pipe(
            Effect.tap((opened) =>
              Effect.sync(() => {
                nativeStops.set(agent.key, opened.stop());
              }),
            ),
            Effect.map((opened) => ({
              ...opened,
              changes: Stream.suspend(() => {
                journals.push(agent.key);
                return Stream.map(
                  opened.changes,
                  (change): { value: AgentJournal; news: AgentNews } => ({
                    ...change,
                    value: {
                      ...change.value,
                      entries: [
                        ...change.value.entries,
                        ...(ended.get(agent.key) ?? []).map((id) => ({
                          kind: "turn" as const,
                          id,
                          at: 0,
                          outcome: "completed" as const,
                        })),
                      ],
                    },
                  }),
                ).pipe(
                  Stream.mapEffect((change) =>
                    outside.journalView === undefined
                      ? Effect.succeed(change)
                      : Effect.map(outside.journalView(change.value), (value) => ({
                          ...change,
                          value,
                        })),
                  ),
                );
              }),
              fork: (at: Parameters<typeof opened.fork>[0]) =>
                opened.fork(at).pipe(
                  Effect.map((fork) => {
                    forks.push({ from: agent.key, turn: at.turn, key: at.key });
                    return { ...fork, delete: () => Effect.sync(() => void deleted.push(at.key)) };
                  }),
                ),
              read: (page) =>
                Effect.suspend(() => {
                  journals.push(agent.key);
                  const written = outside.journal?.get(agent.key);
                  return written === undefined
                    ? opened.read(page)
                    : Effect.succeed(written.slice(page * 100, (page + 1) * 100));
                }),
              delete: () => Effect.sync(() => void deleted.push(agent.key)),
              tell: (message) =>
                Effect.suspend(() => {
                  const value = typeof message === "string" ? { text: message } : message;
                  quarkTold.push({ key: agent.key, ...value });
                  return opened.tell(message);
                }),
              send: (message) =>
                Effect.suspend(() => {
                  told.push({
                    key: agent.key,
                    id: message.id,
                    text: message.text,
                    ...(message.context === undefined ? {} : { context: message.context }),
                  });
                  return Effect.andThen(
                    SubscriptionRef.set(sent, told.length),
                    opened.send(message),
                  );
                }),
            })),
          ),
      });
    }),
  );
  // startQuark deliberately has no main for attached parts. Keep its domain
  // tests on the real handlers, recording the parts here; runQuark verifies
  // the actual endpoint's gluon delivery in review/tools.test.ts.
  const attached: unknown[] = [];
  const testingDefinition = {
    ...definition,
    start: Effect.map(definition.start, (implementations) =>
      implementations.map((implementation) => ({
        ...implementation,
        handlers: Object.fromEntries(
          Object.entries(implementation.handlers).map(([member, handler]) => [
            member,
            typeof handler === "function" && implementation.service[member]?.kind === "method"
              ? (input: unknown) =>
                  handler(input as Parameters<typeof handler>[0]).pipe(
                    Effect.updateService(Call, (call) => ({
                      ...call,
                      attach: (...parts: readonly unknown[]) =>
                        Effect.sync(() => {
                          attached.push(...parts);
                        }),
                    })),
                  )
              : handler,
          ]),
        ) as typeof implementation.handlers,
      })),
    ),
  };
  return startQuark(testingDefinition, {
    ...person,
    // Every allowed action starts off, as in a person's Matter: a test whose
    // agent acts under one grants it in `person.permissions`, and the
    // window's calls never need one.
    ...(outside.gluons === undefined ? {} : { gluons: outside.gluons }),
    refuseAgent,
    provide: Layer.mergeAll(
      programs,
      host.layer,
      agents,
      reading,
      palette,
      Layer.succeed(Desktop, outside.desktop ?? NO_DESKTOP),
      Layer.succeed(terminal.v1, outside.terminal ?? NO_TERMINAL),
      Layer.succeed(browser.v1, outside.browser ?? NO_BROWSER),
      Layer.succeed(Ports, {
        up: (port) =>
          Effect.suspend(() => {
            const answer = outside.ports?.(port).has(port) ?? false;
            return Effect.as(outside.portsWait?.(port) ?? Effect.void, answer);
          }),
      }),
      outside.settings === undefined ? Layer.empty : settingsFrom(outside.settings),
      outside.poller ?? Layer.empty,
    ),
  }).pipe(
    Effect.map((quark) => ({
      quark,
      ghFolder,
      describe: quark.agent.describe,
      attached,
      sent: host.sent,
      told,
      quarkTold,
      journals,
      deleted,
      /** Waits until Code's palette index holds what `done` says. */
      indexed: (done: (entries: readonly PaletteEntry[]) => boolean) =>
        Effect.suspend(() =>
          published === undefined
            ? Effect.die(new Error("Code hasn't started"))
            : Stream.runHead(Stream.filter(SubscriptionRef.changes(published), done)),
        ).pipe(Effect.map(Option.getOrThrow)),
      forks,
      /** Waits until Code has sent `count` messages as the person's. */
      sentTimes: (count: number) =>
        Effect.suspend(() =>
          sends === undefined
            ? Effect.die(new Error("Code hasn't started"))
            : Stream.runHead(Stream.filter(SubscriptionRef.changes(sends), (now) => now >= count)),
        ).pipe(Effect.asVoid),
      /** Matter lists the agent under `key` running a turn, or at rest. */
      turn: (key: string, running: boolean) =>
        Effect.suspend(() =>
          turning === undefined
            ? Effect.die(new Error("Code hasn't started"))
            : SubscriptionRef.update(turning, (keys) => {
                const now = new Set(keys);
                if (running) now.add(key);
                else {
                  // Its journal lists the turn as ended before Matter's list says it rests.
                  if (keys.has(key))
                    ended.set(key, [
                      ...(ended.get(key) ?? []),
                      `turn-${key}-${(ended.get(key)?.length ?? 0) + 1}`,
                    ]);
                  now.delete(key);
                }
                return now;
              }),
        ),
      /** Matter's native conversation Stop, bypassing a quark's tool route. */
      stopAgent: (key: string) =>
        Effect.suspend(() => nativeStops.get(key) ?? Effect.die(new Error("No open agent"))),
      /** The secret Matter keeps under `key` now, if any. */
      secret: (key: string) =>
        Effect.suspend(() =>
          secrets === undefined
            ? Effect.die(new Error("Code hasn't started"))
            : secrets.get(key as never),
        ).pipe(Effect.map(Option.map(Redacted.value)), Effect.orDie),
    })),
  );
};
