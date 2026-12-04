---
name: code
description: Hand a coding task to a Code thread, follow and review its work, ship it, keep Code's repositories and hosts, and show things beside a thread. Use for the threads, worktrees and repositories the person sees in Code.
---

# Code

Code keeps its own clones; each thread works in its own folder and worktrees. Use the tools for what Code owns. A thread's own shell can edit files and run its checks; another thread is for a separate task the person wants tracked.

## Hand work to a thread

Use `list_threads` to choose a repository and an offered engine, then `start_thread`. Name `branch` to start from another of origin's branches, such as `develop` on a git-flow repository: the thread's diff, standing and pull request then go against it. A branch origin doesn't have is refused with origin's branches as last fetched; refresh the repository for one pushed since. `set_up_worktree` with `branch` changes the start of a worktree not made yet. `more` names other cloned repositories the same thread works in, each from its default branch; the message goes once all their worktrees are made. A file attachment can be named by its path in the message. The start returns before its worktree and first turn finish.

Call `wait_for_thread` once. If Matter returns a task, **end your turn**: Matter sends the result to agents in Matter; an outside agent reads `matter_task`. Do not poll the thread or the wait. Cancelling the wait leaves the thread running.

The result names the message and turn it waited for, with that turn's bounded last reply and outcome. It says done, waits (question or approval), failed with why, still working at the hour, or nothing ran when the thread has had no message to answer. Read `read_thread_conversation` for whole messages, newest last; `before` reads earlier pages. An oversized message is read in the conversation.

Use `send_to_thread` for further work or new information; it is attributed to you. It goes into the turn where the engine steers, otherwise into the next. `stop_thread` stops the turn; Stop then Message starts again. `run_thread_on` moves a thread to another engine, or changes its model or effort by ID as `matter_engines` lists them; Fast mode and every other option stay the person's. `send_now` releases a held first message before setup is ready: use it only when the work can start without setup. While a first message is held, `send_to_thread` refuses with `FIRST_MESSAGE_WAITING`, so nothing reaches the agent before it. To a settled thread whose worktrees were removed, `send_to_thread` makes them again first, which needs the change-threads action, and waits for them; one that can't be made refuses it with `WORKTREE_NOT_RESTORED`. Its `files` sends up to 50 files or images by absolute path with your words: the thread's agent reads them with its own tools.

When `read_thread` or a wait shows a question waiting, its `waitingFor` entry has the question's `id` and `fields`: answer it with `answer_thread_question`, by field key, as yourself, when your task or the person's words give the answer; otherwise leave it to the person. Matter names you to the person and the thread. A thread can't answer its own question. A Pi thread asks in its reply instead, so answer it with `send_to_thread`. An approval is always the person's. Question details share 16 KiB in either read: descriptions cut with `[truncated]`, keys and option values whole. A question too large for that says so: the person can answer it on its card, or `stop_thread` then `send_to_thread`; `answer_thread_question` still takes known keys and values. Past the first eight open questions, one is listed by its id and title alone.

## Find and arrange

`list_threads` follows the person's order; `settled` reads put-away threads. Follow its `next` cursor. `find_threads` finds titles, branches, repositories and what was said. `read_thread` reads setup, held work and what needs the person; an agent's read does not mark a finished turn seen for them.

Use `run_project_script` with the name from the repository's default-branch `.matter/code.json`. Use the worktree's `repositoryId` from `read_thread` when the thread has several repositories. The person trusts the commands in Repositories. Run and `stop_project_script` need **Change threads**. Read `worktrees[].scriptRun` in `read_thread` for the current or last run's exit code, failure and output tail.

`move_thread` pins, orders, snoozes, settles or brings a thread back. A finished turn alone is not settled. Settle refuses a working agent, keeps worktrees with changes or commits on no branch and gives the person Undo. Snooze refuses a thread whose agent waits on an approval or setup, which the person answers first; one with a question can be snoozed. Rename takes the exact title you give, one line. `delete_thread` takes several `threadIds` to ask about them on one card. A subagent you start with a worktree of its own begins at your last commit, so commit what it needs first; take its work with the `git merge` its start names. Once merged and your thread is quiet for an hour, Code may remove its worktree by the person's Storage rules; its branch stays, and a new message to it makes the worktree again. `list_worktrees` lists every worktree, subagents' too, and what cleanup will do with each; `clean_up_worktrees` runs those rules now. List worktrees before deleting a kept copy, yours or a subagent's; setup again uses the repository's trusted commands.

## This thread and the person

Only your own Code thread may omit `threadId`. A supplied id is used exactly; a wrong id fails. Name a thread to the person with its attached gluon, so they can open it.

Reads need no allowed action. Ordinary acts follow their allowed action and your mode. Deleting a thread or kept worktree, cleaning up worktrees, adding a repository to a thread, restoring files, continuing after an earlier turn, marking changes reviewed, merging a pull request, approving or requesting changes on one, turning on its auto-merge, letting maintainers push to its fork's branch or stopping them, marking its files viewed, deleting its branch, approving a fork's workflows, adding a folder or address, removing or cloning again a repository, and connecting or disconnecting a host always show the person a card. Its reviewed content is carried forward; changed content refuses the act. Never answer a card or grant repository trust yourself.

`RATE_LIMITED` means the host takes no requests until `retryAt`: opening a pull request, its reviewers, comments, replies, edits, labels and readying have already waited where that was within five minutes. Try again then, not before.

## Where the rest is

- Read [reviewing.md](reviewing.md) to read what a thread changed, comment on its lines, restore files, or show the person a place in Code's window.
- Read [shipping.md](shipping.md) to commit, push, review and follow a pull request through merge, and write or read its review guide.
- Read [repositories.md](repositories.md) to read, add or remove Code's repositories and to connect a host on the person's card.
- Read [showing.md](showing.md) to put a page, a terminal or another quark's item beside a thread for the person.
