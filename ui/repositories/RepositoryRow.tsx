// One repository: its state now, Git's own reason when it fails, and what
// the person can do about it. Each action's failure shows on its own row.
import { problemOf } from "@matter/sdk";
import { useCall, useHere, useLive } from "@matter/sdk/window";
import {
  ActionMenu,
  Button,
  type MenuGroups,
  ProblemNotice,
  StatusDot,
  Tooltip,
  useActionMenu,
  useInHand,
  Working as WorkingSign,
} from "@matter/ui";
import { useContext, useState } from "react";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { Repository } from "../../src/stored/repositories.ts";
import { threadsService } from "../../src/threads/service.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { ClientContext } from "../client.ts";
import { lastOutcome, type Outcome } from "./last-outcome.ts";
import {
  asksTrust,
  canCloneAgain,
  canRetry,
  hostLabelOf,
  isBusy,
  isCloned,
  type RepositoryState,
  sourceOf,
  stateOf,
} from "./repository-state.ts";

/** A failure of any of a row's actions, as its notice reads it. */
type Problem = { readonly code?: string; readonly message: string; readonly guidance?: string };

/** A repository's mark: none while it is ready, the working mark while it
 * fetches or clones, and a failure or a wait in their tones. */
export function StateMark({ state }: { state: RepositoryState }) {
  if (state.kind === "failed") return <StatusDot tone="danger" title="Failed" />;
  if (state.kind === "ready") return null;
  if (state.kind === "uncloned") return <StatusDot tone="warn" title="Not cloned yet" />;
  return <WorkingSign />;
}

function Working({ state }: { state: RepositoryState }) {
  if (state.kind === "waiting")
    return (
      <p className="code-row-status" role="status">
        Waiting for another repository to finish
      </p>
    );
  if (state.kind === "fetching")
    return (
      <p className="code-row-status" role="status">
        Fetching…
      </p>
    );
  if (state.kind !== "cloning") return null;
  return (
    <div className="code-row-status" role="status">
      <span>
        Cloning · {state.step}
        {state.fraction === undefined ? "…" : ` ${Math.round(state.fraction * 100)}%`}
      </span>
      <progress
        className="code-progress"
        aria-label={`Cloning ${state.step}`}
        {...(state.fraction === undefined ? {} : { value: state.fraction })}
        max={1}
      />
    </div>
  );
}

