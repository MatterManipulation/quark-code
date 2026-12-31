# Changes

## Unreleased

- An agent adding or refreshing a repository is answered once the clone or fetch ends, with the commit it is at or why it failed. A long list still goes behind what you add or start.
- **Hide tests** also hides story files, and the card for review marks puts file names in quotes.
- A pull request's address that isn't one is refused with a reason.
- A Bitbucket pull request left open takes under a third of the requests it did, so Bitbucket no longer stops answering Code within the hour. A push, a merge or a new comment still shows within a minute or two; an edited or deleted comment, or a resolved conversation, can take about six.
- After a push, a pull request is back within seconds, where it could be blank for a minute while its host caught up. On Bitbucket, a push that changed nothing no longer leaves it blank.
- Restoring many files, and trusting a repository with a long hook, ask you again. Their cards never appeared, and the act failed with "Nobody confirmed it."
- Search finds every thread where the words were said, not only the busiest.
- **Remove** and **Clone again** no longer warn of commits the host still has by a tag. **Remove** asks the host again after your yes when a tag was the reason, and **Clone again** checks that the fresh clone has those commits before it replaces the old one, and names a file it couldn't take along.
- When a repository can't be trusted, the commit dialog and the Git button say why. On a computer without Git, Code says so. Open says when your computer has no app for a file.
- Searching a pull request's authors, labels and reviewers keeps up with your typing, and a refused reviewer search says so.
- A pull request's text keeps tags in inline code, links badges to their page and sets nested steps under their parent. Drafts show their sign in the thread list again.
- A repository chosen in one window is followed by the others, and every turn in Changes can be picked.
- With many pull requests on GitHub, **Watch PR** usually wakes the agent within two minutes of the checks ending, where it could take an hour, and the thread list follows changes as soon.
- Pull requests merged or closed together on GitHub all show it within a minute or so, where the last of twenty took nineteen.
- With many pull requests on Bitbucket, a merge, a push or a comment shows within a minute or so for each repository they are in, where the last of forty took forty. Checks that ended there are still read in each one's turn.
- An Undo card shows a very long file name whole, in its details.
- On Windows, a subagent's second message starts its turn.
- When a host refuses to resolve a conversation, the Timeline says why.
- A dev server's address is copied with Matter's copy button.
- On a phone, a thread's details open over Changes, Files and the other tabs beside it, not behind them.
- On a phone, Settings → Connections draws each host as one row: its name with the way Code signs in at the end of the line, the account under it, and **Replace token** and **What it needs** as words at the line's end. Signing in with the code, checking, a failure, a missing scope and no connection keep what they showed. What connecting is for is said only while nothing is connected. In Storage, **Clean up now** sits inside the last run's card beside **Details**, and the line about what cleanup keeps comes after it.
- On a phone, Files has no bar of its own. Hidden files is an eye at the end of the panel's tabs, there only while Files is in front and no file is open, its name saying what a press does (Show hidden files, Hide hidden files). An open file's row holds Back, its name, its folder quietly and Open in editor, and stays at the top as the file scrolls.
- On a phone, a thread's details sheet has no title row: under its grab come the repository, its branch, the Git act and Changes (or the thread's several repositories), then the computer and folder, the editor and the scripts, then Worktrees and their size. A press outside it, Back and Escape close it; screen readers still hear it as Thread details.
- On a phone, Worktrees has no title or explanation. **Kept after settling** comes first: each row says why it is kept in the warning's colour (its uncommitted changes, its commits on no branch) with **Delete now** at its end; then **In use**, with how many files a worktree changes at its row's end. A group with nothing in it isn't drawn. A row is its thread's title, a subagent's name where it is one, then its repository, branch and size, where a long name gives way and the size stays; pressing it opens the thread. The search and the dots at the thumb hold **Refresh** and **Cleanup settings**.
- On a phone, Repositories opens on the list, with no title or explanation above it. The search and the add sign sit at the thumb; the sign opens **Add a repository** as a sheet from the bottom with the address field, the folder button, Add and what Code does with the copy. A refused add is said in the sheet with your words kept, and closed and opened again it keeps what you typed; while a folder is chosen or an add is under way it stays open; one that starts closes it, and its row shows the clone. With no repository yet, the page says so with **Add a repository**. A row keeps its state, Try again and its "…" (Fetch, Open folder, Remove) at its end.
- New thread: a repository cloned from its address is picked alone, as a repository still cloning always is, so a thread no longer starts in it beside the others ticked before. On a phone, past eight repositories a search heads the list, as in the menu, and a long notice scrolls inside its own room so the box stays on screen.
- On a phone, New thread has no big question. "Work in" in small words (with the computer to start on at its end, where Code runs on several), then the repositories as rows in the room above the box: the picked one tinted with a tick, a press picks one, the sign at a row's end adds another beside it or puts a picked one away, then No repository and **Clone repository…**, whose address takes the list's top. A repository cloning, failed or not cloned says so in its row; the picked one's message with Cancel clone, Try again or Clone it stays between the list and the box. Threads just started head the list, brought into view as a send adds them. The list scrolls inside itself and gives way to the keyboard; the box stays at the thumb, with From and Run on another model in one quiet line under it.
- On a phone, a thread's pull request is the same page under the panel's tabs, without the title: the line that says what holds it up and opens the details sheet, the tabs, the description, and Write a comment with the one act at the thumb. Its other acts, with Watch PR, Edit title and Edit description (and, with several pull requests, the way back to them), join the thread's title menu after its own, set apart by a line, while the panel shows and its tab is in front; the dock goes with the panel.
- On a phone, a pull request opened from Pull requests is a page of its own. The window's title names it ("harbor-web · #412"), its Back goes to the list as you left it (filters, sort, words and where it was scrolled, while the window lives), and its menu holds the acts that were behind the dots, with Edit title and Edit description. Under the title, one line says what holds it up ("Behind main · 2 reviews waiting", "Checks failed", "Conflicts", "Draft"), only what is wrong in colour, with auto-merge on saying so first, or that it is merged or closed, else a quiet **Details**; it opens a sheet with who opened it and when, the checks, the branch and how far behind with Update branch, the files and lines, the reviewers and the labels. Then the four tabs and the description at once. At the thumb, **Write a comment** opens the composer beside the one act the big button offered (Merge, Ready for review, Enable auto-merge, Resolve conflicts); Merge, auto-merge, close, revert and Delete branch ask in Matter's dialog, which acts on exactly the commit it named: if the pull request changes meanwhile, the dialog closes, nothing is done, and the page says so. There is no strip of opened pull requests and no Maximise; a link or a place that had one open opens its page, and a window made wide shows it beside the list as before, with the others it had open and a comment not yet sent.
- On a phone, Changes has no line of its own over the files. Its tab says what it shows where that isn't the whole thread (One turn, One commit, Since your review, History), with a small chevron while in front; pressed then, it opens the choice. The view options sit at the end of the tabs' row, and "4 of 4 changed" is gone. The bar at the foot stays.
- On a phone, Pull requests has no title and no row of buttons. **Waiting for you** comes first: reviews asked of you, and your own with failed checks, conflicts or changes requested; then **Yours**, then reviews asked of you that are closed or merged. A row is its title, its repository, number and time, and at most one state in words, the most pressing (Checks failed, Conflicts, Changes requested, Review, Draft, Ready to merge, Merged, Closed). The search and one **Filters** button sit at the thumb; the sort, the host and **Refresh** are in its menu, and while any filter, host or sort other than the first is set the button is lit with how many, so you see why rows are missing. A pull request's checks, labels, lines and author are in it once opened.
- On a phone, the thread list has one row over its threads: Threads, **Needs you** with its count (only while some thread waits on you; it filters as its button did), Pull requests, and **More places** holding Worktrees and Repositories.
- Changes starts with the code. On a desktop its bar holds what to show, a file chooser named for the file you are at, arrows to the file before and after (off at the first and the last), and how many files are viewed, or with several repositories how many changed; a narrow panel shows the count as numbers (1/7). The chooser follows the file at the top as you scroll; a file you step or pick to keeps its name until you scroll, even a short last one the view can't bring to the top. It opens the changed files' tree, folders, Viewed marks and keys as before, with the file you are at marked; picking a file goes to it, and Escape closes it. The tree and the viewed line no longer sit above the first file, and "Show" before the choice is gone. A phone's Changes is unchanged.
- On a desktop, a pull request opened from Pull requests fills the window. The strip starts with **All pull requests**, the list as you left it, and Escape goes back to it; **Show beside the list** puts them beside it while the window is wide enough, and Code remembers your choice for the next one. Guide, Timeline and Code start with the short header everywhere a pull request shows, and Code shows the file tree beside the diff when the pull request fills the window.
- The same act has the same word: Try again in place of Retry, waiting words such as "Loading…" end in one ellipsis, the thread search on a phone is "Search or start a thread", and Commit and Create pull request say Cancel beside their main act.
- The keyboard's focus shows on a link in a pull request's text, on a person shown only by their picture, and on a review from before the latest commits.
- Repositories, Worktrees and Pull requests open under one head, as Settings' pages do: the page's title on one line over a hairline, with Repositories' search and Worktrees' actions at its end. Repositories and Worktrees scroll under it, and a repository's or worktree's name is set a little smaller than the title.
- Two kinds of tabs. The side panel's tabs and opened pull requests have no fill: the one open is in strong words over an accent line, on one quiet line under the row. Summary, Guide, Timeline and Code are Matter's own segmented buttons.
- The details card, hover cards, and a pull request's pickers, completions, reactions and checks have Matter's menu corners, edge and shadow.
- "No pull requests" is set at the size of Code's other empty lists.
- Code's tick boxes (Commit's files and new branch, Viewed, and tasks in a pull request's description) are Matter's, in your theme's colours, not the browser's.
- A page's title is never smaller than what it lists: Pull requests and Repositories are larger, and a repository's or worktree's name a little smaller.
- Commit, Create pull request, Snooze and Add repository have Matter's dialog title and room, with full-size buttons. In Commit, the filled button is last: Commit and push when there is a remote. Return in the new branch's field commits without pushing.
- The row you are on in Repositories, Pull requests, a pull request's guide and the Changes overview has Matter's one look: a soft tint of your theme's accent, with no bar at its edge.
- Quiet and working threads' titles, and the words of a thread's hover card, can be read in light themes; the keyboard's focus shows in the thread's details card; and small things line up across the thread list, the details card, Files, New thread, Repositories, Connections and the commit dialog, which shows an ordinary message whole.
- Pull requests, their guide and Changes look right again: Labels and Author open under **Filters** instead of stretching the toolbar, the Code tab shows which views are on, a wrapped line goes on under its code, files sit inside their folders in the tree, coloured labels and folded comments are readable in a light theme, and keyboard focus shows on every row.
- **Beside** on an item in a thread's conversation opens it in the thread's side panel as a tab in front, as **Add beside the thread** does, with no second pane under the message box; an item the thread holds already only comes to the front. The item shown there is pressed in the chat. On a Matter from before this, Beside opens the chat's own pane as before. Version 0.14.0.
- Faster Git reads, store publishing, pull request polling, and UI rendering across diffs, thread switching, the sidebar, and Worktrees; fixes side-by-side diff column overlap with Wrap off, Go to a file landing at line 1, and narrow Worktrees title clipping. Version 0.13.1.
- From another computer, Open in offers the editors that open a thread over SSH on yours, as T3 Code does: VS Code and its family, Zed and JetBrains IDEs, your chosen editor first, else VS Code, reaching the thread's computer by its Tailscale name, else its `.local` name, as its own account. A file's **Open in editor** in Files and Changes opens the same way. It needs the Matter that opens editor links.
- The conversation scrolls at the window's edge when the details card is docked, as T3 Code's does; its words and the message box stay clear of the card.
- The docked details card rests at the window's right in the middle of its height, there as the window or the card changes size; too narrow for it beside the conversation, it hides, and Thread details opens it under the button, as T3 Code's does.
- A thread has no bar across its top. **Thread details** in the window's title row opens T3 Code's thread details card: the computer and its folder, **Open in** your editor, the scripts (the one run last first), and the chosen repository with its branch, one Git button (**Commit**, **Push**, **Create PR**, **View PR** with its checks), and **Changes**; with several repositories the next two are a line each and **Show more** lists the rest, and choosing one is where Open in, the scripts, the Git button and the terminal act, and where **Changes** opens, once that repository is read. Its foot says what the thread's worktrees take on the disk, with **Clean up**. With room for the conversation beside it the card stays at its right, in the middle of its height, open or closed as you left it; with the panel open or a narrow window it opens under the button; on a phone it is a sheet from the bottom, which opens by itself when a Git act or a script fails; while Changes is open over the thread, what failed is said at the foot of Changes instead. **Terminal** beside it shows or hides the terminal drawer. The Git button is no longer the window's orange one. The repository switcher's search, groups and keys, and the header's counts of repositories failing, to commit and setting up, are gone: the card's rows carry each repository's mark and its lines.

