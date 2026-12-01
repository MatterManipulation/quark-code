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
