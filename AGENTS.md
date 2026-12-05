# Code

A quark for Matter: Code's own clones of the person's Git repositories, and coding agents' threads in worktrees of them. `DESIGN.md` says how it is built, where each fact lives and, in its last section, where things are. `docs/not-done.md` lists what Code doesn't do yet.

## Working here

- With npm 12 or later (Matter's own is in `<Matter home>/kit/<sha>/bin`) and the installed Matter's `bin` on PATH (`~/.matter/bin` by default): `npm install`, then `npm run validate` (type check, tests, Biome). `npm test` alone while iterating. `matter-quark link` after an npm install or a Matter update.
- The kit is under `node_modules/@matter/<package>/.kit/`: a path the contract names in `src/sdk/` or `src/testing/` is there (the test API is `@matter/testing/.kit/api.ts`).
- Run it in a throwaway Matter, never the person's: `home=$(matter-quark home)`, start Matter on it (macOS: `MATTER_HOME="$home" /Applications/Matter.app/Contents/MacOS/Matter`; Linux: `MATTER_HOME="$home" matter`), then `MATTER_HOME="$home" "$home/bin/matter-quark" dev` installs each change. `"$home/bin/matter-quark" mcp` connects you to that Matter: `matter_window_open` opens the quark, `matter_screenshot` shows you its window. Quit that Matter and remove the home when done. In a test Matter (any Matter that isn't the person's own), approve its cards, pick a default agent and turn on the allowed actions a check needs yourself, and say so in your report.
- `contracts/terminal/` and `contracts/browser/` are byte copies of Terminal's and Browser's `public/` folders, their `v1` contracts, which `package.json` names, so Code checks, tests, builds and installs with neither installed; updating one is copying that `public/` again and running `npm install`. Cap test runs at 4 workers (`VITEST_MAX_WORKERS=4`) when several agents test on one computer.
- Tests run real Git in temporary folders and reach no network. `test/harness.ts` starts the quark in the test with Git on Node's own processes, a `gh` and other programs that answer as told, recorded host answers, a computer with the apps the test gives it, and Matter's agents as the test says they are (working or waiting, deleted, their journals); a test that starts a thread gives `generate`. Biome leaves `test/domain/fixtures` alone.

## What it keeps to

- One owner for each fact (`DESIGN.md`'s table). A rows' owner writes its tables in one transaction and then the windows' copy; nothing else writes them, and nothing derivable or live is stored.
- Git is the truth about clones. Every Git command goes through `domain/git/git.ts`, which runs only the subcommands its table names, each with its use: exact arguments, no shell, no prompt, hooks off and nothing signed unless a call is the person's own commit, a deadline, and a coded failure. Git's messages are read into codes only in `domain/git/failures.ts`, each pattern with a real message in its test.
- A clone is never the person's checkout. An address is kept exactly as given; one that carries a password or names a `<transport>::` is refused.
- One lane for every fetch and clone, one for every pull request read, each on Matter's pace; nothing per window or per thread. A lane that tells no one pauses while no window shows, unless `unseen` keeps clones current.
- A host's token goes only to that host's API, a constant in `domain/hosts/api.ts`, never derived from a remote; every address is checked before a request, no redirect is followed, and no failure repeats a token. A host signs in the one way its connection names.
- A failure is a coded error and a durable, visible state: a repository's on its sync record, a connection's on its account, a worktree's setup on its membership. Work that goes on after the call that started it keeps how it ended there.
- A thread is found by its id, its agent by its key, a membership by its id; a folder comes from `stored/paths.ts` alone, never from a title. What an agent is doing is read from Matter and never stored.
- A repository's commands run only when the person trusted their exact text, read from the default branch, through `Processes`, with no input. Code's Git starts no command in a clone whose own configuration holds more than `git clone` and `git init` write, until the person has trusted exactly those settings, and runs no commit or push while a hook file there isn't trusted as it is: the check is inside `Git.run`, so every call names its repository (`null` only for a folder that is no clone yet).
- A backend imports only the Effect modules Matter shares; `effect/http` isn't one, so `domain/hosts/http.ts` is Code's HTTP.

## How we work

- Never trace a shell (`set -x`) or print the environment. Both can expose the person’s credentials.

The standards are `node_modules/@matter/sdk/.kit/docs/building-quarks.md`. Before `npm install`, the same docs are in Matter's kit, `<Matter home>/kit/<sha>/node_modules/@matter/sdk/docs/` (`~/.matter/kit/<sha>/…` by default). The contract is `quark-contract.md` beside them, and `matter_quark_guide` is the guide Matter's agent reads. Read the standards before changing code, tests, UI or text, and their Reviewing section before reviewing.

- A new keyboard shortcut ships only once it is approved.
- T3 Code has many good ideas: copy as much of it as you can, line by line where it is that good. T3's answer is the default. Where you depart from it, say why in a line.
- Do exactly what was decided. A feature no one decided waits until it is.
- Design as the person using it: what they want to see first and do next is where their eye and hand already are.
- A person is overwhelmed by too much at once; an agent isn't. The window shows what the next action needs, as a summary, with every detail one step away (a hover, a menu, a tab, the details card). The tools give agents the whole picture.
- `main` is what people install, and pushing it publishes. Work on a branch.
- A spec goes in the pull request of the code it describes. No pull request holds only a spec.
- A change in behaviour gets another agent's review before it merges. Fix what a person or an agent would plausibly hit, or what crosses a security boundary; the rest is one line in your report. Weigh each finding before taking it: reviews lean to rare edges.
- Before "done", look at every surface you touched in a dev Matter, in every state, dark and light, narrow and wide. What a tool call leaves in a conversation is a surface: have an agent use the tools and read its whole reply.
- Agents and people do the same things. Every act on the work has a tool: one approval kind (a read, a write the mode governs, or one the person always answers on a card) and one object per tool, an `act` field choosing among acts of the same kind on it. A tool's answer names what acts on it next. No tool for what only arranges the person's view. Only approvals stay the person's.
  - `submit_pull_request_guide` is Code's own agents' alone (`ownAgents: true`): no other agent sees or calls it, and of Code's own only the guide writer's call is taken.
  - Merges refused, and why: the thread reads (`read_thread` and its `_comments`, `_conversation`, `_git`, `_history`) live in three services; the line tools (`comment_on_lines`, `reply_on_line`, `resolve_line`) need two allowed actions and one has a card; the beside-thread tools (`show_beside_thread`, `arrange_beside_thread`) differ in that one reaches outside Matter.
- Less machinery: the smallest change that makes the product true, also against a reviewer's fuller proposal. A rare edge gets a sentence, not code.
- A rebuild keeps what it had. Set the old tools and behaviours beside the new before calling it done, and name each one that would go.
- Versioned stored shapes. A shape that changes raises its version and brings each older one to it after a copy; a file from a newer version, or without one, is refused unchanged with a coded failure (the contract's A stored shape that changes, and A database of its own). The store is at format 1, and Code adds the empty table `subagent_copies` to a store without it (DESIGN.md, the store's format).
- No slop. Plain words, one idea per sentence, nothing said twice. An action is a plain verb and its object ("Generate name").
- The README is for someone choosing and using the quark; `AGENTS.md`, `DESIGN.md` and `docs/` are for building it. Tool descriptions, guidance and the skill change in the same commit as the behaviour.
- Never touch the person's own Matter, its home or any quark's data there. Stop only processes you started, by PID. Never print a secret.
- Say "done" or "confirmed" only for what you ran or traced, and say what you didn't run.

### Publishing

Matter's own marketplace (`MatterManipulation/quarks`) lists this repository. People install from `main`; `README.md` and any `screenshots/` make its page. Matter offers an update whenever `main` changes, whatever `version` says: raise the version in the push that publishes.