- **Settings → Storage** cleans up worktrees. A subagent's worktree goes once its branch is merged into its thread's and the thread has been quiet for an hour, if it has no uncommitted changes (on at first); its branch stays, and a new message makes it again. Worktrees that settling kept can go some days after their thread settled (off at first), keeping those with uncommitted changes or, if you choose, only edited tracked files. Cleanup runs every hour while Code is on screen; the page shows what the last run removed, kept and freed, and **Clean up now**. Agents run it with `clean_up_worktrees`, on your card. **Worktrees** and `list_worktrees` now list an active thread's subagent worktrees too, and say what cleanup will do with each. Your rules are kept in `storage.json`; nothing else stored changes.

- Code installs on a Matter without Terminal or Browser: it carries their contracts, and its terminal drawer and its servers' pages in Browser work once those are installed, without installing Code again.

- Code's allowed actions say what it may do, without "Let agents": **Change repositories and connections**, **Start threads**, **Message threads**, **Commit, push and open pull requests**, **Change threads** and **Act on pull requests**. An action you set stays as it was.

- `submit_pull_request_guide` is offered only to agents Code opened, and takes only its review guide writer's call; no other agent sees it.

- A thread's agent can give a subagent a worktree and branch of its own: started from what its starter has committed, made before the subagent's message with the repository's setup, and made again when it has gone. The agent takes the work from that branch. Settling a thread settles them by the rule of its own worktrees, and Delete thread lists them. Code adds the one empty table it needs to your `store.db` as it opens; nothing in it changes.

