// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/ProjectScriptsControl.tsx
// The repository's scripts in the thread's header, as T3's project scripts:
// Run <name> for the first, the others and Add action in its menu. They are
// `.matter/code.json`'s `scripts`, run only as trusted with its other
// commands; Add action opens that file in the worktree in the person's
// editor. A script runs in the worktree the header acts on, one at a time.
// On a compact page they are rows of the window's sheet.
import { useCall, useComputer, useHere, useLive, useRead } from "@matter/sdk/window";
import { Button, Icon, ProblemNotice, useCompact, usePopoverMenu } from "@matter/ui";
import { useContext, useState } from "react";
import { openInService } from "../../src/around/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { COMMANDS_PATH, scriptAct } from "../acts/head.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { ClientContext } from "../client.ts";
import { type SheetRow, useSheetRows } from "../git/act-link.ts";
import { useChosen } from "../git/chosen.ts";
import { useReadAgainAt } from "../review/reading.ts";
import { HeaderHint, Said, useHeaderMenu } from "./Header.tsx";

/** What the scripts' part waits for before it reads anything: the runs' state. */
export const useScriptRunsArrived = () => {
  useLive(threadsService.scriptRuns);
};

const NO_SCRIPTS: { readonly trusted: boolean; readonly names: readonly string[] } = {
  trusted: false,
  names: [],
};

export function Scripts({ thread }: { thread: Thread }) {
  const { membership } = useChosen(thread);
  const there = membership !== undefined && membership.worktree._tag === "present";
  if (!there) return null;
  return <ScriptsOf key={membership.id} thread={thread} membership={membership} />;
}

function ScriptsOf({
  thread,
  membership,
}: {
  thread: Thread;
  membership: Thread["repositories"][number];
}) {
  const { id: membershipId, repositoryId } = membership;
  const inMenu = useHeaderMenu();
  const client = useContext(ClientContext);
  const trust = useLive(repositoriesService.repositories, (rows) => {
    const row = rows.find((row) => row.id === repositoryId);
    return JSON.stringify([row?.trust, row?.trustedSettings]);
  });
  const listed = useRead(threadsService.scripts, { membershipId });
  useReadAgainAt(trust, listed);
  const run = useLive(threadsService.scriptRuns, (all) => all[membershipId]);
  const start = useCall(threadsService.runScript);
  const stop = useCall(threadsService.stopScript);
  const open = useCall(openInService.openFile);
  // Its computer isn't reached now: nothing runs or opens there.
  const unreached = useComputer()?.reached === false;
  // Add action opens the file in the editor of the thread's computer: only
  // for the person at it.
  const here = useHere();
  const [createFile, setCreateFile] = useState(false);
  const [shownOutput, setShownOutput] = useState<typeof run>();
  const showOutput = shownOutput !== undefined && shownOutput === run;
  const { open: shown, setOpen, wrap, trigger, close, onKeyDown } = usePopoverMenu();
  const compact = useCompact();
  const { trusted, names } = listed.kind === "ready" ? listed.value : NO_SCRIPTS;
  const [first, ...rest] = names;
  const offered = listed.kind === "ready" && (first !== undefined || here);
  const addAction = () => {
    setCreateFile(false);
    void open
      .run({ threadId: thread.id, membershipId, path: COMMANDS_PATH, openFolderIfMissing: true })
      .then((ran) => {
        if (!ran.ok) return;
        if (!ran.value.opened) void client?.openPath(ran.value.path);
        setCreateFile(ran.value.create === true);
      });
  };
  const running = run?.running === true;
  const act = scriptAct({ first, trusted, run, away: unreached });
  const press = () => {
    if (first === undefined) return addAction();
    if (running) return void stop.run({ membershipId });
    void start.run({ membershipId, name: first });
  };
  const others = [
    ...rest.map((name) => ({
      label: `Run ${name}`,
      disabled: !trusted || running,
      onSelect: () => void start.run({ membershipId, name }),
    })),
    ...(here ? [{ label: "Add action", disabled: false, onSelect: addAction }] : []),
  ];
  const rows: readonly SheetRow[] = [
    {
      id: "run",
      label: act.label,
      icon: first === undefined ? "add" : running ? "stop" : "run",
      // Away, Matter's line over the window says why.
      disabled: act.off && (unreached || act.hint),
      busy: start.busy,
      onSelect: press,
    },
    ...(first !== undefined && others.length > 0
      ? [
          {
            kind: "submenu" as const,
            label: "Script actions",
            icon: "more" as const,
            disabled: unreached,
            groups: [others],
          },
        ]
      : []),
  ];
  useSheetRows("scripts", compact && offered ? rows : undefined);
  if (!offered) return null;
  const said = (
    <Said>
      {createFile && <div role="status">Create {COMMANDS_PATH} in this worktree.</div>}
      {run !== undefined && !run.running && (
        <>
          {run.failure !== null || (run.code !== null && run.code !== 0) ? (
            <div role="status">
              {run.failure === null
                ? `${run.name} failed (exit ${run.code})`
                : `${run.name} couldn't start`}
            </div>
          ) : null}
          {(run.output !== "" || run.failure !== null) && (
            <>
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={showOutput}
                onClick={() => setShownOutput(showOutput ? undefined : run)}
              >
                Script output
              </Button>
              {showOutput && <pre className="code-script-output">{run.output || run.failure}</pre>}
            </>
          )}
        </>
      )}
      <ProblemNotice problem={start.problem ?? stop.problem ?? open.problem} />
    </Said>
  );
  if (compact) return said;
  return (
    <span ref={wrap} className="matter-menu-field code-scripts">
      <HeaderHint label={act.hint}>
        <Button
          size="sm"
          className="code-header-control"
          icon={<ChromeIcon name={running ? "close" : "play"} />}
          aria-label={act.label}
          disabled={act.off}
          busy={start.busy}
          onClick={press}
        >
          {inMenu || first !== undefined ? (
            <span className="code-header-label">{act.words}</span>
          ) : null}
        </Button>
      </HeaderHint>
      {first !== undefined && (
        <Button
          ref={trigger}
          size="sm"
          className="code-header-control"
          aria-label="Script actions"
          aria-haspopup="menu"
          aria-expanded={shown}
          disabled={unreached}
          icon={<Icon name="chevronDown" />}
          onClick={() => setOpen(!shown)}
        />
      )}
      {shown && (
        <div
          role="menu"
          aria-label="Script actions"
          className="matter-menu code-scripts-menu"
          onKeyDown={onKeyDown}
        >
          {others.map((each) => (
            <button
              key={each.label}
              type="button"
              role="menuitem"
              className="matter-menu-item"
              disabled={each.disabled}
              onClick={() => {
                close();
                each.onSelect();
              }}
            >
              <span className="matter-menu-check" aria-hidden="true" />
              <span className="matter-menu-name">{each.label}</span>
            </button>
          ))}
        </div>
      )}
      {said}
    </span>
  );
}
