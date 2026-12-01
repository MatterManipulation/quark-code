// The panel's place for adding beside a thread: a page by its address, a
// worktree's dev server, or any quark's item through Matter's own Gluons
// list, which also lists what the thread holds with each one's standing.
// What is added comes forward in the panel (`RightPanel`); the calls are the
// panel's (`hold-changes.tsx`), so they go on when this place goes.
import { type GluonRef, gluonKey } from "@matter/sdk";
import { useLive } from "@matter/sdk/window";
import { Button, GluonList, TextField } from "@matter/ui";
import { type ReactNode, useId, useState } from "react";
import { serversService } from "../../src/around/servers-service.ts";
import { gluonsOf, type Held, heldKey, isVideo } from "../../src/stored/holds.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { DevServers } from "./DevServers.tsx";
import { useHoldChanges } from "./hold-changes.tsx";
import { heldChange, withVideosInPlace } from "./panel-tabs.ts";

/** What the place says while Browser isn't there. */
const missingWords = (availability: "connecting" | "unavailable") =>
  availability === "connecting"
    ? "Browser is starting: a page opens in your browser until it is ready."
    : "Browser isn't installed or is off: a page opens in your browser.";

export function AddBeside({ thread, held }: { thread: Thread; held: Held }) {
  const availability = useLive(serversService.browser);
  const { outside } = useHoldChanges();
  return (
    <div className="code-add">
      <OpenPage>
        {availability !== "connected" && <p className="code-hint">{missingWords(availability)}</p>}
        {outside !== undefined && (
          <p className="code-hint" role="status">
            Opened {outside} in your browser.
          </p>
        )}
      </OpenPage>
      {thread.repositories.length > 0 && <DevServers thread={thread} />}
      <Gluons thread={thread} held={held} />
    </div>
  );
}

/** An address the person types, opened as Browser's tab and held; under
 * it, what the place says of Browser. */
function OpenPage({ children }: { children: ReactNode }) {
  const heading = useId();
  const changes = useHoldChanges();
  const [typed, setTyped] = useState("");
  const address = typed.trim();
  return (
    <section className="code-add-section" aria-labelledby={heading}>
      <h3 id={heading} className="code-add-heading">
        Open a page
      </h3>
      <form
        className="code-add-page"
        onSubmit={(event) => {
          event.preventDefault();
          if (address === "") return;
          // The field is ready for the next at once; each opens in turn.
          setTyped("");
          changes.openPage(address);
        }}
      >
        <TextField
          size="sm"
          value={typed}
          onChange={(event) => setTyped(event.currentTarget.value)}
          placeholder="localhost:4173 or a web address"
          aria-labelledby={heading}
          spellCheck={false}
          autoCapitalize="off"
        />
        <Button size="sm" type="submit" busy={changes.waiting("page")} disabled={address === ""}>
          Open
        </Button>
      </form>
      {children}
    </section>
  );
}

/** Matter's list of the gluons the thread holds, with Add from a quark at its head.
 * What the person changed shows at once, until Code has it. A video held
 * isn't a gluon: it keeps its place among them. */
function Gluons({ thread, held }: { thread: Thread; held: Held }) {
  const changes = useHoldChanges();
  const [changed, setChanged] = useState<readonly GluonRef[]>();
  const saving = changes.waiting("gluons");
  if (changed !== undefined && !saving) setChanged(undefined);
  return (
    <section className="code-add-section code-add-gluons" aria-busy={saving || undefined}>
      <GluonList
        held={saving && changed !== undefined ? changed : gluonsOf(held.items)}
        listKey={`code-thread-${thread.id}`}
        label="Gluons"
        // A thread never holds itself.
        holder={{ kind: "thread-gluon", id: thread.id }}
        onChange={(next) => {
          const before = changed ?? gluonsOf(held.items);
          const change = heldChange(before, next);
          setChanged(next);
          for (const gluon of change.added) changes.hold(gluon);
          // Of what the person saw, the ones left out go and the rest keep
          // the list's order; one just added goes at the strip's end, as a
          // tab strip adds.
          const added = new Set(change.added.map(gluonKey));
          const videos = held.items.filter(isVideo).map(heldKey);
          changes.arrange(
            [...before.map(gluonKey), ...videos],
            withVideosInPlace(
              held.items,
              change.order.filter((key) => !added.has(key)),
            ),
          );
        }}
      />
    </section>
  );
}
