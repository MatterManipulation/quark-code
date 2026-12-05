// The terminal drawer under a thread's chat: the thread's terminal, which
// Terminal runs and draws as its own gluon, held here at the drawer's size.
// The title row's Terminal button (or its shortcut) opens and closes it;
// opening it asks Code for the thread's terminal in the repository the
// details card has chosen, which Code opens through Terminal the first time
// and shows again after. Without Terminal the drawer is there and says what
// to do, until Terminal comes.
import type { GluonRef } from "@matter/sdk";
import { useCall, useCommand, useComputer, useLive } from "@matter/sdk/window";
import { Button, GluonBox, ProblemNotice, Tooltip, useEscapeToClose } from "@matter/ui";
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { drawerService } from "../../src/around/drawer-service.ts";
import { gitService } from "../../src/git/service.ts";
import { commands } from "../../src/service.ts";
import { NEW_DRAWER } from "../../src/stored/terminals.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { hasPlace } from "../acts/place.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { chosenOf } from "../git/chosen.ts";
import { shortcutHint } from "../shortcut-hint.ts";
import { DRAWER_STEP, drawerHeight } from "./drawer-height.ts";
import { titleButton } from "./title-button.ts";

/** What the drawer says while Terminal isn't there, by Matter's word on it. */
export const missingWords = (availability: "connecting" | "unavailable") =>
  availability === "connecting"
    ? "Terminal is starting."
    : "The terminal drawer needs Terminal: install it from Quarks, or turn it on in Settings → Quarks.";

/** The thread's drawer as Code keeps it, or a new one's. */
const useDrawer = (thread: Thread) =>
  useLive(drawerService.drawers, (drawers) => drawers[thread.id] ?? NEW_DRAWER);

/** The title row's Terminal action, and the shortcut, that open and close
 * the drawer: none for a thread with no place to open it in. Closed by
 * either, the focus stays on the title row's Terminal, found from `from`'s
 * element: it isn't lost with the drawer, nor with the terminal it held. */
export function useTerminalToggle(thread: Thread, from: () => Element | null) {
  const drawer = useDrawer(thread);
  const set = useCall(drawerService.setDrawer);
  const unreached = useComputer()?.reached === false;
  const closing = useRef(false);
  const toggle = () => {
    if (unreached) return;
    closing.current = drawer.open;
    void set.run({ threadId: thread.id, open: !drawer.open });
  };
  useCommand(commands.toggleTerminal, toggle);
  useEffect(() => {
    if (drawer.open || !closing.current) return;
    closing.current = false;
    const focused = document.activeElement;
    const lost =
      focused === null ||
      focused === document.body ||
      !focused.isConnected ||
      focused.closest(".code-drawer") !== null;
    const at = from();
    if (lost && at !== null) titleButton(at, "Terminal")?.focus();
  }, [drawer.open, from]);
  return {
    offered: hasPlace(thread),
    open: drawer.open,
    off: unreached,
    toggle,
    problem: set.problem,
  };
}

export function TerminalDrawer({ thread }: { thread: Thread }) {
  const drawer = useDrawer(thread);
  const set = useCall(drawerService.setDrawer);
  const [dragged, setDragged] = useState<number>();
  const shown = drawerHeight(dragged ?? drawer.height, window.innerHeight);
  // The repository as Code keeps it (not one just picked): Code opens there.
  const kept = useLive(gitService.chosen, (all) => all[thread.id]);
  const keptChosen = chosenOf(thread.repositories, kept).membership?.id;
  const drawn = drawer.open && hasPlace(thread);
  // A step of the system's Back. Held to the title, which takes no key, so
  // Escape stays the terminal's own.
  const title = useRef<HTMLHeadingElement>(null);
  useEscapeToClose(
    () => void set.run({ threadId: thread.id, open: false }),
    drawn,
    () => title.current,
  );
  if (!drawn) return null;
  return (
    <section className="code-drawer" aria-label="Terminal" style={{ height: shown }}>
      <Edge
        height={shown}
        drag={setDragged}
        keep={(height) => {
          setDragged(undefined);
          void set.run({ threadId: thread.id, height });
        }}
      />
      <div className="code-drawer-head">
        <h2 ref={title} className="code-drawer-title">
          Terminal
        </h2>
        <Tooltip label={shortcutHint("Hide the terminal", commands.toggleTerminal)}>
          <Button
            size="xs"
            variant="ghost"
            aria-label="Hide the terminal"
            icon={<ChromeIcon name="close" />}
            onClick={(event) => {
              const toggle = titleButton(event.currentTarget, "Terminal");
              void set.run({ threadId: thread.id, open: false }).then((ran) => {
                if (ran.ok) toggle?.focus();
              });
            }}
          />
        </Tooltip>
      </div>
      {/* Drawn anew for another repository chosen in the details card, once Code
          keeps that choice: a terminal answered late for the one before is
          dropped with it. */}
      <Body key={keptChosen ?? ""} thread={thread} />
    </section>
  );
}

/** The drawer's top edge, dragged or moved with the arrow keys; the height is
 * kept once, where the drag ends. */
function Edge({
  height,
  drag,
  keep,
}: {
  height: number;
  drag(height: number): void;
  keep(height: number): void;
}) {
  const start = useRef<{ y: number; height: number } | null>(null);
  const at = (event: PointerEvent) =>
    start.current === null
      ? height
      : drawerHeight(start.current.height + start.current.y - event.clientY, window.innerHeight);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a draggable edge, which an <hr> can't be
    <div
      className="code-drawer-edge"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Terminal height"
      aria-valuenow={height}
      tabIndex={0}
      onPointerDown={(event) => {
        start.current = { y: event.clientY, height };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (start.current !== null) drag(at(event));
      }}
      onPointerUp={(event) => {
        if (start.current === null) return;
        keep(at(event));
        start.current = null;
      }}
      onKeyDown={(event: KeyboardEvent) => {
        const by =
          event.key === "ArrowUp" ? DRAWER_STEP : event.key === "ArrowDown" ? -DRAWER_STEP : 0;
        if (by === 0) return;
        event.preventDefault();
        keep(drawerHeight(height + by, window.innerHeight));
      }}
    />
  );
}

/** The thread's terminal in the chosen worktree, asked for as the drawer
 * opens; what to do while Terminal isn't there. */
function Body({ thread }: { thread: Thread }) {
  const availability = useLive(drawerService.terminal);
  const show = useCall(drawerService.showTerminal);
  const [gluon, setGluon] = useState<GluonRef>();
  const there = availability === "connected";
  const { run } = show;
  const threadId = thread.id;
  useEffect(() => {
    if (!there) return;
    setGluon(undefined);
    void run({ threadId }).then((ran) => {
      if (ran.ok) setGluon(ran.value.gluon);
    });
  }, [there, run, threadId]);
  const again = () =>
    void run({ threadId }).then((ran) => {
      if (ran.ok) setGluon(ran.value.gluon);
    });
  // Matter says when Terminal comes: the terminal is asked for then.
  if (!there)
    return (
      <p className="code-drawer-state" role="status">
        {missingWords(availability)}
      </p>
    );
  if (gluon !== undefined)
    return (
      <div className="code-drawer-terminal">
        <GluonBox gluon={gluon} fill />
      </div>
    );
  if (show.problem !== undefined)
    return (
      <div className="code-drawer-state">
        <ProblemNotice problem={show.problem} />
        <Button size="sm" onClick={again}>
          Try again
        </Button>
      </div>
    );
  return (
    <p className="code-drawer-state code-hint" aria-busy="true">
      Opening the thread's terminal…
    </p>
  );
}
