// What one of Matter's cards holds at most, and lines packed into its
// details within it: a card shows all it is given, or Matter refuses it.

/** Rows, details items, and code points of one text. */
export const CARD_ROWS = 50;
export const CARD_ITEMS = 50;
export const CARD_TEXT = 8_000;

export const codePoints = (text: string) => [...text].length;

/** Lines in bodies of at most `CARD_TEXT` code points, each line whole, with
 * how many lines each body holds. */
export const packed = (
  lines: readonly string[],
): readonly { readonly text: string; readonly lines: number }[] => {
  const all: { text: string; length: number; lines: number }[] = [];
  for (const line of lines) {
    const length = codePoints(line);
    const last = all.at(-1);
    if (last !== undefined && last.length + 1 + length <= CARD_TEXT)
      all[all.length - 1] = {
        text: `${last.text}\n${line}`,
        length: last.length + 1 + length,
        lines: last.lines + 1,
      };
    else all.push({ text: line, length, lines: 1 });
  }
  return all;
};

export const packedBodies = (lines: readonly string[]): readonly string[] =>
  packed(lines).map(({ text }) => text);

/** `text` as it is, in at most `most` bodies of at most `CARD_TEXT`, each cut
 * after a line's end where it has one, never inside a character. */
export const textBodies = (text: string, most: number): readonly string[] => {
  const bodies: string[] = [];
  let at = 0;
  while (bodies.length < most && (at < text.length || bodies.length === 0)) {
    let end = Math.min(at + CARD_TEXT, text.length);
    if (end < text.length) {
      const line = text.lastIndexOf("\n", end - 1) + 1;
      if (line > at) end = line;
      else if (/[\ud800-\udbff]/.test(text.charAt(end - 1))) end -= 1;
    }
    bodies.push(text.slice(at, end));
    at = end;
  }
  return bodies;
};
