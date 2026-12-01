// A pull request's review guide, one per pull request of a repository of
// Code's, with the head it was written at: written by `guides/kept.ts`
// alone, and gone with its repository. The guide is JSON, part of the
// store's format as the table is.
export const GUIDES_SQL = `
CREATE TABLE pull_request_guides (
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number > 0),
  -- The head the guide was written at, as the host reported it.
  head TEXT NOT NULL,
  guide TEXT NOT NULL,
  PRIMARY KEY (repository_id, number)
) STRICT;
`;
