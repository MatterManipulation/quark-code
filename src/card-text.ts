// What one of Matter's cards holds at most, and lines packed into its
// details within it: a card shows all it is given, or Matter refuses it.

/** Rows, details items, and code points of one text. */
export const CARD_ROWS = 50;
export const CARD_ITEMS = 50;
export const CARD_TEXT = 8_000;

export const codePoints = (text: string) => [...text].length;

/** Lines in bodies of at most `CARD_TEXT` code points, each line whole. */
export const packedBodies = (lines: readonly string[]): readonly string[] => {
  const all: { text: string; length: number }[] = [];
  for (const line of lines) {
    const length = codePoints(line);
    const last = all.at(-1);
    if (last !== undefined && last.length + 1 + length <= CARD_TEXT)
      all[all.length - 1] = { text: `${last.text}\n${line}`, length: last.length + 1 + length };
    else all.push({ text: line, length });
  }
  return all.map(({ text }) => text);
};