- An agent can show a video file beside a thread, such as its recording of the flow it built: **Show beside a Code thread** takes its absolute path (`.webm`, `.mp4` or `.mov`). It plays in the panel under its name, and seeks; a file that is gone, a computer that isn't reachable (with Try again) and a file that can't be played each say so. You can remove it as any other item, and an agent can order it among them.

- Changes and the thread search say once that an answer couldn't be read, where one they couldn't make out had their window draw without end.

- On a phone, hold a thread's row for its menu: the … on each row is gone, and the list starts at Code's places.

- An agent can ask reviewers as it opens a pull request (`reviewers` on **Open a pull request**), when you also allow it to act on pull requests: Bitbucket takes them in the request that makes it, GitHub right after. Where the host refuses them the pull request stays made, and the answer says who wasn't asked, with the host's words. Matter's card names them.

- An agent opening a pull request, asking reviewers, commenting, replying, editing a pull request, labelling it or marking it ready waits by itself where the host refuses it for its limits and takes requests again within five minutes, then goes once, if you still allow it. One further off, a merge, and what you do in Code's window fail with the time, as before.

- An agent adding a repository to a thread can name its new branch (`newBranch` on **Add to thread**). A name Git refuses, or a branch there already, is refused.

- A thread's agent is told once that each worktree has a PORT of its own, and each worktree takes a short line.

## 0.8.0

- A thread can start from another of origin's branches, such as `develop` on a git-flow repository: **From** beside the repository on the start page and in Add repository, and `branch` on Start thread, Add to thread and Set up worktree. The default branch stays the default. The thread's changes, where its branch stands and its pull request all go against that branch, and Code never commits or pushes onto it. A branch origin doesn't have is refused with origin's branches. Trusted commands are still read from the default branch. Your `store.db` needs one column: `ALTER TABLE thread_repositories ADD COLUMN start_branch TEXT;`

