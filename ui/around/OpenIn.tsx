// Open in, in a thread's header: the editors found on this computer when the
// menu opens, the system's file manager, each repository's page on its host,
// and the worktree's preview page where its trusted code.json names one. What
// opens is the worktree the header names (the Git button's), else the
// thread's folder. The editors, the file manager and the preview open on the
// thread's computer's own screen, so they are offered only to the person at
// it (`useHere`); elsewhere Open in lists the repositories' pages alone, and
// isn't drawn without one. On a compact page it is a row of the window's sheet.
import { problemOf } from "@matter/sdk";
import type { QuarkClient } from "@matter/sdk/window";
import { useCall, useCommand, useComputer, useHere, useLive, useRead } from "@matter/sdk/window";
import {
  ActionMenu,
  Button,
  type MenuAction,
  ProblemNotice,
  useActionMenu,
  useCompact,
} from "@matter/ui";
import * as Option from "effect/Option";
import { useState } from "react";
import { openInService } from "../../src/around/service.ts";
import { hostRepoOf } from "../../src/domain/hosts/repo.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { commands } from "../../src/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { hasPlace } from "../acts/place.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { useSheetRows } from "../git/act-link.ts";
import { useChosen } from "../git/chosen.ts";
import { shortcutHint } from "../shortcut-hint.ts";
import { HeaderHint, Said, useHeaderMenu, useHeaderReveal } from "../thread/Header.tsx";
import "./open-in.css";

/** How the last try went, when it failed. */
type Problem = { readonly message: string; readonly guidance?: string };

export function OpenIn({ thread, client }: { thread: Thread; client: QuarkClient }) {
  const inMenu = useHeaderMenu();
  const reveal = useHeaderReveal();
  const menu = useActionMenu();
  const here = useHere();
  const unreached = useComputer()?.reached === false;
  const compact = useCompact();
  // The sheet's row has unfolded once.
  const [unfolded, setUnfolded] = useState(false);
  // Its keys press its button, as the keyboard does: the menu opens on its first app.
  useCommand(commands.openIn, () => {
    if (compact) return;
    reveal();
    if (!menu.open) menu.button.ref.current?.click();
  });
  // A repository on one of the hosts has a page there, which opens anywhere.
  const paged = useLive(repositoriesService.repositories, (rows) =>
    rows.some(
      ({ id, source }) =>
        thread.repositories.some((each) => each.repositoryId === id) &&
        source._tag === "remote" &&
        Option.isSome(hostRepoOf(source.url)),
    ),
  );
  const threadId = thread.id;
  const membershipId = useChosen(thread).membership?.id ?? null;
  // Looked for each time it opens: an app installed meanwhile is offered.
  const found = useRead(
    openInService.targets,
    menu.open || unfolded ? { threadId, membershipId } : undefined,
  );
  const open = useCall(openInService.openInEditor);
  const [problem, setProblem] = useState<Problem>();
  /** Shows how a try went: its problem, or none once one worked. */
  const tried = (attempt: Promise<unknown>) => {
    setProblem(undefined);
    attempt.catch((error: unknown) => setProblem(problemOf(error)));
  };
  const entries: MenuAction[] =
    found.kind === "failed"
      ? [{ label: found.problem.message, disabled: true, onSelect: () => {} }]
      : found.kind !== "ready"
        ? [{ label: "Looking for apps…", disabled: true, onSelect: () => {} }]
        : [
            ...(here ? found.value.editors : []).map((editor) => ({
              label: editor.name,
              onSelect: () =>
                void open.run({ threadId, membershipId, editor: editor.id }).then((ran) => {
                  setProblem(ran.ok || ran.problem === undefined ? undefined : ran.problem);
                }),
            })),
            ...(here
              ? [
                  {
                    label: found.value.files,
                    onSelect: () => tried(client.openPath(found.value.folder)),
                  },
                ]
              : []),
            ...found.value.pages.map((page) => ({
              label:
                found.value.pages.length > 1 ? `${page.repository} on ${page.host}` : page.host,
              onSelect: () => tried(client.openExternal(page.url)),
            })),
            ...(found.value.preview === null || !here
              ? []
              : [
                  {
                    label: "Preview",
                    onSelect: () => tried(client.openExternal(found.value.preview ?? "")),
                  },
                ]),
          ];
  // Not at its computer, only a repository's page opens from here.
  const offered = hasPlace(thread) && (here || paged);
  useSheetRows(
    "openIn",
    compact && offered
      ? [
          {
            kind: "submenu",
            label: "Open in",
            icon: "ownWindow",
            disabled: unreached,
            groups: [entries],
            onOpen: () => {
              setUnfolded(true);
              found.again();
            },
          },
        ]
      : undefined,
  );
  if (!offered) return null;
  if (compact)
    return (
      <Said>
        <ProblemNotice problem={problem} />
      </Said>
    );
  return (
    <div className="code-open-in">
      <HeaderHint label={shortcutHint("Open in", commands.openIn)}>
        <Button
          {...menu.button}
          size="sm"
          className="code-header-control"
          icon={<ChromeIcon name="open" />}
          active={menu.open}
          aria-label="Open in"
          busy={open.busy}
          disabled={unreached}
          onClick={(event) => {
            if (!menu.open) found.again();
            menu.button.onClick(event);
          }}
        >
          {inMenu ? <span className="code-header-label">Open in</span> : null}
        </Button>
      </HeaderHint>
      <ActionMenu menu={menu} label="Open in" groups={[entries]} />
      <ProblemNotice problem={problem} className="code-open-in-problem" />
    </div>
  );
}
