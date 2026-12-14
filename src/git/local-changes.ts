// What moves a shown thread's `localChanges`, the count its window reads its
// Git again on. As in T3 Code, nothing watches a working copy: Code reads Git
// at moments it knows. These are its agent ending a tool call that may have
// changed files, a worktree made or removed, and a setup or script of Code's
// ending in one. A turn's start and end, and Code's own Git acts, move
// `checked` (`review/points.ts`), which the window follows beside this.
// An edit made by hand shows when the window asks (as the thread shows, and
// back at the front), or at the paced check below.
import type { AgentEntry, AgentNews } from "@matter/sdk";
import { Poller, type QuarkState } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { logged } from "../jobs.ts";
import type { Thread } from "../stored/threads.ts";
import type { ThreadAgents } from "../threads/agents.ts";
import type { ProjectScripts } from "../threads/project-scripts.ts";
import type { gitService } from "./service.ts";

type ToolCall = Extract<AgentEntry, { kind: "tool" }>;

/** Tool calls that change no file. */
const READS_ONLY: ReadonlySet<ToolCall["toolKind"]> = new Set([
  "read",
  "search",
  "think",
  "fetch",
  "switch_mode",
]);

/** How a tool call that ran ends. */
const ENDED: ReadonlySet<ToolCall["status"]> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

/** Whether `news` ends a tool call of the agent's that may have changed files. */
export const stepEnded = (news: AgentNews): boolean =>
  news.reset !== true &&
  news.entries.some(
    (entry) => entry.kind === "tool" && ENDED.has(entry.status) && !READS_ONLY.has(entry.toolKind),
  );

/** Where the thread's worktrees stand: each made or not, its setup ended or
 * under way, and a script of Code's running in it or not. */
const standingOf = (
  thread: Thread,
  runs: { readonly [membership: string]: { readonly running: boolean } | undefined },
) =>
  thread.repositories
    .map((m) => [m.id, m.worktree._tag, m.setup === null, runs[m.id]?.running ?? null].join(":"))
    .join(" ");

export const localChanges = (
  thread: Thread,
  /** The thread now, then as it changes; none once it is gone. */
  later: Stream.Stream<Thread | undefined>,
  agents: (typeof ThreadAgents)["Service"],
  scripts: (typeof ProjectScripts)["Service"]["state"],
  state: QuarkState<typeof gitService.localChanges>,
) =>
  Effect.gen(function* () {
    let revision = 0;
    const moved = Effect.suspend(() => state.set(++revision));
    const burst = yield* Queue.make<void>({ capacity: 1, strategy: "sliding" });
    yield* Effect.forever(
      Effect.gen(function* () {
        yield* Queue.take(burst);
        // Coalesce rapid stepEnded bursts queued in the same turn without delaying TestClock tests.
        yield* Effect.yieldNow;
        yield* Queue.clear(burst);
        yield* moved;
      }),
    ).pipe(Effect.forkScoped);
    const now = later.pipe(Stream.takeWhile((each): each is Thread => each !== undefined));
    // Each tool call of the agent the thread names as it shows: after an
    // Edit from here, the new agent's once the thread is shown again.
    yield* agents
      .use(thread, (agent) =>
        agent.changes.pipe(
          // Its first comes with the news that last changed it: a call that
          // ended as the thread showed is heard, at worst read twice.
          Stream.filter(({ news }) => stepEnded(news)),
          Stream.runForEach(() => Queue.offer(burst, undefined).pipe(Effect.asVoid)),
        ),
      )
      .pipe(logged("A shown thread stopped following its agent's tool calls"), Effect.forkScoped);
    yield* Stream.zipLatest(now, scripts.changes).pipe(
      Stream.map(([each, runs]) => standingOf(each, runs)),
      Stream.changes,
      Stream.drop(1),
      Stream.runForEach(() => moved),
      Effect.forkScoped,
    );
    // Edits no event marks, as one made by hand: paced, and paused while no
    // window shows.
    yield* Poller.every("30 seconds", moved).pipe(Effect.asVoid);
  });