- GitHub and Bitbucket connections now live in Code’s Settings → Connections. Repositories keeps the repository list; existing ways into Connections open the Settings page. The hosts share Matter's Settings card and rows.

- A thread's row says how its agent stands in Matter's words, as T3 Code's threads do: Pending approval or Awaiting input where Waiting was, Needs setup, Connecting, Plan ready, and Waiting for an agent whose own turn ended while its subagents or tasks work, which stays in Working with a still sign and its time. An unseen finished turn says Completed, not Done. The thread tools' status says the same.
- An agent's start refuses unavailable engine choices before creating any thread, including every target in a multi-start. Message approval lines show the message, cut with the whole under Details.
- Restore is a quiet action beside a removed worktree's repository and branch. The conversation has no removed-worktree banner. Add repository describes local copies as well as remote clones.

- An agent's message to a settled thread reaches its agent, as one from your box does: the thread stays settled, and the agent is told so.
- **Mark unread** is offered on every read thread at rest, whether or not its agent has been opened since Code started.
- Agents can move a thread to another engine, or change its model or effort, as you can in its box, with permission to change Code's threads: the approval says what it moves to, and offers **Turn on and allow** while that is off. Fast mode stays yours.
- A thread holds up to 50 items beside it, up from 20.
- **Mark unread** in a resting thread's menu, and for several picked, makes it say Done again where it is, until you open it.
- An agent's message to a thread can send files and images with its words, up to 50, by their paths. The thread shows them by name with the message, and its agent reads them itself.
- A message written while a new thread's worktree is made no longer runs before the thread's first message: the box waits, saying why, until the first message has reached the agent, and an agent's message to the thread is refused until then.
- Delete… on a working thread is greyed with why, as Settle is; for several picked, while any of them works, saying how many.
- Agents use one `reply_on_line` tool for any thread. Its own agent replies with allowed actions off; another agent needs permission to message Code's threads. The tool reports whether the thread's agent received the reply. Code's tool descriptions are shorter.
- Choosing GitHub CLI when the CLI isn't signed in no longer sends you to a terminal: Code runs the CLI's own browser sign-in and shows its one-time code in GitHub's row under Connections, with **Copy code and open GitHub** and **Cancel**. Take your time on GitHub's page: the row connects once you approve. It signs the GitHub CLI in on this computer, which other programs use too. If it doesn't finish (declined, the code expired, the CLI missing or older than 2.17), the row says why and offers a token. An agent's connect opens Settings → Connections for you after your yes.
- "Just started" lists only threads still in Code, each saying Working, Waiting or Done as the sidebar does, and grows under the message box without moving it: the next Send and stay lands where the last did.
- A picked thread is filled, not outlined, so picked rows, the open thread, the row under the pointer and the keyboard's focus are four looks.
- Undo after Settle puts the threads back where they were. With one thing to copy, a thread's menu offers "Copy branch name" as a row of its own. "This thread isn't in Code any more" has its line and buttons on one axis.
- A thread held in a reply says "Thinking" or "Writing a reply" while it works between calls, not nothing.
- Deleting several threads asks once: one card names each thread and what goes with it, and only those are deleted. One that changed while you decided stays and is named; the rest are deleted. Agents delete several the same way.
- Act on several threads at once: pick them with ⌘ or Ctrl and a click, or a run of them with Shift and a click, then right-click one to pin, snooze, settle, unsettle, name or delete them all. Each entry counts the threads it reaches; one that fails is named and the rest are done. Threads settled together come back with one Undo. Escape or a plain click lets them go.
- A thread that comes back to you, its turn over or waiting on you, goes to the top of your list, so what needs you is first. A pinned thread keeps its place.
- A thread held in a conversation is one line: Matter's card names it, says where it works and its state ("particles · Done") and opens it. Under it, Code adds a line only while it matters now: the step it is on, or what it asks you. Beside the conversation, the thread is its own conversation with its message box; a file its agent names opens in Code's Files.
- `create_repository` says what it does: an empty, untrusted repository in Code, with no card. Adding a folder or an address still asks on your card.
- A thread's row no longer moves anything in it when you reach for it. Under the pointer it offers **Snooze** and **Settle** where its status was; its whole menu is a right click, the menu key or Shift+F10, in Matter's own menu: Pin, **Snooze** as a submenu and Settle first, then **New thread in** its repository, **Rename…** and **Generate name**, **Copy** its branch or pull request link, **Show repository**, and **Delete…** last.
- Thread shortcuts work while typing in the message box. ⌘J also hides the terminal while it has focus on macOS. On Windows and Linux, Ctrl with a letter stays with the shell. Undo in a field still undoes text.
- The start page's repository menu and **Clone repository…** share one compact row. **Also start on…** explains the separate threads in its menu and names picked models on its button, with the full list in its tooltip.
- A renamed thread's agent is called by its new name everywhere Matter names it: another quark's card, the line saying who answered, and what other quarks hear. Its automatic name too.
- A thread's own agent no longer shows the thread it is in under its calls; another thread still shows there.
- Approval lines keep long names from hiding the change, name a thread for its own agent when omitted, and count each held item and pull request once, naming the first three in each list.

- Refusing a different numbered store format leaves its data untouched and adds no files when it was cleanly closed. A nonempty `-wal` is read by SQLite, which may rebuild its `-shm` index.

