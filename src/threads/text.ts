// Bound one piece of text for an agent's JSON answer, by the bytes it takes
// there (a control character escapes to six), without splitting a code point.
const jsonBytes = (point: string) => Buffer.byteLength(JSON.stringify(point)) - 2;

export const boundedText = (value: string, bytes: number, from: "start" | "end" = "start") => {
  let text = "";
  let used = 0;
  const points = from === "start" ? value : [...value].reverse();
  for (const point of points) {
    const size = jsonBytes(point);
    if (used + size > bytes) break;
    text = from === "start" ? text + point : point + text;
    used += size;
  }
  return { text, truncated: text.length < value.length };
};

/** The end of `text` in at most `max` code points, one cut beginning with an ellipsis. */
export const endOf = (text: string, max: number) => {
  const points = [...text.trim()];
  return points.length <= max
    ? text.trim()
    : `…${points
        .slice(1 - max)
        .join("")
        .trimStart()}`;
};

/** `text` in at most `max` code points, a cut one ending in an ellipsis. */
export const cutTo = (text: string, max: number) => {
  const points = [...text];
  return points.length <= max
    ? text
    : `${points
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
};
