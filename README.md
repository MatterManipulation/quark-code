<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/icon-dark.svg">
    <img src=".github/readme/icon-light.svg" width="72" height="72" alt="">
  </picture>
</p>

<h1 align="center">Code</h1>

<p align="center">
  Give a coding task its own thread and review changes beside the conversation.<br>
  A quark for <a href="https://mattermanipulation.com">Matter</a>: get it in Matter’s <b>Marketplace</b>.
</p>

<p align="center">
  <img src=".github/readme/review-changes.png" alt="Claude's answer in a thread that fixes a 16-bit sequence wrap, all 4 tests passing, beside the diff of src/ring.js that compares sequence numbers modulo 2^16">
</p>

Each coding task gets its own branch and worktree, and your checkout stays as it is. Review the diff beside the conversation, then choose which files to commit.

## Before you start

Choose an agent in Matter. For repositories, Code uses your Git access to clone and push. Connect GitHub or Bitbucket in **Code’s Settings → Connections** for pull requests.

Code keeps its own clones. Push to your remote when you want to share the commits. Install Terminal for a shell under the chat, or Browser for pages beside it.

## Start a thread

Pick a repository, write in Matter's message box and send. Code makes a worktree on its own branch while the agent starts. Your message reaches the agent once the worktree is ready, and the thread's box takes your next message from then on.