- Saved data from another format number is refused without conversion, with its data left as it is. For SQLite, an empty file or an unnumbered database with no schema objects at all starts as a new store. Remove the quark with **Also delete its data** selected, then install it again to start with empty data.
- Approvals for agent changes name the thread, repository, branch, pull request or held item, with the commit's first line and file count; reads and tools with their own cards stay as they are.
- Turning off "Let agents change Code's threads" while an agent's item or page is on its way beside a thread holds nothing; a page Browser already opened stays open, and the agent is told which tab it is.
- Connecting with a token, the card says **Create a classic token** once: the steps stand under **Steps** alone, and the link under the field keeps its name.
- An agent can show any quark's item beside a thread, a device or a project as much as a page or a terminal, with **Show beside a Code thread**. One its quark doesn't offer, or that is gone, is refused in Matter's words.
- Deleting the thread you're looking at waits for deletion to finish, including older settled threads, then takes you to the first pinned or active thread as the list shows it, or New thread when none is left; a thread deleted elsewhere says so, with the next thread a press away. A thread's agent carries out what another agent asks of it through Code as your own request, within its mode.

- Agents can answer a thread's open question with **Answer a Code thread's question**: Matter shows who answered, and the thread goes on. The thread's own agent can't; approvals stay yours. Large questions fit the read and wait replies with descriptions marked where cut; one whose fields cannot fit says how to go on. A message or a comment on lines from another agent names its writer as Matter does, in the conversation and to the thread's agent.

- What a thread holds beside it: two Removes in a row both happen, in order, each tab quieter until it goes; an Open on a second dev server goes on when the first's page comes forward; a full thread still brings forward what it holds and opens nothing it can't hold; Browser's refusal keeps its own words and next step. Agents can take items off a thread or reorder them with **Arrange beside a Code thread**, naming what they keep and what they let go: what the person added since stays. Removing the item last shown no longer opens the panel. What is opening, and what failed, shows under the panel's tabs whatever tab is in front; leaving the thread drops what hadn't started.

- Agents' review tools: a thread's own agent can restore files in its turn; an agent's comment on lines shows as that agent's, never yours; an agent's Viewed and reviewed marks ask you first. This turn follows new turns, and two windows on one thread no longer rewrite each other.
- An agent's act you approved is refused if you turn its allowed action off before it runs, whatever it waited on. Continue after an earlier turn names the thread, the turn and its prompt, and what goes back, and is refused if the conversation moved on while its card waited. A mark for hundreds of files fits its card. A comment told again after a failure is told once.
- A jump to a file or line lands in the window that asked, though another shows the same thread. A held item named in a window that the thread no longer holds says so, with the way back. An agent's open of a tab wins over an item that came forward: the window's place is what it shows.
- A thread whose model name comes after six seconds still takes it as its title; its branch keeps the message's words. A rename made meanwhile stands.

- Thread waits and conversation reads include replies attributed to the engine; only replies with a child call’s `parent` are excluded. Immediate waits also follow quark messages addressed to an engine.

- Agents can stop a turn or release a held first message, find threads, rename and arrange them, read setup output and shared dev servers, and manage worktrees. Thread and kept-worktree deletion use the person’s card and retain the reviewed revision. Code’s skill carries agent workflows; the existing guides stay as they were.

- An immediate wait after starting or messaging a thread follows that message through its turn, even before the engine reports running. The answer names the message and turn and reads only that turn’s reply.

- Review controls keep working with agent allowed actions off. Agent writes use separate gated methods, and replies elsewhere have their own tool so the thread's own agent can still answer on lines.

- Agents can wait for a thread once and receive its result through Matter, then read pages of its conversation. Questions and approvals stay distinct. Answers carry the thread as a clickable item.

- Connecting a host asks it who the sign-in is before Code keeps anything. A refused sign-in, or a GitHub token or CLI sign-in without `repo`, isn't kept, and the connection before it stays as it was. Watch no longer goes silent on such a token. A host's refusal says "lacks a permission" only when the host named one; otherwise it shows the host's own words. A failed connection is shown in the danger colour.
- An agent connecting the GitHub CLI's sign-in asks you first; nothing of the CLI runs and GitHub isn't asked which account it is until you say yes. Token cards say where the token goes; the Bitbucket email card no longer links the token page.
- An agent's Remove you approved is refused if you turn its allowed action off before it runs. An agent's Remove or Clone again asks you to trust only the clone's own settings when it needs to read them, never its commands. The allowed action is now **Let agents change Code's repositories and connections**.
- An agent's connection check asks the host at most once a minute. A token Code no longer uses is always deleted; if Matter can't delete it, Connections says so and Code tries again when it starts.
- An agent's list of long addresses with emoji or other such characters fits its card again, and a repository that leaves Code while its list is being added is answered as gone. The Clone again card says in one line what happens; what would be lost is its rows.
- An agent's list of repositories is answered source by source: one that can't be added is refused with why and left off the card, which counts only what is new and says how many are in Code already. A list with nothing new asks nothing. Adding to a settled thread says it is settled.
- Dropping several folders on Add says to drop one at a time.
- The Repositories guide is for people; agents read Code's skill.

- Agent repository tools have separate gated methods over the same handlers as the window. Turning the agents’ allowed action off leaves the person’s Create, Remove, Clone again, Cancel and host connection controls available.

- Repository tools request the person’s existing settings and command trust cards when their initial clone review needs them. Declining keeps the clone; trust stays the person’s decision.

