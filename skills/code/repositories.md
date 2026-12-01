# Repositories and connections

Code keeps its own clone of each repository and fetches it in the background. `list_repositories` gives each clone's folder, default branch, commit, `fetchedAt` and its files' state as of that fetch: read code there to investigate, and never write, commit or check out in a clone. Edits belong in a thread (`start_thread`), which gets a branch and worktree of its own. Pass `next` as `after` for the next page.

A clone only fast-forwards. When its files say the remote's branch was rewritten, they are the old branch's: if the question needs the current files, ask the person to Clone again (`clone_repository_again`, on their card).

`refresh` fetches one now when `fetchedAt` is too old for the question. It fetches at most once a minute a repository: inside that minute it answers `recent` with when, and fetches nothing. Read the result later with `list_repositories`; never refresh or list in a loop to wait.

## Adding

`add` takes up to 200 Git addresses or repository folders (full paths or `~/…`). One card shows the person only what is new; each source is answered in its place: `added` (queued), `already` with its id, or `refused` with why. A source that doesn't parse, or a folder with no repository, is refused before the card and never shown. An agent's clones wait behind what the person or a thread waits on, so a long list takes its time: follow it with `list_repositories`. A folder's clone pushes back to that folder; for pull requests add the host's address. `create_repository` makes an empty repository with no remote in Code's own place: no card, and it starts untrusted.

`add_to_thread` gives an existing thread another repository after the person's card; only the thread's own agent may leave out `threadId`. Its `branch` works as `start_thread`'s: where the worktree starts, never its own branch's name. `newBranch` is that name, whole; one there already is refused (`BRANCH_EXISTS`) and no other is taken. Left out, Code names it from the thread's title.

## Changing what Code holds

Under **Change repositories and connections**: `remove_repository` and `clone_repository_again` always show the person what only the clone holds (commits on no remote, stashes, commits on no branch, files), and refuse while any thread has the repository; `clone_repository_again` also refuses a branch with commits of its own, or if the clone changed after the card. `cancel_repository_clone` stops only a first clone still under way. When a clone's own Git settings or hooks aren't trusted yet, the person's card for them comes first (Git reads the clone only then); its commands are never asked, as reading runs none. Trust is the person's alone, and a declined card refuses the act. An act the person approved is still refused if they turn the action off before it runs.

## Connections

The person connects GitHub and Bitbucket in Code's Settings → Connections.

`read_connections` reads each host's connection, account, failure and what each way needs, with no host request. `check` asks the host who a connection is, at most once a minute: inside that minute it answers the last check's time and result. Use it after the person fixed access, not to poll.

`connect_host` names the host and way in `way`. A token way puts Matter's card in front of the person, who types the token there: never ask for a token in chat or pass one as input. The GitHub CLI way uses this computer's `gh` sign-in: the person's card comes first, and only after their yes does Code ask GitHub which account it is; the answer names it. When `gh` isn't signed in, the call answers `signingIn`: Code's Settings → Connections opens with the sign-in's code, and the person finishes it there on GitHub's page, in their own time. `read_connections` shows GitHub's `signIn` until it ends: then the connection, or the failure and why; the token way still stands. The host is asked who the sign-in is before anything is kept: a refusal, or a GitHub sign-in without `repo`, fails the call and leaves the connection before it as it was. `disconnect_host` always asks; connecting a token again needs the person to type it.