![Code's start page: ground-station chosen, Claude as the agent, From main, and a message asking to make the portable dish lock on two beacons and to add a test](screenshots/4-start-a-thread.png)

**From** picks the branch on origin the thread starts from. It sits under the message box, and beside the repository when you add one to a thread. It is the default branch until you change it: on a git-flow repository, `develop`. The thread's changes are read against that branch, and its pull request goes into it. Code never commits or pushes onto it.

- **Several repositories:** tick them in the same list to start one thread on all of them. Each gets a worktree from its default branch, and your message goes once every worktree is made.
- **Setup you haven't trusted:** a repository whose setup commands you haven't trusted asks first, as it does alone.
- **A new address:** paste a repository address to clone it, and write while it clones.
- **More models:** **Run on another model** sends the same message to more models, with a thread for each.
- **No repository:** start without one. The thread's folder and files appear beside the chat, and you can add a repository later.
- **Another computer:** with Code on more than one computer, **Run on** beside the repository picks where the thread starts. Its repositories are that computer's, and your words move with you. A folder dropped from a device that isn't the thread's computer opens Matter's chooser of that computer's folders instead.

Follow a thread from Matter's conversation too: one line says where it works and how it stands, and **Open beside** puts its conversation next to yours.

## Review and commit

Read the thread's whole diff or choose a turn. View files stacked or side by side. Code keeps a checkpoint at each turn and tells you when it could not make one. **Undo file…** takes back the whole file; the undo icon at a hunk takes back those lines.

![The telemetry thread: Claude's answer that all 4 tests pass, the diff of src/ring.js beside it, and npm test passing 4 tests in the terminal drawer under the chat](screenshots/1-review-changes.png)

**Thread details**, the button in the window's title row, opens a card with what a thread works with: its computer and folder, **Open in** your editor, the repository's scripts, and each repository with its branch, its one Git button (**Commit**, **Push**, **Create PR** or **View PR**) and its **Changes**. With several repositories the chosen one is open in the card, the next two are a line each, and **Show more** lists the rest; choosing one moves Open in, the scripts, the Git button and the terminal to it, and **Changes** opens at its files, once they are read. At its foot are what the thread's worktrees take on the disk and **Clean up**. On a wide window the card stays at the window's right, in the middle of its height, until you close it, and the conversation still scrolls at the window's edge; with the panel open or a narrow window it hides, and the button opens it under itself. On a phone it opens from the bottom, and opens by itself when a Git act or a script fails. While Changes is open over the thread, the card stays closed and what failed is said at the foot of Changes instead, where the Git button also is, beside how many files are viewed and arrows to the file before and after; on several repositories it is named for the one in view (**Commit matter**).

The Git button commits the files you select, using your hooks and signing. A failed commit shows Git's answer with **Try again**. A failed push shows Git's command to run or copy.

![Commit to telemetry on the branch code/fix-the-16-bit-sequence: the change to src/ring.js unfolded, test/ring.test.js ticked too, and the message Compare frame sequence numbers across the 16-bit wrap](screenshots/2-commit-review.png)

## Open files, a terminal or a preview

From the thread's details, open its worktree in an editor, file manager, GitHub or Bitbucket. At the thread's computer, Open in offers the editors found there, the file manager and a preview. From another computer it offers the editors that open the thread over SSH on yours (VS Code, Cursor, Zed, JetBrains IDEs and more), your chosen editor first, else VS Code, then the repository's pages; the thread's computer needs SSH on and your key, and it is reached by its Tailscale name, else its `.local` name. A file's **Open in editor** in Files or Changes opens it the same way. On a phone Open in lists the repository's pages. A path in a diff or an agent's answer opens at its line in your chosen editor. With no editor chosen, or when you aren't at the thread's computer, a path in an answer opens **Files** beside the chat. Close that panel when you are done.

With Terminal installed, the thread's shell is in a drawer under the chat; **Terminal** in the title row shows or hides it. On macOS and Linux, a server an agent starts with `&` keeps running after Matter quits until you stop it.

Code’s shortcuts work while you type in the message box. **⌘J** (**Ctrl+J** on Windows and Linux) shows or hides the thread’s terminal. In a terminal on Windows or Linux, Ctrl with a letter stays with the shell; use the Terminal button there. **⌘Z** (**Ctrl+Z** elsewhere) keeps undoing text while a field has focus.

## Keep pages and devices beside a thread

The panel beside the chat holds what you want to watch while the agent works: a page, a terminal, a phone, anything a quark offers. Press **+** to open a page by its address (`localhost:4173` or a web address), open a worktree's dev server, or add any quark's item with Add from a quark. **Beside** on an item in the chat opens it there too. Each one gets a tab next to Changes and Files; **Remove** takes it off the thread and leaves it open in its own quark. Without Browser, a page opens in your browser.

![The mission-control thread beside the page its worktree serves at localhost:4321/vehicles: Stage II S2-04 on Stand B, Stage I S1-07 in Hangar 2 and the sounding rocket SR-12 on Pad 1](screenshots/3-page-beside.png)

Agents can show you something there too: with **Change threads** on, a thread's agent opens its page or terminal beside the thread, and it comes forward in the panel. They can show a video file too, such as a recording of the flow they built: it plays there under its name. They can take things off it, or put them in another order, as you do.

## Find and arrange your work

Pinned threads sit at the top of the sidebar, then the rest of your list, with no headings. **Working**, **Snoozed** and **Settled** are folded below; Settled shows ten threads, then **Show 25 more**. The search and **New thread** are at the sidebar's head (on a phone, at its foot, with Code's places as words over the threads).

A row shows its repository, title, branch, pull request and agent. Its corner says how the agent stands, or else how long ago something happened in the thread:

| Corner | Means |
| --- | --- |
| **Setting up**, **Working**, **Waiting** | With a timer. **Waiting** is on its own subagents or tasks. |
| **Approval**, **Input** | It waits on you, and the row says what it asks. |
| **Needs setup**, **Plan ready**, **Failed** | As each says. |
| **Woke** | A snooze ended, or something new needs you before then. A snoozed thread with a question waits until it asks again. |
| **Done** | A finished turn you haven't looked at. |

A thread that needs you, or whose turn just ended, comes back to the top of your list. **Needs you**, beside the search with its count, narrows the list to the threads waiting on you. Opening one there takes you to its question's answers or its approval's Allow. **Mark unread** in a resting thread's menu makes it say **Done** again, where it is, until you open it.

Rest the pointer on a row for its card: its repositories, its computer while more than one runs Code, its branch, model and pull requests.

To act on a row:

- **Snooze**, under the pointer: for an hour, three, until tomorrow or next week, or **Custom…** for a day and time you choose. Not while its agent waits on your approval or on setup.
- **Settle**, where its status was. **Wake** and **Un-settle** undo them where they apply. Press one and drag down to do it to every row you cross.
- Drag a thread to pin, unpin, settle or bring it back. The row says which as you go, and the foot offers Undo.
- Right-click it, press the menu key or Shift+F10, or hold it on a touch screen, for the rest: a new thread in its repository, pin, snooze, settle, rename, copy its branch or pull request link, show its repository, move it, delete it.
- Double-click it or press F2 to rename it.

![A thread's menu open on the telemetry row: New thread in telemetry, Pin thread, Settle thread, Snooze, Rename thread, Generate name, Mark unread, Copy branch name, Show repository, Move up and Delete](screenshots/5-thread-menu.png)

Settling or snoozing the thread you're in opens the next one.

**Several at once:** pick threads with **⌘** (**Ctrl** on Windows and Linux) and a click, or a run of them with **Shift** and a click. Right-click one of them to pin, settle, snooze, name, mark unread or delete them all. Delete asks once, naming each thread and what goes with it. Escape or a plain click lets them go.

**Names and search:** your Quick answers model names a new thread from its first message. **Generate name** in its menu names it again from where it stands, and **Rename thread** lets you type one. Search by title, branch or what was said. **⌘K** (**Ctrl+K** on Windows and Linux) finds threads by title, repository or branch.

**On several computers:** the list shows every computer's threads in one order, a new one on top, and you can drag them among each other. Each row has its computer's icon, and opens and acts on its own computer. Search looks on every computer. A computer you can't reach keeps its rows, quiet, as they last were: you can open them, and move or change them once it is back.

## Settle and delete

A thread settles when you settle it, when all of its pull requests merge, or after seven quiet days. Its clean worktrees are removed. Worktrees with changes, or with commits on no branch, stay on **Worktrees**, where each row names its thread and what would be lost. Disk use shows from 1 GB.

A subagent that works in a worktree of its own starts from what its starter has committed, on a branch beside the thread's. Code makes that worktree before the subagent's message, with the repository's setup, and makes it again when it has gone. It is on **Worktrees** too. Once its branch is merged into the thread's and the thread has been quiet for an hour, Code removes it if it has no uncommitted changes; the branch stays, and a new message makes it again. Once the thread is settled, one still there has **Delete now**.

**Settings → Storage** turns that cleanup off or on, can also remove worktrees settling kept some days after their thread settled (off at first), and says what the last cleanup removed and kept, with **Clean up now**. It runs every hour while Code is on screen. Branches and thread history are always kept.

**Delete** removes the thread and its worktrees, its subagents' among them, each listed on its card. It is unavailable while any chosen thread works. Its branches stay in Code's clone.

## Follow a pull request

After pushing, create the pull request from the Git button. It gets a tab beside Changes, **PR #12**; a thread with several has one **Pull requests** tab listing them, each opening its own. **View PR** on the Git button opens it; its number opens it on GitHub or Bitbucket.

The tab's head shows the title (**Edit title** on hover), who opened it, the command that checks it out, its branches, files and lines. Hover the lines for code, tests, mocks, generated files and docs. On GitHub, a branch behind its base says by how many commits. Below are four views:

- **Summary:** its reviewers with their latest verdict (faded when it came before the newest push) and **Request a review**; its labels and **Change labels**; the description (**Edit description**; task boxes tick in place); its checks, each opening its report; and the conversation, newest first, ten at a time. Bot comments and resolved conversations stay hidden until the filter shows them. Edit your own comments, react, and resolve conversations there.
- **Guide:** a tour of the change an agent writes on demand (**Write guide**). Its stops come in reading order, each with what it changes, the call it asks you to make (**Look closely**), the lines worth reading with lettered notes, the other files it owns, and questions you can ask the thread's agent. **Next** walks the stops and **Finish review** opens the review. You're told when a guide is ready or failed; after a push it says it was written before, with **Rewrite**. Choose its engine, model and your instructions in **Code’s Settings → Review guides**.
- **Timeline:** everything that happened, newest first.
- **Code:** the pull request's own diff as its host has it, all its commits or one. Whitespace, stacked or side by side, wrapped lines, collapse all, hide test files and the file tree sit above it, in one menu when the panel is narrow.

To review its code:

- Tick **Viewed** on a file to fold it (Shift ticks the files between). GitHub keeps your ticks, and Code keeps them for Bitbucket, where a file pushed to since reads **Changed**. On Bitbucket, tick them in all commits; one commit shows them only.
- Review threads sit on their lines, resolved ones behind their authors' pictures. Those whose lines left the diff gather above it. Reply, resolve, react and edit your comments there.
- Click **+** by a line (Shift for a range on GitHub) to write a comment for your review. It waits, dashed, until you submit. One written before a push waits above the diff until you place it again.
- A link in the pull request to its own lines opens them here.
- The round button at the bottom right comments on the pull request, or reviews it: comment, approve or request changes, with a summary and the line comments waiting.
- On GitHub, `@` and `#` complete people and issues as you type.

The tab's header has one main button:

- **Merge**, by the method you picked. It asks **Confirm merge?** first; Escape, a click elsewhere or three seconds take it back.
- **Ready for review**, for a draft.
- **Resolve conflicts**, when it conflicts with its base.
- **Auto-merge**, where checks are still running and the repository allows it.
- Or the **Merged** or **Closed** badge.

Code merges exactly the commit the tab shows. GitHub refuses any other. On Bitbucket, Code reads the pull request just before merging and refuses one pushed to since; a push in that moment would still go in, as the button's hint says. Where the base has a merge queue, Merge puts it in the queue at that commit. GitHub auto-merge merges once checks and reviews pass, including commits pushed after it was turned on.

**⋯** holds the rest: Refresh, **Explain this PR**, **Fix findings in this thread**, the draft toggle, Merge now, auto-merge on or off, the merge method, Open on GitHub, Copy link, Copy PR number, Close (decline on Bitbucket) or Reopen or **Revert changes**, and **Delete branch** once it has merged or closed. A branch behind its base offers **Update branch** and **Update with rebase** on the base's warning. A fork's workflows waiting for a maintainer show **Approve workflows to run**. The comment box also closes or reopens with your comment. What an act did, or why the host refused it, shows under the title.

**Fix findings** hands the thread's agent the failing checks (with what GitHub or Bitbucket says about each), the review remarks and the unresolved review threads, twenty at most. Each failing check, review remark and review thread has its own **Fix**. **Resolve conflicts** and **Explain this PR** hand the agent those tasks. **Watch PR** wakes the agent when checks fail or all pass (on GitHub, also once the required ones pass), when it conflicts with its base, and when someone who can write to the repository comments or reviews.

Create PR keeps the commit its card opened with. If it changes while you decide, reopen the action. Delete also checks the worktree revision you reviewed.

Once all of a thread's pull requests have merged, the thread settles. Its merged state remains in the thread's details and the Settled row after the worktrees are removed, in one line; several merged pull requests are listed in the thread's **Pull requests** tab. Write in the thread again and its worktrees come back on their branches as the agent starts; **Restore worktrees** in the thread's menu brings them back without a message. One that can't come back says why beside Send, with **Try again**.

## Pull requests

**Pull requests** at the foot of the sidebar lists the pull requests in Code's repositories that you opened (**Authored**) and those waiting on your review (**Review requested**), on every host you connected.

- **Search** by words, number, author or branch, or with `label:`, `-label:`, `author:`, `draft:`, `review:` and `checks:`.
- **Sort** orders them by merge readiness (the default), by what's blocked on you, by update, by age or by size.
- **Filters** narrows them by state, by whose they are, by author and labels (each with its own search, which asks the host too), and by draft, review, checks, host and repository.
- **Refresh** reads them again; **Load more** reads the next page of each host.

A row shows its state, number, title, checks (click them for each check), review, lines, author, repository, labels and when it changed. Right-click its number to copy its link or open it on the host.

Click a pull request to open it across the whole window, with the same tab a thread's pull request has. Several stay open as tabs, after **All pull requests**, which is the list as you left it; Escape goes back to it too. **Show beside the list** puts them beside the list instead, and Code remembers which you chose for the next one. Guide, Timeline and Code start with the short header; Code shows the file tree beside the diff when the pull request fills the window. Its header has the same main button and menu. **Fix findings**, **Fix**, **Resolve conflicts**, **Explain this PR** and a guide's questions go to the thread already working on the pull request's branch, or start a new thread on that branch, so the agent's pushes go back to the pull request. A pull request from a fork has **Explain this PR** alone, read on a branch of Code's that is never pushed: Code can't push to a fork.

A host you have repositories on but haven't connected says so above the list, with **Connect in Settings**.

## Manage repositories

On **Repositories**, enter a Git address, choose or drop a repository folder (or type its full path; `~` names your home), or name a new, empty repository. The line under the field says what Add will do. Code clones a chosen folder's repository into its own copy; Push then sends commits back to that folder. For pull requests, add the host's address instead, and connect GitHub or Bitbucket in **Code’s Settings → Connections**.

A healthy repository's row is its name and where it comes from. Its **⋯** menu holds Fetch, with when it last fetched, Open folder and Remove. A row with a problem says so on a second line with its button.

Code keeps your repositories cloned and current for agents to read in place. Fetches continue with Code’s window closed, in one shared lane. Each repository starts at 30 minutes. An unchanged background fetch doubles its interval, up to four hours; changed remote refs or use reset it to 30 minutes. Use means starting a thread or adding a repository to one, Fetch or a Refresh that fetches, or Open folder on Repositories.

Use **List Code’s repositories** to find a clone’s absolute folder, default branch, commit, last fetch time and state. Read its files there to investigate. Never write, commit or check out in a clone; start a Code thread for edits. **Refresh a repository** fetches now when the last fetch is older than your question allows.

After fetching, its clone’s files fast-forward to the remote’s default branch when they are clean. When the remote’s branch was rewritten, the clone stays as it was and says so; **Clone again** on its row follows the rewrite. Local changes, local commits, another branch or a file collision leave them alone and say why on the repository. Threads’ worktrees stay as they are.

A repository takes one fetch or clone at a time. What someone waits on (your Fetch, a thread starting, an agent’s Refresh) doesn’t wait for other repositories, up to four at once; an agent’s list of repositories to add and the background’s fetches go one at a time, once nothing else runs.

A new worktree copies ignored files named in `.worktreeinclude`, such as a `.env`, from Code's clone. **Open folder** on the repository's row opens that clone. Repository commands and options go in `.matter/code.json`; set its `$schema` to Code's `schemas/code.json` for editor help. Its `scripts`, each a `name` and a `command`, run from the thread's details, as **Open in** does: **Run <name>** for the one run last (the first until then), the others in the menu beside it, once you trust the file as you do its setup. **Add action** there opens the worktree's `.matter/code.json` in your editor; a script you add runs once that change reaches the default branch and you trust it.

Agents can **Refresh a repository** before reading its clone for a time-sensitive question. It joins the same lane as the window’s Fetch, asks no confirmation and needs no allowed action. Fetched or tried under a minute ago, it fetches nothing. **List Code’s repositories** shows when the fetch finished and where its files stood after it.

Agents use **Add repositories**, then **List Code’s repositories** to follow the queue or choose a repository for a thread. Turn on **Change repositories and connections** when Matter asks. Adding to an existing thread uses **Message threads**; each add still asks you.

<!-- code-repository-tools:start -->
## Repository tools

Agents can create an empty repository by name, cancel a first clone, remove a repository, or clone it again. **Change repositories and connections** controls these actions and adding sources. Your own Repositories controls remain available with that action off. The agent's mode decides Create and Cancel.

Remove always asks you with the same review of local work the window shows. Clone again, yours or an agent's, first shows what only the clone holds (stashes, commits on no branch, files of its own) and refuses if the clone changes before replacement; with nothing of its own, your press replaces it at once. A branch with commits of its own refuses it. A clone in use stays protected. Files in `.worktreeinclude` are copied into the fresh clone; other local files and stashes go.

Agents can read both hosts’ connections and permissions, and check one. They can connect with a token you type into Matter or, once you say yes, with the GitHub CLI’s sign-in on this computer (when the CLI isn't signed in, Code's Settings → Connections opens with its code for you). They disconnect after your confirmation. Connecting and disconnecting use the same **Change repositories and connections** action.

Reading and checking need no allowed action; an agent's check asks the host at most once a minute. Tokens are never tool arguments or answers. A token Code no longer uses is deleted at once; if Matter couldn't delete it, Connections says so and Code tries again when it starts.

Whoever connects, the host is asked who the sign-in is before Code keeps anything. A sign-in the host refuses, or a GitHub sign-in without `repo`, isn’t kept, and the connection before it stays as it was. A connection kept before this rule reads as needing a new token on its next Check again.

Repository settings and commands still need your trust. An agent's Remove or Clone again that can't read the clone until its own Git settings are trusted shows that card first, saying why; its commands aren't asked, as reading runs none. An agent cannot grant trust or answer any card for you. If you turn the action off after saying yes, an agent's Remove that hasn't run yet is refused.
<!-- code-repository-tools:end -->

## Bring someone to the changes

A thread's window shows a place: its panel, a file and line, a comparison, a turn or a commit, a dev server's page. Agents bring you there with Matter's window tool when asked. What you pick is the window's own; what you leave unpicked follows the thread, such as the newest turn. The repository chosen in its details and the terminal drawer are the thread's, the same in every window; whether the details card stays open is the window's.

## What your agent can do

- Add up to 200 Git addresses or repository folders on one card that lists only what is new; a source that can’t be added is answered with why and left off it.
- Add one of Code’s cloned repositories to a thread, from the default branch or another of origin's, after you confirm its branch and worktree.
- Work on its own branch and worktree.
- Give a subagent a worktree and branch of its own, and merge its work from that branch.
- Start a thread, from the default branch or another of origin's, wait once for its result, read its conversation, message it or stop its turn. An unavailable engine choice refuses the whole start before any thread is created. A message's approval line shows what will be sent, with the full text under Details.
- Find, rename, pin, snooze and settle threads, or bring them back.
- Move a thread to another engine, or change its model or effort, as you can in its box, when you allow it to change Code's threads. Fast mode stays yours.
- Read setup output and dev servers, run setup again, inspect or delete kept worktrees, and run your Storage cleanup now.
- Read a thread's Git state, commit chosen files, update from origin and push, when you allow it to commit, push and open pull requests.
- Read a thread's state and diff, or continue work in an existing thread.
- Reply on a line conversation in its own thread with agent actions off. Replying to another thread needs permission to message Code's threads.
- Open a pull request with its own text or Code's draft, ask its reviewers with it when you also allow it to act on pull requests, mark it ready, read its checks and comments, and turn **Watch PR** on or off. A Watch that paused resumes only when you say yes.
- Comment on a pull request, edit its title, description or your comments, react, reply in and resolve conversations, ask for reviews and label it, when you allow it to act on pull requests. These post as you on the host. An agent names the pull request by its thread or by its link, in a repository Code has.
- Write review guides for pull requests and read them.
- Read a pull request's diff and review it with comments on its lines; approving and requesting changes always wait for your yes on Matter's card. Mark its files viewed only when you ask, on Matter's card.
- Ask to merge; you always confirm the pull request, commit, method and freshly read checks on Matter's card.

Deleting a thread or kept worktree asks you on Matter’s card, with the current losses, and so does a cleanup an agent runs. Work that changed while you decide stays where it is.

## Agents: review and history

Agents can read a thread's turns, checkpoints, commits, line conversations and Viewed marks. They can compare the whole thread, one turn, a commit or changes since your review, comment and reply as themselves, and resolve line conversations. Review marks are yours: agents set them when you ask. Restoring files and continuing after an earlier turn always wait for your approval on Matter's card and refuse if what you reviewed changes. Agents can also open a folder or file in your editor when asked.

<!-- code-connections:start -->
## Connect a host

### GitHub · Personal access token

Use a personal access token (classic). Fine-grained tokens can't show checks.

- repo — Full control of private repositories

1. Choose an Expiration.
2. Keep repo selected, then choose Generate token.
3. Copy the token and paste it into Matter.

[Create a classic token](https://github.com/settings/tokens/new?scopes=repo&description=Matter+Code)

### GitHub · GitHub CLI

Code uses the GitHub CLI's active account on github.com, and signs the CLI in with you when it isn't.

- repo — Full control of private repositories
- read:org — Read org and team membership
- gist — Create gists

1. Choose GitHub CLI as the way Code signs in to GitHub.
2. If the CLI isn't signed in, Code shows a code in Settings → Connections: choose Copy code and open GitHub, paste it there and approve.
3. If its sign-in lacks repo, gh auth refresh -h github.com -s repo in a terminal adds it.

[GitHub CLI sign-in help](https://cli.github.com/manual/gh_auth_login)

### Bitbucket · Atlassian API token

Use your Atlassian account's email in Matter and create a token with scopes for Bitbucket.

- User: Read — read:user:bitbucket
- Workspaces: Read — read:workspace:bitbucket
- Repositories: Read — read:repository:bitbucket
- Pull requests: Read — read:pullrequest:bitbucket
- Pull requests: Write — write:pullrequest:bitbucket

1. Choose Create API token with scopes.
2. Name it, choose an expiry date, then Next.
3. Choose Bitbucket, then Next. Select the scopes listed here.
4. Choose Next, then Create token. Copy it and paste it into Matter.

[Create an API token](https://id.atlassian.com/manage-profile/security/api-tokens)

Choose Replace token in Connections to change it.
<!-- code-connections:end -->

## Credits

Code builds on ideas and adapted code from [T3 Code](https://github.com/pingdotgg/t3code) (MIT, © T3 Tools Inc.). See [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) for the full list and notices.
