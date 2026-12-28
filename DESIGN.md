# Code

Code owns clones of the person's repositories and the threads that work in
them. A thread is a Matter agent Code starts, in a folder of its own, with a
worktree per repository it works in. This file is how it is built.

Code imports Browser's and Terminal's contracts through `@matter/browser`
and `@matter/terminal`, from the copies it carries in `contracts/`, which its
package names: an install and `matter-quark check`, `test` and `build` take
them before an installed provider's, and Matter connects Code to Browser and
Terminal at run time when their members fit.

## How the backend is put together

`src/index.ts` builds one graph of services for the run and serves its
declared services from it (fifteen: fourteen services and the thread gluon, with
no contract of Code's own), and Matter's hook `Copies`. Each service owns one thing, and the handlers
(`*/handlers.ts`) only compose them.

| Service | Owns |
| --- | --- |
| `Paths` (`stored/paths.ts`) | The one mapping from ids to folders |
| `Store` (`stored/store.ts`) | `store.db`: opening it, and the one way to read or write it |
| `Repositories`, `Connections` (`repositories/`) | Their rows and the windows' copy of them |
| `Syncing` (`repositories/syncing.ts`) | The domain's sync lane bound to Code: `sync.json`, what the lane does now, one asked-for clone or fetch a repository at a time |
| `Threads` (`threads/threads.ts`) | Threads, memberships, setups' ends and held first messages: rows and the windows' copy |
| `ThreadAgents` (`threads/agents.ts`) | Each thread's agent in Matter: opening it, and where each stands as Matter lists it |
| `Setups` (`threads/setups.ts`) | A membership's worktree being made and set up, one at a time each |
| `Copies` (`threads/copies.ts`) | A subagent's own worktrees, as Matter's `Copies` asks for them: `plan` takes a branch at what its starter has checked out, `open` has them there before each of its turns; a job of its own, one at a time a copy, beside the thread's lane |
| `FirstMessages` (`threads/first-message.ts`) | Getting a held first message to its agent, once |
| `PullRequests` (`prs/prs.ts`) | `pull_requests`: the pull request Code made or took for each membership |
| the git service (`git/`) | The one button: where a branch stands, the commit dialog, push, Create PR, over the domain's `Commits` and `Pushes` |
| `Points` (`review/points.ts`) | A point at each turn's start and end, the points that couldn't be taken, and a thread's turns |
| `Settling` (`list/settling.ts`) | A thread settled by hand or after seven quiet days: its worktrees settled once its Undo has passed; its hourly check runs cleanup too |
| `Cleanup` (`list/cleanup.ts`) | Settings → Storage: the person's rules, the last run, and one run at a time over every worktree |
| `Listed` (`threads/listed.ts`) | The Worktrees list's worktrees, and the one removal of one changes and all (`removeListed`), Delete now's and cleanup's |
| `Search` (`list/search.ts`) | Threads found by title, branch and repository, and by what was said, from an index of the agents' journals |
| `OpenIn` (`around/open-in.ts`) | The editors on this computer: finding them (macOS, Linux, Windows), and opening a folder, or a file at a line, in one |
| `Drawers` (`around/drawers.ts`) | Each thread's terminal drawer, and the terminal Terminal opened for it |
| `Servers` (`around/servers.ts`) | The dev servers of each thread a window shows, from one paced look |
| `Holds` (`around/holds.ts`) | `thread_holds`: what each thread holds beside it, by Matter's references or a video's path, and a page opened as Browser's tab for a thread |
| `Ports` (`around/ports.ts`) | Whether something answers on a port of this computer: one local connect (part of `provide`) |
| `Turns` (`list/turns.ts`) | Each agent's turn as Code sees it this run: when it started, and an end the person hasn't seen |
| `Starts` (`threads/starts.ts`) | Starting threads, for the start page's box (`begin`, which waits for a clone under way) and an agent's `start_thread`, in one repository or several (`more`, cloned, each from its default branch, joined before anything works in the thread; the first message waits until every worktree is made, `Setups`' `allMade`); the sends waiting for a clone |
| the files service (`files/`) | A thread's Files: a folder of its own at a time, a file read for the panel, inside its folder by real path |
| `Guides` (`guides/guides.ts`), `KeptGuides` (`guides/kept.ts`) | Review guides' runs and their writers; the kept guides |
| `Acts` (`threads/acts.ts`) | What a card about a thread showed (`reviewed`), and the one way an act that removes or overwrites goes (`confirmed`) |
| the domain (`domain/`) | Git, the hosts, sync, worktrees, checkpoints, diffs, commits |

What reaches outside Code is the quark's `provide` layer and nothing else: the
programs it starts (`Programs`, on Matter's `Processes`), the hosts' HTTP, and
the computer Open in looks for apps on and names itself by (`Desktop`). A test stands in for those
three and for Matter's own services, and runs everything else as it is.

Work that goes on after the call that asked for it (a clone, a connection's
check, a worktree's setup) is a job (`jobs.ts`): one a key at a time, forked
into the run's scope, a second for the same key refused while it runs. It
keeps how it ended where the person reads it: a repository's sync record, a
connection's account, a membership's setup. What the windows read of work
under way (`progress`, `checking`, `settingUp`) follows the jobs running.

Folder reads (`threads/folder.ts`) compose Effects through Files, Open in and
removal reviews. Each filesystem call is wrapped where it runs; a file handle
is scoped, and real-path checks still surround the use of the file.

Hook discovery and digests, include-file copies, clone replacement and restore
writes also compose Effects. Hook names and digests keep the raw bytes Git
uses. Restore takes one planned file at a time: it stages the file, checks
its destination again, changes it and cleans what it staged. The files before
one that stopped it stay written, and the point taken before the restore holds
them as they were; its per-repository write is uninterruptible. Clone
replacement finishes its rename or rollback before releasing the clone's
serial lane. Include copies finish their bounded, ordered copy before
interruption releases their owner: the worktree is already kept, and a retry
reuses its folder without copying those files again.

The remaining backend IO is a single wrapped Node or library call at its
use site. HTTP keeps the request and its bounded body iterator in one scope;
interruption aborts the request even while waiting for another body chunk.
Installer-path expansion and removed-clone cleanup compose Effects too.
The React window keeps its promise event handlers.

## Where each fact lives

| Fact | Owner | Notes |
| --- | --- | --- |
| Repositories, their trust | SQLite, `repositories` | Source as given, or none for one made here. Trust in its commands: untrusted, the repository (no commands file), or the hash of the trusted commands text. Trust in its clone's own Git settings: the digest of each setting shown, name and value |
| Whether a clone is there | The disk | A clone's folder is put in place whole, so the folder being there is the clone being made. Nothing stores it. A removal renames the clone's folder (`c/.removed-<id>`) and deletes it from there; what is left under that name is deleted when Code starts. A clone with no row is never deleted: rows can be lost where commits aren't. So a stop between a removal's row going and its rename leaves the folder, unlisted, for the person |
| How its last fetch went | `sync.json` (`State.stored`), by repository id | The domain's record: last fetch, last failure, backoff, where the clone's files stood after it (`files`, with `fromOrigin`) |
| Connections | SQLite, `connections` | At most one a host; the account is the host's last answer or its failure. Tokens are Matter's secrets, `token:<connection>` |
| Connection permissions and token forms | `domain/hosts/connection-needs.ts` | Cards, the Connections row and failures import it. `node scripts/connections-docs.ts` generates the README's connecting section and the manifest guide from it, in its place; `test/connections.test.ts` fails when either differs |
| Threads | SQLite, `threads` | Title, agent key, placement, order |
| Memberships | SQLite, `thread_repositories` | One fact for its worktree: planned, present (branch, base, `PORT`, and whether settling has yet to act or kept it) or removed (branch, base). Beside it, the branch on origin it starts from (`start_branch`), or none for the default branch as it is when read: chosen as it joins, changed only while planned (`set_up_worktree`), kept after. The branch is Git's: written when the worktree is made, then by the read of where it stands (`git/standing.ts`, read and written in the membership's lane, so two reads of the same worktree write in the order they read while distinct repositories read in parallel) whenever Git has it on another (a commit on a new branch, the agent's own `git switch`); a detached or removed worktree keeps the last. Read from Git each time instead, a thread whose worktree is removed (settled) or gone would name no branch, Restore, Unsettle and the making again of a missing worktree would have no branch to make it on, and search and ⌘K would ask Git once per thread |
| A subagent's own worktrees (a copy) | SQLite, `subagent_copies`, a row a repository (`stored/copies.ts`) | The subagent's Matter id and name, its folder, its branch and base from the start, its worktree present or removed, its port, and a settle still to do or kept, as a membership's. The branch follows Git's as a turn asks for it and as it settles. Settling and unsettling the thread marks them in the thread's own write. No setup's end is kept: one runs where the worktree was made or made again, and never by a later message |
| How a worktree's last setup ended | SQLite, `setups`, by membership | Done, or failed at a step with why and the end of its output. Never one under way |
| A first message on its way | SQLite, `sends`, by thread | Written in the transaction that makes the thread; gone once the agent has it; its failure when the agent didn't take it |
| The engine and choices last started on from the box | `last-target.json` | Written when a send from the box starts a thread, from the box's own pick (its engine, model and effort; not "Run on another model"'s); what the box opens with, one for Code |
| The start page's draft | Matter, under the draft name `start` | Matter's box keeps it through a restart and clears it when a send resolves |
| A membership's pull request | SQLite, `pull_requests`, by membership | Its host, repository, number, source branch and merge time, plus the last title/base/head for completed threads. Checks and comments stay live in memory |
| What each kept pull request says now | Memory, `git.prStatuses` | One snapshot from the pull request lane's reads, by the pull request's key |
| The Pull requests page's list | Memory, `PrLists` (`prs/lists.ts`) | Each host's pages of each shown list as last read, kept on the lane for 30 s, and agents' continuations behind their handles (the last 256); nothing stored, so a window opened after a restart waits for its first read |
| Viewed marks on a Bitbucket pull request's files | SQLite, `pr_viewed` (`prs/viewed-marks.ts`), by repository, pull request number, viewer and path | The revision each file was ticked at; gone with its repository. Bitbucket keeps no reader's marks. GitHub's marks are GitHub's own |
| A review being written: its line comments and summary | The window's memory (`ui/pr/review-store.ts`) | T3's `pullRequestReviewStore`: gone with a reload, as Code keeps no draft |
| Where a branch stands (the button's label), with the files to commit or the commits to push | Git | Read on arrival, focus, turn edges and after actions; as its agent ends a tool call that may change files, a setup or script of Code's ends, and every 30 seconds while shown (`git.localChanges`); never stored. As in T3 Code, nothing watches a worktree. With several repositories the details card reads every one in one call (`git.standings`, each repository's standing or failure) at arrival, turn edges, as it shows again and on Show more, so each stored branch follows its worktree |
| A thread's checkpoints | The refs, `refs/code/checkpoints/<thread>/<n>` in each clone | Each point is a private commit per repository, its subject saying why it was taken and which repositories it holds. Nothing else stores a point |
| A point that couldn't be taken | SQLite, `missed_points`, by thread | Its turn's start or end, and why (a `Failure`), for as long as the thread |
| Conversations on lines | SQLite, `line_threads` and `line_messages`, by thread (`review/lines.ts`) | Where each is (repository, file, its pair of sides, side and lines), the lines as they were, when the person resolved it, and its messages in order with who wrote each, each once. Whether one is outdated is read from the files each time |
| A settle still to do | Membership, `thread_repositories.settling` | Pending at Settle. After Undo passes, removal clears it and a worktree settling keeps is marked kept. Restore clears the mark |
| What an agent is doing | Matter | Matter's one list of the agents this run opened (`Agents.statuses`), read live (`agents`, by agent key), never stored |
| A setup under way (with when its step began), a clone's progress, a check under way, a commit or push Git is still on | Memory | Live states, empty at start |
| When a thread's turn started, and an end the person hasn't looked at | Memory, `thread-list.turns` | From Matter's list (`Agents.statuses`); a restart forgets it |
| A thread's terminal drawer | SQLite, `thread_terminals`, by thread (`around/drawers.ts`) | Open or not, its height, and the id Terminal answered for its terminal with the worktree it was opened in (the drawer's repository is the one chosen in the details card). Terminal keeps the terminal; deleting the thread lets go of it |
| Whether the docked details card is open | The window, `localStorage` `code:thread-details:open` (`ui/details/ThreadDetails.tsx`) | The person's choice for every thread, as the shelves keep theirs; open at first. A folded popover or a compact page's sheet opens only when asked and is never kept |
| Whether Terminal is there | Memory, `terminal-drawer.terminal` | Matter's live availability of Terminal's contract, followed as it changes |
| What a thread holds beside it | SQLite, `thread_holds`, by thread and `heldKey` (`around/holds.ts`) | Each item's `GluonRef` as it was received, or a video file's absolute path (`{ video }`, its key `video:<path>`), in the order held; the latest show is an event of the run (`shown`), never stored. Its owner keeps the item, and a video's file stays where it is; deleting the thread lets go of it |
| A shown thread's dev servers | Memory, `servers.servers`, per thread a window reads it for | Each worktree whose port answered at the latest look, with its port and address; gone when no window reads it |
| Whether Browser is there | Memory, `servers.browser` | Matter's live availability of Browser's contract |
| How often each thread's worktrees were checked this run: at a turn's start and end, and after a commit or push | Memory, `review.checked` | What the review panel reads again at |
| A pull request's review guide, with the head it was written at | SQLite, `pull_request_guides`, by repository and number (`guides/kept.ts`) | One per pull request; gone with its repository |
| A review guide's run (writing, failed with why) and which agent writes it | Memory, `guides/guides.ts` | T3's: a restart forgets a run; its checkout is cleared at the next start |
| The person's settings for guides: the writer's engine and model, their instructions | `guide-settings.json` (`State.stored`) | One for every repository |
| The person's cleanup rules | `storage.json` (`State.stored`, version 1) | Merged subagents' worktrees go (on), worktrees settling kept go N days after settling (off), and what keeps one then (uncommitted changes, or edited tracked files) |
| What the last cleanup run did | Memory, `threads.cleanupReport` | Each worktree a rule took and how it ended (the first 200), the counts and what it freed; a restart forgets it, and the run at start says it again |

`store.db` holds what grows with use and what must change together. Its
tables are in `stored/repositories.ts`, `stored/threads.ts`, `stored/prs.ts`,
`stored/review.ts` and `stored/guides.ts`, beside the shapes read from them, and a new store is
made with all of them in one transaction (`CURRENT_TABLES` in `stored/store.ts`). **Whatever is keyed by a thread or a membership is a
table that cascades from its row**, so nothing of a thread outlives it; but
`subagent_copies` refuses its thread's deletion, so a thread never goes from
under a copy: Delete thread removes their worktrees, then their rows with its
own in one write. A
repository with a membership can't be deleted: the table refuses it. JSON columns are part of the format too (`setups.ended`, `sends.message`, `sends.failure`, `connections.account`, `pull_request_guides.guide`).
`sends.message` is Matter's `PersonMessage`, read with the Kit's own schema,
so it follows the Kit: a Kit that tightens that schema makes a held message
written before it `STORE_FAILED`. A row that doesn't decode is a coded failure
(`STORE_FAILED`, unreadable), never a crash. **The store is at format 1**
(`FORMAT`, `stored/store.ts`); a change to the tables raises it, with a step
from each older format after a copy (the contract's A database of its own). A
store of a newer or unknown number is refused (`STORE_FORMAT_UNKNOWN`), its
data left as it is. Code changes it only by a step, with one exception: it adds `subagent_copies`, empty,
to a store of 1 without it, as Code 0.10.0 left one, since an empty table
changes nothing saved.

**A thread's checkpoints are its refs, and nothing else.** A point is a
private commit of each worktree's tree, kept by
`refs/code/checkpoints/<thread>/<n>` in that repository's clone and never
pushed; a table beside the refs could only say it again, and disagree. So
they are the one thing of a thread no cascade reaches: whoever deletes a
thread calls `forgetPoints` (`review/points.ts`) first, while its memberships
still name the clones, and after its agent is gone, so no turn ends into
refs nobody clears.

**A membership's worktree is one fact in one place.** `planned`: not made yet,
so no branch, base or port. `present`: made, with the branch Git gave it, the
commit it started from and the port it holds. `removed`: gone after its thread
settled or by Delete now; the branch and base stay, the port is another's to
take. The table's CHECKs hold a row to exactly one of these, and one UPDATE
moves it. A kept worktree is a `present` one on a settled thread.

**A membership's start is the thread's "main".** `start_branch` names the
branch on origin its worktree is cut from (none: the default branch), and
`domain/worktrees/start.ts` is the one place that reads it: the worktree's
base, its whole-thread diff and commit list (`Diffs.forkPoint`), where its
branch stands (`git/standing.ts`), its pull request's drafted text and base,
and the branches Code won't commit or push onto (the default branch and the
start). A start is checked against origin's branches as last fetched before
anything of the thread is made, and again after the setup's fetch;
`START_BRANCH_MISSING` lists origin's branches so an agent's next call can
pick one. Trusted commands, `.worktreeinclude` and the clone's sync stay on
the default branch: the commands file is read there on purpose, out of an
agent's reach. A start left out follows the default branch, renamed or not;
a named one that origin later renames or deletes is the person's to see.

**A statement runs only inside the store's `read` or `write`**, which alone
hand out what runs it, and a write is one transaction. **Rows and the windows'
copy of them change as one step** (`published` in `stored/store.ts`): the
transaction, then the copy of the rows it left, with no interruption between
the two. Whoever asks for that pair is a table's one owner; nothing else
writes it. The window joins what it shows: a repository's row, its sync
record and the lane's progress; a thread, the setups running now and its
agent.

The windows' copy of the threads holds every thread not settled and the last
50 settled (`SETTLED_SHOWN`); older ones are found by search, and a thread's
page reads one past the copy by its id (`thread-list.thread`).

**Ids** are a letter for their kind and eleven random characters
(`stored/ids.ts`): `r…` repositories, `c…` connections, `t…` threads, `m…`
memberships, and the worktrees of copies, which are listed and deleted as a
thread's own kept ones are; `s…` copies. The letter makes each kind a type of its own, so one is never
passed for another; nothing reads the letter. The types stop at the domain,
whose services take plain strings (`Trust.trusts`, `Synced.id`,
`Worktree.repositoryId`). A thread's `agentKey` is its Matter agent and that
agent's life: a fork takes a new key.

**Paths** come from what is stored: `c/<repository>`, `t/<thread>`, and
`t/<thread>/<folder>` for a worktree, `s/<copy>` and `s/<copy>/<folder>` for a
subagent's own, under Code's data folder. A worktree's
folder is named after its repository when it joins the thread and kept on
its row, never read from a title later (`threads/worktree-folder.ts`), so a
terminal's prompt and the agent's words read `…/t/<thread>/bakery`: each
character outside `[A-Za-z0-9._-]` a dash, no dot or dash in front, a name
Windows keeps for a device given `-repo`, at most 32 characters, and `-2`,
`-3` where the thread has that name already (whatever its case) or something
is at its path; something that appears there later is `FOLDER_TAKEN` as
before. No absolute path is stored. A data folder so deep that a worktree's
own folder would pass 200 characters is refused at start
(`DATA_FOLDER_TOO_LONG`), leaving room for the files inside it under
Windows' 260.


## Decisions to keep

### Threads, worktrees and trust

- The thread lane serializes changes to the thread and messages Code sends
  to its agent. After a destructive action's card, reread the worktree
  revisions and the agent in that lane before writing. A change refuses the
  action. The person can also send directly through Matter, so edits that
  take a checkpoint check once more before writing.
- A first message belongs to the thread, by its send id. The start page can
  wait for a clone already under way. The agent's `start_thread` requires a
  cloned repository. A setup interrupted by shutdown is visible and retryable.
- A subagent's copy follows its thread's rules and adds none. `open` holds
  the lane only to read its rows and clear a settle still to do, then joins or
  starts the copy's making, which goes on when the asker stops, so nothing is
  half made: Stop drops the message (an engine that doesn't settle in 5
  seconds is ended, as any turn's is) and the next one finds the copy. A row
  that says present is checked, never trusted: the folder must be the clone's
  own registered worktree, each naming the other, or it is `FOLDER_TAKEN` and
  left alone; a branch that is gone is `BRANCH_GONE`, never made again. Its
  folder `s/<copy>` stays until the thread goes, so no worktree's removal
  takes the folder an engine runs in. Settling looks at copies last, after a
  quiet agent (Matter lists a working subagent as its thread's agent working)
  and in the copy's turn. Delete thread lists each, with the files beside its
  worktrees, and compares them as it does the thread's. Every copy
  that is there is on Worktrees: an active thread's without Delete now, a
  settled thread's, whatever settling has made of them, with it. A kill between Git's add and the row leaves
  that copy `FOLDER_TAKEN` until its folder is moved by hand. The branches of
  a deleted thread's copies stay in the clone, as the thread's own do.
- Cleanup (Settings → Storage, T3's storage cleanup with two rules: settling
  does T3's others) runs in Settling's hourly check on Matter's pace, without
  `unseen` (no agent reads what it does), once at start, and on Clean up now
  or `clean_up_worktrees`, one run at a time. A copy of an active thread goes
  by the settle rule once its HEAD is in its thread's own worktree's HEAD and
  the thread has been quiet an hour with its agent listed and at rest (Matter
  lists a working subagent as its agent working); it isn't marked kept, so
  the thread's settle still looks at it; its branch is written as Git has it
  first, as settling does, and a settle or teardown command that fails is a
  failure in the report. The agent's run goes by the rules its card showed
  (`sweep` takes them). A copy squash-merged, or merged only
  into another copy, isn't in that HEAD and waits for its thread to settle. A
  kept worktree goes through Delete now's own step (`removeListed`) with the
  revision read just before; a running script or setup keeps it. Whether the
  thread's terminal drawer is open isn't looked at: Drawers sits above
  Settling in the graph, and a settled thread's drawer is rarely open.
- Git settings, hooks and commands have separate trust boundaries. Clone
  settings are denied by default outside the plain configurations Git
  creates. Trust covers exact settings and hook bytes. Only the person's
  commit and push run trusted hooks. Repository commands run only from the
  exact trusted default-branch text. An agent can surface existing trust
  cards during a write or a review of losses. Trust itself is the person's.
- Keep `.matter/code.json` and `schemas/code.json` aligned with the schema
  in `domain/worktrees/commands.ts`. Worktree setup enters the clone's turn
  before the global worktree turn that assigns branch and port. Setup skips
  reusing an existing submodule configuration, which the clone trust check
  cannot vouch for.
- A commit, update or push uses the revisions reviewed by the person. Push
  uses the registered remote address and the person's Git sign-in. It
  refuses a redirecting setting even if trusted. A clone replacement
  checks the old clone's reviewed losses again after fetching and before
  replacing it.
- Checkpoint commits live in private Git refs. Missed captures are kept and
  explained. A turn's comparison attributes changes to the turn, excluding
  changes it only pulled in. A restore stages each file beside where it goes
  before it changes it, and line conversations keep the excerpt as it was seen.
- Working opens by default. Every shelf remembers the person's choice.
  A selected row remains visible in a folded shelf. A stopped turn can
  show Done. Quiet or merged settling waits for a quiet agent and leaves
  time to undo before touching worktrees.

### Across computers

- With Code on several computers at one source, the sidebar lists every
  computer's threads (`ui/list/computers.tsx`, each state read once per
  computer). IDs are each computer's, so the list knows a thread by its
  computer's `on` and its ID (`rowKey`), kept beside the thread, never
  parsed. Each row is drawn under its computer's `On`: its reads, its acts
  and its press are that computer's. The list's own calls go to the
  thread's computer (`CallsOn`); an act on several runs once per computer
  and says what each answered. A Delete over several computers with the
  open thread among them is the list's, its computer asked last (its
  removal takes the page away): the page moves on once every computer has
  answered.
- Pinned and active rows of every computer are one order, by each
  thread's `position` (T3's interleaved list). A new thread, one back with
  the person and one unsettled take the lesser of the clock's negative and
  one before their computer's first, so they come first across computers.
  Move up, Move down and a drop send the window's `place` the moved
  thread's new position (between its neighbours, whichever computers they
  are on, `ui/list/placing.ts`), written on its own computer alone; an
  agent's `move_thread` still names a thread of the same computer. Going on
  after a Settle or a Snooze takes the next row drawn, on its computer,
  past those of a computer that is away.
  Search's hits by title, branch or repository are in that order; its hits
  in messages are newest first one computer after another, with no time to
  join them by. While a computer other than the window's own is listed,
  every row and hit has its computer's icon (`ComputerMark`), and the hover
  card names it.
- A computer away (`Computer.away`, from `useUnreached()`) keeps its rows
  where they were, as last read. Such a row is quiet and opens, but takes
  no act: no drag, sweep or pick with others, no menu, quick control, unpin
  or rename. It isn't searched. A page of it that was never read waits beside
  the list (`Frame.tsx`: what a place reads is read inside the layout, or
  behind `Framed` where the layout's panel is made from it), and says when
  it opens.
- Search runs once per computer under its `On` and joins the hits, saying
  beside them who still searches. The list and search say there are no
  threads only when every computer answered with none and `useUnreached()`
  is empty.
- The start page's **Run on** shows the start on another computer; its
  picks live inside the frame's main area, so they never follow the window.
  The thread page's body and panel are drawn anew for each thread, another
  computer's of the same ID included; the frame and its sidebar stay. What opens on the thread's computer's own screen (editors, the file
  manager, a folder, a script's Add action) is offered only where
  `useHere()`; elsewhere a path in an answer shows in Files (`openFile`'s
  `inFiles`). While
  `useComputer().reached` is false, the thread's acts on its computer (Git,
  scripts, Open in, the terminal, adding a repository, Restore) are off.

### Pull requests

- The host owns status, checks, comments and the merge outcome. One
  backend lane shares repeated reads across windows, tools and Watch. It
  keeps list, summary, checks and detail on their own paces. A write's
  preflight can ask for a fresh answer. A connection change invalidates
  the host's kept data, including recent renderer snapshots. A tab returning
  to a retained snapshot draws it while the read resumes.
- Pull request lists can resume at the pages the person loaded. Agent
  pages use bounded continuation handles. The two use the same host read
  policy and can ask for different scopes. Status-only Watch keeps running
  with the detail window closed.
- The window and tools share host capability and viewer checks. The
  person's controls use ungated window methods. Agent methods declare
  their permissions and use Matter's cards where required. An agent's
  merge always needs a card.
- Immediate GitHub merge and enqueue bind the head the person confirmed.
  GitHub auto-merge can merge a later push that meets the requirements.
  Bitbucket checks the head immediately before its merge request and
  discloses the gap because its merge API has no head precondition.
  Settling follows the host's merged outcome, including for a merge
  confirmed outside Code.
- Watch takes the same status reads at its own pace. It sends activity
  once, only from accounts with write standing and excluding the signed-in
  account. Check wakes bind the head and recheck what still holds after a
  turn. Wakes use the thread's send lane and pause after three without
  a message from the person. A paused Watch needs the person's consent to
  resume.
- Hand-offs put host words below an untrusted-content boundary and make
  host labels, paths and other one-line fields single lines. A review guide
  writer gets an isolated checkout at the head and read access. Its prompt
  encodes host text as data. Only the latest run for a PR can replace the
  kept guide, and a guide at a different head is marked stale.
- GitHub CLI sign-in is a cancellable connection job. Its device code stays
  in the Connections UI and stays out of tools and failures. The CLI owns
  its computer sign-in. Code's own token connections use Matter secrets.

## Where things are

- `src/index.ts` builds the service graph and binds external processes and
  HTTP. `src/stored/` owns schema, transactions, ids and paths.
- `src/repositories/` owns repositories, trust, connections and their
  windows' copies. `src/domain/sync/` queues work, giving a waited clone or
  fetch precedence over queued background work.
- `src/threads/` owns threads, agents, setup, subagents' copies, first
  messages and reviewed thread acts. `src/review/` owns checkpoint and line conversations.
- `src/git/` serves standing, commit, push and thread Git from shared acts.
  `src/domain/git/`, `src/domain/worktrees/`, `src/domain/checkpoints/`
  and `src/domain/push/` own the Git boundaries.
- `src/prs/` owns membership links, lists, status, writes, Watch, Viewed
  and hand-offs. `src/domain/prs/lane.ts` owns read pacing and freshness.
  The host adapters and request policy are in `src/domain/hosts/`.
- `ui/pr/` draws the detail and thread tab. `Acts.tsx` and `confirm.ts`
  own merge controls, `Summary.tsx` and `Timeline.tsx` draw activity, and
  `Code.tsx`, `Threads.tsx` and `Composer.tsx` own file review. The
  Pull requests page and its list controls are in `ui/pulls/`.
- `src/guides/` runs and keeps guides, and `ui/pr/guide/` draws them.
- `src/list/` and `ui/list/` own the thread list, search, settling and row
  state. `ui/thread/location-shape.ts` owns saved thread view locations.
- `ui/acts/` holds the rules of a thread's acts, each once: `place.ts` what
  is offered where the thread is, why one waits, its verb and sign;
  `head.ts` the Git act's and the scripts' words, waits and failures.
  Each place that draws an act asks them. `use-place-calls.ts` makes the
  calls of the row and the shortcuts.
- A thread has no bar of its own across its top. `ui/details/` is its
  details card, T3's without Automations, Usage and Agents: the computer and
  its folder, Open in (`ui/around/OpenIn.tsx`), the scripts
  (`ui/thread/Scripts.tsx`), the chosen repository with its branch, the one
  Git act (`ui/git/GitButton.tsx`) and Changes, the next two repositories in
  short rows and Show N more (`repository-rows.ts`), and the worktrees' size
  with Clean up. Choosing a repository there is the thread's choice
  (`ui/git/chosen.ts`). `ThreadDetails.tsx` owns the view's one
  `WindowActions`: Thread details and Terminal in the title row, rows of the
  title's sheet on a compact page, with no lead and no `more`. It draws one
  card element, hidden while closed, so the Git act's dialogs and pushes go
  on, and places it by T3's rule (`placement.ts`): docked at the main area's
  right, in the middle of its height (T3's sits at the top), the
  conversation padded clear of it (its transcript reaching under the
  clearance, so it scrolls at the window's edge), while 640 px and T3's
  clearance fit beside it (a main area of 1012 px); otherwise hidden, folded:
  a popover fixed against the window's glass under the title row's button,
  inside the window, scrolling past its room, closed by Escape or a press
  outside with the focus back on the button; on a compact page a sheet
  from the bottom. The docked card's open or closed is the window's choice;
  a popover or sheet opens when asked, or by itself when a Git act or a
  script fails, unless Changes covers the page.
- On a compact page (`useCompact`) the list is drawn its own way
  (`ui/list/phone.css`, a row's two lines in `Row.tsx`), and so is Changes
  (`ui/review/phone.css`). The list's search and New thread, and Changes' count,
  arrows and Git act (`ui/review/ChangesDock.tsx`), are docks. Changes covers
  the page, so `ui/git/act-link.ts` carries the Git act to Changes' dock, what
  the act and a script say to Changes (`ui/git/said.tsx`), and the repository
  in view, the one the Git act acts on, back. A quark can't put Matter's end
  panel away, so a failure there is said in Changes rather than in the card.
- `ui/review/` and `ui/diff/` draw local reviews. `src/files/` and
  `ui/files/` serve a scratch thread's Files. `src/around/` owns Open in,
  the terminal drawer, dev servers and held items. Away from the thread's
  computer, Open in and a file's open in Files and Changes build T3's links
  to an editor on the person's own computer over SSH
  (`src/around/remote-links.ts`, `ui/around/remote.tsx`), at the name the
  thread's computer says (`OpenTargets.reached`: its tailnet name while
  Tailscale runs, else its `.local` name, and its account), opened where the
  window is by Matter's `openExternal`.
- Agent workflows are under `skills/code/`. `docs/not-done.md` records
  deferred work.