- Agents can read host connections and their requirements, check a connection, request token entry on Matter’s own card, and disconnect after an exact-connection review. Tokens stay out of tool inputs and answers.

- Agents can create repositories, cancel a first clone, remove a repository after its local-work review, and clone again after a review that refuses later changes. Their allowed action is now **Let agents change Code's repositories and connections**.

- A thread holds what you want beside it: pages, terminals, devices, any quark's item. The panel is one strip: Changes, Files, each held item, then **+**, which opens a page by its address (any port, a thread with no repository too), a worktree's dev server, or any item with Add gluon. A held item stays the thread's until you remove it, also once its quark closed it.

- Agents can **Show beside a Code thread**: a page by its address, opened as their own Browser tab, or a Browser tab or terminal they have. It comes forward in the panel. It needs **Let agents change Code's threads**; a thread's own agent leaves the thread out.

- Choose or drop a repository folder on Repositories to add its clone. The line under Add explains each address, folder or new name and where a folder clone pushes.

- Connections show the permissions each sign-in needs and link to the host's token form. Token cards list the scopes before you paste; a refused token can be replaced beside Check again. GitHub's form starts with `repo` selected for a classic token; fine-grained tokens cannot show checks.

- The shared fetch lane serves what someone waits on first: Fetch, Try again, a thread starting and an agent's Refresh no longer wait behind an agent's list of repositories to add or the background's fetches. A message sent to a repository still queued for its clone moves it ahead.
- Your Clone again shows what only the clone holds (stashes, commits on no branch, its own files) on a card before any of it goes, as an agent's does, and refuses if the clone changes before the swap; a clone holding nothing is replaced at once, and a branch with commits of its own refuses it.
- When a remote's default branch was rewritten, the clone stays exactly as it was and its row says so, with Clone again, which follows it. A clone with commits of its own on top says that instead, and Clone again keeps refusing it. A failed read no longer forgets where a clone came from, and a replace ref or grafts file can't make a commit only in the clone pass as the remote's.
- List Code's repositories reports where a clone's files stood at its last fetch, as the window does.
- An agent's Refresh fetches a repository at most once a minute and otherwise answers when it was last fetched or tried; the window's Fetch and Try again fetch whenever asked.
- Fetched times show their date and time, so they stay true while a repository is idle.
- Clones keep fetching with Code off screen. Unchanged background fetches double each repository’s interval from 30 minutes to four hours; changed remote refs or use reset it. Agents can find current clones and their fetched commits, and read them in place for investigation.

- Repository sources accept `~` and `~/…` (`~\…` on Windows). Home shorthand is expanded before review and storage. Invalid sources explain Git addresses and repository folders; missing folders and non-repositories have their own failures.

- Agents can Refresh a repository through the same lane as Fetch, without a confirmation or allowed action.

- Fetches fast-forward clean clones on the remote’s default branch. A clone with local work stays as it is and says why its files are behind; thread worktrees are untouched.

- Agents can add up to 200 repositories on one confirmation, follow their clone queue and failures, and add a cloned repository to an existing thread after confirmation.

- A thread's menu has **Rename…** and **Generate name**, which names it again from its first message and its latest answer. While it reads **Naming…**, a rename of your own wins; when no model can answer, the row says why.

- The commit picker uses Matter's menu, with repository groups and a scrolling list inside the window.

- Code has a code-in-a-square icon and named icon controls. Search and **New thread** sit at the sidebar’s top; **Repositories** and **Worktrees** sit at its foot.
- Git actions fold into **Thread actions** before repository names lose space. Shortcut hints show default keys.
- Threads keep **Pinned**, your list, and folded **Working**, **Snoozed** and **Settled** shelves, with live Working and Waiting times. Only Settle, merged pull requests or seven quiet days put a thread in Settled; an unseen finished turn says **Done**. Empty shelves disappear; the open thread stays visible. Rows use their full width until their menu button appears; search keeps the engine mark visible at narrow widths. **Commit** explains why it is disabled on hover; **+** adds another repository.
- **New thread** centres its message box with **Clone repository…** and **Also start on…**. **Worktrees** has search; **Open folder** is available in Repositories.
- **Worktrees** names uncommitted changes and shows disk sizes from 1 GB. **Undo file** and **Undo these lines** name their scope.
- File links open the side panel at the file. Commits allow time for hooks and signing; deleting a thread allows time for worktree teardown.
- **Files** opens a sole root and numbers text lines. Search results include the repository, agent and matching words.
- Small diffs omit the tree; **Viewed** keeps its name in narrow panels. Line comments name their context once, replies format inline code, and hunk **Undo** leaves the code visible.
- Merged threads keep their status in the header and **Settled** after worktree removal.
- Pull requests show merge blockers and failed checks with host links. Comments open in Code with their author, file, line, text and host link.

### Agent review parity

- Agents can read thread history and all four diff comparisons, read line conversations and resolve them.
- Restoring files uses the same confirmation cards and drift checks as the window. Threads can be named explicitly or inferred only from their own calling agent, and answers carry the thread's live item.
- Agents can open a thread's folder or a file at a line in the person's editor.

### Thread places for agents and people

- Matter's window tools can show and report a thread's panel, repository, file and line, comparison, turn, commit, dev-server page and terminal drawer. Changes made with the window's controls update the saved location.
- Diff hunk headers carry their ids for precise undo. Comment reads keep quoted lines and page whole messages, cutting only an oversized item with a note.
- The review workflow is in Code's skill page `reviewing.md`.

