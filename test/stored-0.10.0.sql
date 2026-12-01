CREATE TABLE repositories (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  -- NULL for a repository made here, which has no remote.
  source TEXT,
  trust TEXT NOT NULL CHECK (trust IN ('untrusted', 'repository', 'commands')),
  commands_hash TEXT,
  -- The digests of the clone's own Git settings the person trusted, as a JSON array.
  trusted_settings TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(trusted_settings)),
  CHECK ((trust = 'commands') = (commands_hash IS NOT NULL))
) STRICT;
CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  host TEXT NOT NULL UNIQUE CHECK (host IN ('github.com', 'bitbucket.org')),
  credential TEXT NOT NULL CHECK (credential IN ('gh', 'token')),
  -- Bitbucket's Atlassian account, exactly when the host is Bitbucket.
  email TEXT,
  -- An Account, as JSON.
  account TEXT NOT NULL CHECK (json_valid(account)),
  CHECK (host = 'github.com' OR credential = 'token'),
  CHECK ((host = 'bitbucket.org') = (email IS NOT NULL))
) STRICT;
CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  agent_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  place TEXT NOT NULL CHECK (place IN ('pinned', 'active', 'snoozed', 'settled')),
  snoozed_until INTEGER,
  -- When it was snoozed: a need older than this doesn't wake it (T3's rule).
  snoozed_at INTEGER,
  settled_at INTEGER,
  settled_reason TEXT CHECK (settled_reason IN ('merged', 'idle', 'byHand')),
  position REAL NOT NULL,
  -- When something last happened in it: made, a turn began or ended, a Git
  -- act, moved back from Settled. Seven days past it, it settles, idle.
  active_at INTEGER NOT NULL,
  CHECK ((place = 'snoozed') = (snoozed_until IS NOT NULL)),
  CHECK ((place = 'snoozed') = (snoozed_at IS NOT NULL)),
  CHECK ((place = 'settled') = (settled_at IS NOT NULL)),
  CHECK ((place = 'settled') = (settled_reason IS NOT NULL))
) STRICT;
CREATE TABLE thread_repositories (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id),
  -- Its worktree's folder in the thread's: named after the repository when
  -- it joined (`threads/worktree-folder.ts`), one name once in a thread,
  -- whatever its case, as a Mac's or a Windows disk sees it.
  folder TEXT NOT NULL COLLATE NOCASE,
  worktree TEXT NOT NULL CHECK (worktree IN ('planned', 'present', 'removed')),
  branch TEXT,
  base TEXT,
  -- The branch on origin its worktree starts from; NULL: the default branch.
  start_branch TEXT,
  settling TEXT CHECK (worktree = 'present' AND settling IN ('pending', 'kept') OR settling IS NULL),
  port INTEGER UNIQUE CHECK (port BETWEEN 4100 AND 4999),
  CHECK ((worktree = 'planned') = (branch IS NULL)),
  CHECK ((branch IS NULL) = (base IS NULL)),
  CHECK ((worktree = 'present') = (port IS NOT NULL)),
  UNIQUE (thread_id, repository_id),
  UNIQUE (thread_id, folder),
  UNIQUE (id, thread_id)
) STRICT;
-- How a worktree's last setup ended (a SetupEnded, as JSON): never one under way.
CREATE TABLE setups (
  thread_repository_id TEXT PRIMARY KEY REFERENCES thread_repositories(id) ON DELETE CASCADE,
  ended TEXT NOT NULL CHECK (json_valid(ended))
) STRICT;
-- A thread's agents before Edit from here moved it to a new one: kept for as
-- long as the thread, so its earlier conversations go with it.
CREATE TABLE earlier_agents (
  agent_key TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  replaced_at INTEGER NOT NULL
) STRICT;
-- A thread's first message that hasn't reached its agent, written with the thread.
CREATE TABLE sends (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  -- A FirstMessage (Matter's PersonMessage), as JSON.
  message TEXT NOT NULL CHECK (json_valid(message)),
  -- Why it wasn't taken (a Failure, as JSON); NULL while it waits for its worktree.
  failure TEXT CHECK (failure IS NULL OR json_valid(failure))
) STRICT;
CREATE TABLE pull_requests (
  thread_repository_id TEXT PRIMARY KEY REFERENCES thread_repositories(id) ON DELETE CASCADE,
  host TEXT NOT NULL CHECK (host IN ('github.com', 'bitbucket.org')),
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number > 0),
  branch TEXT NOT NULL,
  -- When its host said it merged, in epoch milliseconds; NULL until then.
  merged_at INTEGER,
  summary TEXT
) STRICT;
-- Viewed marks Code keeps where the host keeps none (Bitbucket), each a
-- viewer's on one pull request's file, gone with its repository.
CREATE TABLE pr_viewed (
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number > 0),
  viewer TEXT NOT NULL,
  path TEXT NOT NULL,
  -- The file's revision when it was ticked; NULL where nothing named one.
  revision TEXT,
  PRIMARY KEY (repository_id, number, viewer, path)
) STRICT;
CREATE TABLE missed_points (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  edge TEXT NOT NULL CHECK (edge IN ('start', 'end')),
  -- Why (a Failure, as JSON).
  failure TEXT NOT NULL CHECK (json_valid(failure))
) STRICT;
CREATE INDEX missed_points_by_thread ON missed_points (thread_id, at);
-- A file marked Viewed, one mark a file: for the pair of sides it had then.
-- Written by `review/viewed.ts` alone.
CREATE TABLE viewed (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL,
  path TEXT NOT NULL,
  pair TEXT NOT NULL,
  PRIMARY KEY (thread_id, repository_id, path)
) STRICT;
-- The point the person last marked reviewed, one a thread: Since your review
-- compares it with the latest. Written by `review/since.ts` alone.
-- A conversation on lines of a diff, and its messages in order. Written by
-- `review/lines.ts` alone.
CREATE TABLE line_threads (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL,
  path TEXT NOT NULL,
  pair TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('old', 'new')),
  from_line INTEGER NOT NULL CHECK (from_line >= 1),
  to_line INTEGER NOT NULL CHECK (to_line >= from_line),
  quoted TEXT NOT NULL,
  at INTEGER NOT NULL,
  -- When the person resolved it; NULL while it is open.
  resolved_at INTEGER
) STRICT;
CREATE INDEX line_threads_by_thread ON line_threads (thread_id, at);
CREATE TABLE line_messages (
  line_thread_id TEXT NOT NULL REFERENCES line_threads(id) ON DELETE CASCADE,
  n INTEGER NOT NULL CHECK (n >= 1),
  -- The person's message id, or the agent's tool call: the same again is kept once.
  id TEXT NOT NULL,
  author TEXT NOT NULL CHECK (author IN ('person', 'agent', 'caller')),
  -- Another agent, as Matter stamped it (a Caller, as JSON); only for 'caller'.
  caller TEXT CHECK (json_valid(caller)),
  text TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (line_thread_id, n),
  UNIQUE (line_thread_id, id),
  CHECK ((author = 'caller') = (caller IS NOT NULL))
) STRICT;
CREATE TABLE reviewed (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  point INTEGER NOT NULL CHECK (point >= 1),
  at INTEGER NOT NULL
) STRICT;
CREATE TABLE watches (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  -- Its Watch, on or paused, as `WatchState` encodes it (JSON).
  state TEXT NOT NULL
) STRICT;
CREATE TABLE chosen_repositories (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  -- One of the thread's own memberships: Code checks it when it writes it.
  thread_repository_id TEXT NOT NULL REFERENCES thread_repositories(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE lines (
  id INTEGER PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  agent_key TEXT NOT NULL,
  -- The journal entry it is, by its id there: indexed once.
  entry TEXT NOT NULL,
  at INTEGER NOT NULL,
  text TEXT NOT NULL,
  UNIQUE (agent_key, entry)
) STRICT;
CREATE VIRTUAL TABLE line_search USING fts5(text, content=lines, content_rowid=id, tokenize='unicode61');
CREATE TRIGGER line_added AFTER INSERT ON lines BEGIN
  INSERT INTO line_search(rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER line_gone AFTER DELETE ON lines BEGIN
  INSERT INTO line_search(line_search, rowid, text) VALUES ('delete', old.id, old.text);
END;
CREATE TABLE thread_terminals (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  open INTEGER NOT NULL CHECK (open IN (0, 1)),
  height INTEGER NOT NULL CHECK (height BETWEEN 180 AND 2000),
  -- The worktree the kept terminal was opened in, written with terminal_id;
  -- NULL when its worktree was removed, or for a scratch thread.
  thread_repository_id TEXT REFERENCES thread_repositories(id) ON DELETE SET NULL,
  -- Terminal's id for the drawer's terminal, as its open answered it.
  terminal_id TEXT CHECK (terminal_id IS NULL OR length(terminal_id) BETWEEN 1 AND 512)
) STRICT;
CREATE TABLE thread_holds (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  -- The item's key (heldKey): one row an item a thread holds.
  gluon_key TEXT NOT NULL CHECK (length(gluon_key) BETWEEN 1 AND 2048),
  -- The item as JSON: Matter's reference as it was received, or a video's path.
  gluon TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (thread_id, gluon_key)
) STRICT;
CREATE TABLE pull_request_guides (
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number > 0),
  -- The head the guide was written at, as the host reported it.
  head TEXT NOT NULL,
  guide TEXT NOT NULL,
  PRIMARY KEY (repository_id, number)
) STRICT;
