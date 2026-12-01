// What Code's search reads of conversations: each thread's messages and
// replies, as its agents' journals said them, indexed for words. Derived
// from the journals and read again from them; it goes with its thread.
export const SEARCH_SQL = `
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
`;
