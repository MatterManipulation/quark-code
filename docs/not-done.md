# Not done

What Code doesn't do yet, and why. A row goes when it's done.

| What | Why | Where it stands |
| --- | --- | --- |
| The drawer's terminal has no `$PORT` | Terminal's `open` takes no environment, so a dev server started there is told the port by hand | `around/drawers.ts`; Terminal's contract would gain one |
| Dev servers are looked for every 10 s, not 5 s | Matter's poller takes no gap under 10 s (`MIN_PACE_MS`) | `around/servers.ts`, `LOOK_GAP` |
| An editor found on Windows doesn't open | Matter ends every program a quark starts with its run there, and offers no launch outside it | `around/open-in.ts`; asked of Matter |
| Rewind before a message and return its prompt and attachments | The kit forks after a completed turn and exposes no composer draft setter or message action | History offers **Continue after this turn**; full message editing needs Matter |
| Expand a Fix or Watch news line in the conversation | Matter draws told lines without an expansion action | Code attaches the feedback for the agent; PR comments and checks open from the PR row |
| Delete a merged branch's local copy from Code | Removing a clone's refs needs its own review and drift checks | The PR tab's Delete branch deletes the host's branch; the clone keeps its own |
| Refresh on every terminal command exit | Terminal’s public contract exposes no command-completion event | Shown threads read Git again as their agent ends a tool call, at focus, and every 30 seconds; Code’s own merge action refreshes on completion |
| The thread list's terminal mark and the hover card's "N terminal processes running" (T3's) | Terminal's contract says nothing of whether a process runs in a thread's terminal | Rows and cards draw neither (`ui/list/Row.tsx`, `HoverCard.tsx`); Terminal's contract would say it |
| GitHub stacks | Out of scope for now. A stacked pull request reads and merges as a single one | T3's stack flags and section are left out (`domain/prs/detail.ts`, `guides/prompt.ts`) |
| Add to agent on a pull request's line draft, Add to chat on its comments and threads, and Ask about a pull request (T3's chip and question in the agent's message box) | Matter offers no way to put a passage into a quark's own agent's draft: `client.handToDraft` takes an address Matter gives only with another agent's call, and `@matter/ui` exports no insert into a conversation's draft | The draft offers Add to review alone (`ui/pr/Threads.tsx`); the passage's framing is ready in `src/prs/quoted.ts` (`quotedForAgent`); asked of Matter |
| Images in the Code tab's diff (T3 shows the head's image) | Code loads no image a host names (as the PR tab's Markdown) | A binary file says so in place of its lines |
| T3's quick actions on a row while Shift is held, and closing rows by a sweep, on the Pull requests page | No new shortcut or gesture was approved for the page | Rows open the pull request; their acts are in its header |
| A Bitbucket fork's pull request from the Pull requests page | Bitbucket's answer names no fork, so Code reads its head branch as the repository's own and a hand-off's thread fails `BRANCH_GONE` | GitHub's forks get Explain alone, on a branch of Code's |
| Explain again on a fork's pull request from the page | Its thread's branch is Code's own (`code/pr-<n>`), so it isn't found as the head branch's thread and each Explain starts another | Repeats in one run are caught by the hand-off's key |
| A review guide for a pull request from a fork | Code's clone holds origin's branches, and a fork's head is on none of them; T3 fetches the host's head ref | `guides/checkout.ts` fails with "Could not find head …"; fetching it would go through the sync lane |
| A review guide's question in the thread's draft (T3 puts it in the composer) | Matter offers no way to put a passage into a quark's own agent's draft | The question goes to the thread's agent as a message, with the stop as context (`guides/ask.ts`) |