export function RepositoryRow({
  row,
  current,
}: {
  row: Repository;
  /** The row the window was asked to show. */
  current: boolean;
}) {
  const retry = useCall(repositoriesService.retry);
  const again = useCall(repositoriesService.cloneAgain);
  const remove = useCall(repositoriesService.remove);
  const trust = useCall(repositoriesService.trust);
  const folder = useCall(repositoriesService.folder);
  const client = useContext(ClientContext);
  // The file manager opens on the repository's computer's own screen.
  const here = useHere();
  const record = useLive(repositoriesService.syncRecords, (records) => records[row.id]);
  const progress = useLive(repositoriesService.progress, (all) =>
    all.find((each) => each.repositoryId === row.id),
  );
  // The threads working in it, which a fresh clone or a removal would lose.
  const users = useLive(
    threadsService.threads,
    (threads) =>
      threads.filter((thread) => thread.repositories.some((each) => each.repositoryId === row.id))
        .length,
  );
  const state = stateOf(row, record, progress === undefined ? [] : [progress]);
  const busy = isBusy(state);
  const [problem, setProblem] = useState<Problem>();
  const [act] = useState(() => lastOutcome<Problem>(setProblem));
  const menu = useActionMenu();
  const hand = useInHand();
  const fetchedAt = record?.fetchedAt;
  const groups: MenuGroups = !menu.open
    ? []
    : [
        [
          ...(row.source._tag === "remote" && state.kind === "ready"
            ? [
                {
                  label: "Fetch",
                  ...(fetchedAt == null
                    ? {}
                    : {
                        detail: `Fetched ${new Date(fetchedAt).toLocaleString(undefined, {
                          dateStyle: "short",
                          timeStyle: "short",
                        })}`,
                      }),
                  onSelect: () => act(retry.run({ id: row.id })),
                },
              ]
            : []),
          ...(isCloned(row, record) && here
            ? [
                {
                  label: "Open folder",
                  onSelect: () =>
                    act(
                      folder.run({ id: row.id }).then(async (ran): Promise<Outcome<Problem>> => {
                        if (!ran.ok) return ran;
                        // The file manager's own refusal is said, as Code's is.
                        try {
                          await client?.openPath(ran.value);
                          return { ok: true };
                        } catch (error) {
                          return { ok: false, problem: problemOf(error) };
                        }
                      }),
                    ),
                },
              ]
            : []),
        ],
        [
          {
            label: "Remove",
            disabled:
              users > 0
                ? `${users === 1 ? "A thread works" : `${users} threads work`} in it, so it can’t be removed`
                : busy,
            onSelect: () => act(remove.run({ id: row.id })),
          },
        ],
      ];
  /** The person reads and trusts its settings; trusted, its fetch is tried again at once. */
  const reviewed = async (): Promise<Outcome<Problem>> => {
    const trusted = await trust.run({ id: row.id });
    return trusted.ok ? retry.run({ id: row.id }) : trusted;
  };
  const remakes = canCloneAgain(row, record, state) && users === 0;
  /** It has an act of its own beside its "…". */
  const acts = asksTrust(state) || canRetry(row, state) || remakes;
  return (
    <li
      className="code-row"
      id={`repository-${row.id}`}
      aria-current={current ? "true" : undefined}
      {...(hand ? menu.target : {})}
    >
      <div className="code-row-main">
        <div className="code-row-text">
          <div className="code-row-name">
            <h3 className="code-row-title">{row.title}</h3>
            <StateMark state={state} />
          </div>
          {/* Where it comes from, in a word; the whole address is its tooltip. */}
          <p className="code-row-source code-truncate" title={sourceOf(row)}>
            {hostLabelOf(row)}
          </p>
        </div>
        <div className="code-actions" data-acts={acts ? undefined : "alone"}>
          {asksTrust(state) && (
            <Button size="sm" busy={trust.busy || retry.busy} onClick={() => act(reviewed())}>
              Review its Git settings…
            </Button>
          )}
          {canRetry(row, state) && (
            <Button size="sm" busy={retry.busy} onClick={() => act(retry.run({ id: row.id }))}>
              Try again
            </Button>
          )}
          {remakes && (
            <Button size="sm" busy={again.busy} onClick={() => act(again.run({ id: row.id }))}>
              Clone again
            </Button>
          )}
          {/* Fetch, its folder and Remove are one step away: a blocked Remove
              says why in words the keyboard reaches. */}
          <Tooltip label={`More for ${row.title}`}>
            <Button
              {...menu.button}
              size="sm"
              variant="ghost"
              className="code-row-more"
              icon={<ChromeIcon name="more" />}
              aria-label={`More for ${row.title}`}
              active={menu.open}
              busy={retry.busy || folder.busy || remove.busy}
            />
          </Tooltip>
          <ActionMenu
            menu={menu}
            label={`More for ${row.title}`}
            name={row.title}
            detail={hostLabelOf(row)}
            groups={groups}
          />
        </div>
      </div>
      <Working state={state} />
      {state.kind === "uncloned" && <p className="code-row-status">Not cloned yet</p>}
      {state.kind === "failed" && (
        <pre className="code-reason" role="alert">
          {state.reason}
        </pre>
      )}
      {state.kind === "ready" &&
        record?.files !== undefined &&
        record.files.files._tag !== "current" && (
          <p className="code-row-status" role="status">
            {record.files.files._tag === "behind" ? "Clone files behind" : "Clone files unread"}:{" "}
            {record.files.files.reason}
          </p>
        )}
      <ProblemNotice problem={problem} />
    </li>
  );
}
