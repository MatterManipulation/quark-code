// Paths as a card names them: each quoted as JSON writes a string, so a name
// holding a line break, a quote or ", and 3 more" can't pass for the card's
// own words; past the first few, how many more.

/** Paths a card names before it says how many more. */
export const PATHS_NAMED = 8;

export const pathsNamed = (paths: readonly string[], named = PATHS_NAMED): string => {
  const shown = paths.slice(0, named).map((path) => JSON.stringify(path));
  const more = paths.length - named;
  return more > 0 ? `${shown.join(", ")}, and ${more} more` : shown.join(", ");
};