### Agent Git tools

- Agents can read a thread's Git state, commit chosen files with their own message or Code's draft, update from origin and push, once you allow "Let agents commit, push and open pull requests". Your own Commit, Push and Merge never need it.
- Agents can open or take a pull request, mark it ready, read its checks and comments, and turn Watch PR on or off. A merge always asks you on Matter's card, with checks read again just before; a Watch paused by its wakes resumes only on your yes.
- Every pull request read, one an agent or you wait on included, keeps 15 seconds after the last, so no loop reads a host faster.

## 0.7.0

Code starts again as the base of a new Code, where each thread is a coding agent in a worktree of its own.

- Old Code is gone: sessions, submitted steps, attaching agents, line discussions, local history and the agent toolbox, with their window and skill.
- Repositories: add one by its address and watch its clone's progress, or type a plain name to make a new one with no remote. A failing repository shows Git's own reason, with Try again and Clone again; Code retries by itself, less often each time. Remove lists what only Code's clone has (branches with commits its remote doesn't, stashes) and does nothing if the clone changed while you decided.
- Connections: choose how Code signs in to GitHub (the `gh` program's sign-in, or a token) and Bitbucket (an Atlassian API token). Code uses the one you chose and no other.
- Threads: pick a repository (or none), type, send. Each thread is a coding agent of Matter's with a folder of its own and, in a repository, its own branch, worktree and `PORT`. The worktree is made behind the send, step by step in the thread's header, and your message reaches the agent as soon as it is ready. Enter opens the new thread; **Send and stay** (⌘Enter, in Settings → Shortcuts) starts it and leaves a fresh draft for the next.
- The first message is written in Matter's own box (attachments, gluons, dictation, the agent and model picker; its draft kept through a restart, the engine you last started on offered first). **Also start on…** sends it to more engines or models, each in a thread and worktree of its own; one that can't start says so on its own row.
- Clone a repository by its address from the start page and write the first message while it clones: it goes once the clone ends. A failed clone shows Git's words with Try again, Cancel clone takes back what the clone made, and either way your message stays in the box.
- Every thread shows its folder's Files beside the conversation, a tab of its panel: the folder as a tree, a file read-only (text with colours, an image), nothing outside the thread's folder.
- The branch is `<prefix>/<name>`, named from your message by your Quick answers model; without one in time it is named from the message's first words. A name already taken gets the next free one, and the thread says so.
- A repository's commands (`.matter/code.json`) run only once you have read and trusted their exact text, shown with the repository's own Git settings that start programs; a setup that fails stays on the thread with the step it stopped at, what it printed, and Try again.
- A worktree that went missing is made again on its branch when you open its thread. One removed after its thread settled stays removed until you press Restore on the thread; it comes back on its branch. Add a repository to a thread at any time, to a thread without one too.
- If Code is stopped while a worktree is being made or set up, the thread says so, with Try again; nothing is made twice. A worktree left half made, or anything else at its path, is never forced away: the thread names the folder to move.
- The Git button in a thread's header: Commit, Push, Create PR, View PR, read from Git each time. The commit holds exactly the files you picked as you saw them, with a drafted message to edit; your hooks and signing run, and the dialog says which files a hook changed. Push sends what the button showed with your own Git sign-in, and never forces. Create PR drafts the text from the branch's commits, following the repository's template, as Draft or Ready; one already on GitHub is taken, never a second made.
- The thread list: Active, then Settled folded with its count, each row with where the thread works, what it runs on, and Working, Approval or Failed. A row's menu settles a thread (refused while its agent works), with Undo for ten seconds before its clean worktrees are removed after teardown and ones with changes are kept; Unsettle makes them again on their branches. Delete names what goes, as Git says it is then, and goes only if nothing changed since and its agent isn't working (stop it first); branches stay in Code's clone.
- Pinned and Snoozed: pin a thread above the rest, or snooze it for an hour, three, until tomorrow or next week; it comes back early for an approval or a failure. A row shows how long its turn has run ("Working 51s") and Done for a turn you haven't looked at.
- Working: threads whose agent is at work gather in a section of their own, folded, and go back to Active as they finish. A row whose thread has several pull requests says how many merged ("1 of 2 merged").
- Drag a thread to where you want it, between rows or onto a section's heading, or use **Move up** and **Move down** in its menu; each move offers Undo for ten seconds.
- A thread quiet for seven days settles by itself ("Settled after 7 quiet days: …"), with the same Undo; a thread whose agent works or waits for you is never quiet.
- Search over the list: threads by title, branch or repository, then, under "In messages", threads where your words were said, settled ones included. The list shows the 50 last settled; older ones are found by search.
- Threads in ⌘K, by title, repository or branch.
- Agents can list Code's threads, read one's worktrees and setup, and read what a thread changed (each file's counts or one file's changes; a thread with no repository says it has no Git). They can start a thread with its first message sent as yours once you turn on Let agents start threads for you, and message a thread's agent, named as themselves, once you turn on Let agents message Code's threads.
- A thread can be held as a gluon by another quark or a conversation: its title, status and where it works, drawn live, with Open.
- Open in, in a thread's header: its worktree in an editor found on this computer (macOS and Linux), the file manager, or the branch's page on GitHub or Bitbucket. A diff's file path, and a path in the agent's answer, opens the file at its line in the editor chosen in Settings → Code → Editor; with none chosen, a path in the answer shows in the thread's Files, at its line. Windows editors are found, though not opened yet.
- The terminal drawer: **Terminal** in a thread's header (⌘J) shows the thread's terminal under the chat, Terminal's own, in the thread's worktree; it is there again next time, and says what to do when Terminal isn't installed or is off.
- Dev servers: a thread's Browser tab, beside Changes, lists the server on each worktree's port (`PORT`, which the agent is told to use) with Open and Copy; Open shows the page as Browser's tab there, at the repository's preview address where it names one, or opens your browser without Browser.
- A push that fails shows Git's command, to run in the thread's folder or copy. A commit that fails shows what Git and your hook said, with Try again, which commits the same picked files.
- A thread on several repositories picks the one its Git button acts on from a menu beside it, Matter's own: each repository with where its branch stands in a word (read again each time the menu opens), and a dot where it waits on you.
- Worktrees: every worktree with its size and what settling its thread will do with it; one kept with changes can be deleted now, by what the list showed.
- A thread in a repository made here that has no commit yet starts from an empty first commit Code makes.
- A pull request's live status under the Git button and in the repository menu: its checks, its review and its comments, read on Code's one lane a minute apart while a Code window is on screen. **Fix comments and checks** hands them to the agent in one message, with what the host says about each failing check (its output and annotations), read with Code's own sign-in, so it works in a private repository; **Merge…** merges the head shown on GitHub, refused if it moved, with agents' credit lines dropped when you say so; Bitbucket can't bind a merge to the head you saw, so there you merge from **View PR**. A thread settles once every pull request it has merged.
- A thread in several repositories: the menu beside the Git button says where each repository's branch stands, with a dot where something waits on you, and stays on the one you chose, across restarts.
- Shortcuts from T3 Code, in Settings → Shortcuts: New thread (⌘N), the thread above or below (⌘⇧[ and ⌘⇧]), threads 1 to 9 in the list (⌘1 to ⌘9), Settle (⌘⇧S), Pin (⌘⇧P), Open in (⌘O), and ⌘⌥Enter beside ⌘Enter to send and start another.
- `.matter/code.json` gains `settle` (a command in each worktree when its thread settles), `submodules` (each new worktree gets the repository's submodules) and `preview` (the worktree's dev server page on this computer, `$PORT` its port, in Open in), with its schema published as `schemas/code.json`. All of it only once you trust the file's exact text.
- **Watch PR**, one switch a thread beside the Git button: it wakes the thread's agent with one message from Code when a commit's checks fail or someone who can write to the repository comments (your own account's comments never do), only once the agent's turn has ended, and tells you. Three wakes with nothing from you between pause it, with **Resume**. It goes on after Matter restarts, shares the one pull request lane, and ends once every pull request merged.
- If something outside Code switches a worktree's branch just as Code commits or restores, Code says where the commit or the files landed; a restore's point from before brings the files back.
- Conversations on lines: a comment on a diff's lines goes to the agent, which answers under those lines; you write again there, and **Resolve** folds the conversation until you open it again. Once a later turn changes the lines it was written on, it folds as outdated, with those lines kept.
- Settings: the branch prefix, dropping agents' Co-Authored-By lines when merging, the commit and pull request style (with your own instructions for it), and whether a pull request follows the repository's template.
- A worktree's folder is named after its repository (`…/t/<thread>/bakery`), so a terminal's prompt, an editor's title and the agent's words name it; a second of the same name in a thread takes `-2`.
- The header, search, ⌘K and the agents' tools name the branch Git has the worktree on, after a commit on a new branch or the agent's own switch.
- A turn's diff leaves out what a `git pull` or a merge brought in: it shows what the turn wrote.
- A setup that failed keeps its next step, and a teardown that fails says what it printed.
- Code runs on macOS, Linux and Windows.

- Thread starts reuse a fetch for under one minute; a merge performed in Code fetches immediately, and repository rows offer Fetch with the last fetch time.
- Git actions refresh on local file notifications, focus, returning to a thread, and a slow local fallback. These refreshes make no host requests. A pushed partial commit can create a PR while other files remain uncommitted.
- A merged thread keeps its named pull request link and reads as finished after cleanup, with one quiet Restore and no folder actions for removed worktrees.

- Setup reviews changed command text where Run setup is pressed. A repository with no commands or hooks needs no empty trust card; a refused push resumes after its trust is updated.
- The PR row keeps a fixed place, with a Watch eye and short-lived success outcomes. PR dialogs name branch, base and commit count; Ready is first and remembered, and GitHub drafts can be marked ready. Merge shows checks and makes an override explicit. Status failures show when Code retries and offer Try again.
- A refused push refreshes origin and offers a local merge of the commits shown. Commit can also push its resulting head. Default-branch commits start with the generated feature branch filled in.
- Fix and Watch speak as Code with short news and the feedback attached for the agent. Already-sent findings hide Fix until the head or feedback changes. Thread rows name their PR and its state.
- History names prompt words, file counts, restore targets and matching files. Turn names and counts survive worktree removal; a Code news label ends before its attached context. It distinguishes files after a restore and numbers only retained conversation turns. The existing fork action is named Continue after this turn to match the kit’s current behavior; message-level rewind still needs Matter support. View options float over the panel.
- Completed threads retain a PR’s title, base and head once read from the host.

- Merged the Git-flow fixes with the activity sidebar and compact chrome: PR number/state and merged labels remain on rows, PR/outcome header slots keep their order, success outcomes expire, and History and the floating View options remain intact. Both Commit paths ask for trust before continuing.
