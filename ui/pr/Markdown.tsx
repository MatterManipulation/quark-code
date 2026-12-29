// A pull request's Markdown as the PR tab draws it: the part of GitHub's
// flavour people write in descriptions and comments (headings, paragraphs,
// lists with task boxes, quotes, code, tables, emphasis, links). Matter's own
// `MarkdownText` isn't one this kit hands a quark, so Code draws this much
// itself. Everything is React's text: HTML in a body is never drawn as HTML
// (its comments go, its tags give way to their words), and a link opens in
// the person's browser only when it is http or https.
import { memo, type ReactNode, useCallback, useEffectEvent, useMemo } from "react";

type Block =
  | { readonly kind: "heading"; readonly level: number; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "quote"; readonly blocks: readonly Block[] }
  | { readonly kind: "rule" }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly Item[] }
  | {
      readonly kind: "table";
      readonly head: readonly string[];
      readonly rows: readonly string[][];
    };

interface Item {
  /** The task box and the body's line it is written on (-1 for one that
   * doesn't tick: in a quote), or none for a plain item. */
  readonly task: { readonly line: number; readonly checked: boolean } | null;
  readonly blocks: readonly Block[];
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
const FENCE = /^\s*(```|~~~)/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$|^\s*\|\s*:?-+:?\s*\|\s*$/;

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());

/** Blocks from lines, each line's place in the body beside it (`numbers`):
 * a task box knows the line it is written on, where it ticks (`counted`). */
const parse = (lines: readonly string[], numbers: readonly number[], counted: boolean): Block[] => {
  const blocks: Block[] = [];
  let at = 0;
  const paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
    paragraph.length = 0;
  };
  while (at < lines.length) {
    const line = lines[at] as string;
    if (line.trim() === "") {
      flush();
      at += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence !== null) {
      flush();
      const code: string[] = [];
      at += 1;
      while (at < lines.length && !(lines[at] as string).trim().startsWith(fence[1] as string))
        code.push(lines[at++] as string);
      at += 1;
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading !== null) {
      flush();
      blocks.push({
        kind: "heading",
        level: (heading[1] as string).length,
        text: heading[2] ?? "",
      });
      at += 1;
      continue;
    }
    if (RULE.test(line) && paragraph.length === 0) {
      blocks.push({ kind: "rule" });
      at += 1;
      continue;
    }
    if (line.trimStart().startsWith(">")) {
      flush();
      const quoted: string[] = [];
      const quotedAt: number[] = [];
      while (at < lines.length && (lines[at] as string).trimStart().startsWith(">")) {
        quotedAt.push(numbers[at] as number);
        quoted.push((lines[at++] as string).trimStart().replace(/^>\s?/, ""));
      }
      // Task boxes in a quote are words: they don't tick.
      blocks.push({ kind: "quote", blocks: parse(quoted, quotedAt, false) });
      continue;
    }
    if (line.includes("|") && TABLE_RULE.test(lines[at + 1] ?? "")) {
      flush();
      const head = cells(line);
      at += 2;
      const rows: string[][] = [];
      while (
        at < lines.length &&
        (lines[at] as string).includes("|") &&
        (lines[at] as string).trim() !== ""
      )
        rows.push(cells(lines[at++] as string));
      blocks.push({ kind: "table", head, rows });
      continue;
    }
    const item = LIST.exec(line);
    if (item !== null) {
      flush();
      const indent = (item[1] as string).length;
      const ordered = /\d/.test(item[2] as string);
      const items: Item[] = [];
      while (at < lines.length) {
        const current = LIST.exec(lines[at] as string);
        if (current === null || (current[1] as string).length !== indent) break;
        if (/\d/.test(current[2] as string) !== ordered) break;
        const own: string[] = [current[3] as string];
        const ownAt: number[] = [numbers[at] as number];
        at += 1;
        // What belongs to the item: lines indented past its marker, and blank lines between.
        while (at < lines.length) {
          const next = lines[at] as string;
          if (next.trim() === "") {
            if ((lines[at + 1] ?? "").search(/\S/) > indent) {
              own.push("");
              ownAt.push(numbers[at] as number);
              at += 1;
              continue;
            }
            break;
          }
          if (next.search(/\S/) <= indent) break;
          own.push(next);
          ownAt.push(numbers[at] as number);
          at += 1;
        }
        const task = TASK.exec(own[0] as string);
        const box =
          task === null
            ? null
            : { line: counted ? (ownAt[0] as number) : -1, checked: task[1] !== " " };
        const first = task === null ? (own[0] as string) : (task[2] as string);
        const rest = own.slice(1);
        const depth = Math.min(
          ...rest.filter((each) => each.trim() !== "").map((each) => each.search(/\S/)),
          99,
        );
        items.push({
          task: box,
          blocks: parse(
            [first, ...rest.map((each) => each.slice(Math.min(depth, each.search(/\S|$/))))],
            ownAt,
            counted,
          ),
        });
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }
    paragraph.push(line);
    at += 1;
  }
  flush();
  return blocks;
};

const SAFE_LINK = /^https?:\/\//i;

/** Inline Markdown: code, emphasis, strikethrough, links and bare addresses. */
const inline = (
  text: string,
  open: (url: string) => void,
  breaks: boolean,
  key = "i",
): ReactNode[] => {
  const out: ReactNode[] = [];
  const pattern =
    /(`+)([\s\S]*?)\1|!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\[((?:!\[[^\]]*\]\([^)]*\)|[^\]])+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<(https?:\/\/[^>\s]+)>|(https?:\/\/[^\s<)]+[^\s<).,;:!?'"])|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|~~([\s\S]+?)~~|(?<![\w*])\*(?!\s)([\s\S]+?)(?<!\s)\*(?!\*)|(?<![\w_])_(?!\s)([\s\S]+?)(?<!\s)_(?![\w_])|([\n\u2028])/g;
  let last = 0;
  let n = 0;
  const link = (label: ReactNode, url: string) =>
    SAFE_LINK.test(url) ? (
      <a
        key={`${key}${n++}`}
        href={url}
        onClick={(event) => {
          event.preventDefault();
          open(url);
        }}
      >
        {label}
      </a>
    ) : (
      <span key={`${key}${n++}`}>{label}</span>
    );
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) out.push(text.slice(last, index));
    last = index + match[0].length;
    if (match[1] !== undefined) out.push(<code key={`${key}${n++}`}>{match[2]}</code>);
    else if (match[4] !== undefined) out.push(link(match[3] || "Image", match[4]));
    else if (match[6] !== undefined) {
      // An image in a link is its name there: the link is to the page, not the picture.
      const label = (match[5] as string).replace(
        /!\[([^\]]*)\]\([^)]*\)/g,
        (_, name) => name || "Image",
      );
      out.push(link(inline(label, open, breaks, `${key}${n}l`), match[6]));
    } else if (match[7] !== undefined) out.push(link(match[7], match[7]));
    else if (match[8] !== undefined) out.push(link(match[8], match[8]));
    else if (match[9] !== undefined || match[10] !== undefined)
      out.push(
        <strong key={`${key}${n++}`}>
          {inline((match[9] ?? match[10]) as string, open, breaks, `${key}${n}b`)}
        </strong>,
      );
    else if (match[11] !== undefined)
      out.push(<del key={`${key}${n++}`}>{inline(match[11], open, breaks, `${key}${n}s`)}</del>);
    else if (match[12] !== undefined || match[13] !== undefined)
      out.push(
        <em key={`${key}${n++}`}>
          {inline((match[12] ?? match[13]) as string, open, breaks, `${key}${n}e`)}
        </em>,
      );
    else if (match[14] !== undefined) out.push(breaks ? <br key={`${key}${n++}`} /> : " ");
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
};

/** A line break the body wrote as HTML, kept within its line. */
const BREAK = "\u2028";

/** A body's words without its HTML, line for line as written: comments go
 * (their lines stay, empty), tags give way to what they hold, and inline code
 * keeps both. */
export const withoutHtml = (text: string) =>
  text.replace(
    /(`+)[^\n]*?\1|<!--[\s\S]*?-->|(<br\s*\/?>)|<\/?[a-z][\w-]*(?:\s[^<>\n]*)?\/?>/gi,
    (part, code, br) => (code ? part : br ? BREAK : part.replace(/[^\n]/g, "")),
  );

export const Markdown = memo(function Markdown({
  text,
  open,
  breaks,
  onTask,
}: {
  text: string;
  /** Opens a link in the person's browser. */
  open: (url: string) => void;
  /** A single line break is a break (GitHub's comments and descriptions), not a space. */
  breaks: boolean;
  /** Ticks or unticks the task box written on the body's `line`; none draws them still. */
  onTask?: ((line: number, checked: boolean) => void) | undefined;
}) {
  const openEvent = useEffectEvent(open);
  const stableOpen = useCallback((url: string) => openEvent(url), []);
  const taskEvent = useEffectEvent((line: number, checked: boolean) => onTask?.(line, checked));
  const stableTask = useCallback((line: number, checked: boolean) => taskEvent(line, checked), []);
  const hasTask = onTask !== undefined;
  const blocks = useMemo(() => {
    // Code blocks keep their HTML as written; elsewhere it gives way to its words.
    const parts = text
      .replace(/\r\n?/g, "\n")
      .split(/(^\s*(?:```|~~~)[\s\S]*?^\s*(?:```|~~~)\s*$)/m);
    const cleaned = parts
      .map((part, index) => (index % 2 === 1 ? part : withoutHtml(part)))
      .join("");
    const lines = cleaned.split("\n");
    return parse(
      lines,
      lines.map((_, line) => line),
      true,
    );
  }, [text]);
  const rendered = useMemo(() => {
    const draw = (all: readonly Block[], prefix: string): ReactNode[] =>
      all.map((block, index) => {
        const key = `${prefix}${index}`;
        switch (block.kind) {
          case "heading": {
            const Tag = `h${Math.min(block.level + 2, 6)}` as "h3";
            return <Tag key={key}>{inline(block.text, stableOpen, false, key)}</Tag>;
          }
          case "paragraph":
            return <p key={key}>{inline(block.text, stableOpen, breaks, key)}</p>;
          case "code":
            return (
              <pre key={key}>
                <code>{block.text}</code>
              </pre>
            );
          case "quote":
            return <blockquote key={key}>{draw(block.blocks, `${key}q`)}</blockquote>;
          case "rule":
            return <hr key={key} />;
          case "table":
            return (
              <div key={key} className="code-md-table">
                <table>
                  <thead>
                    <tr>
                      {block.head.map((cell, column) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: a table's cells are its columns.
                        <th key={column}>{inline(cell, stableOpen, false, `${key}h${column}`)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, line) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: a table's rows hold no state.
                      <tr key={line}>
                        {row.map((cell, column) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: a table's cells are its columns.
                          <td key={column}>
                            {inline(cell, stableOpen, false, `${key}c${line}.${column}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "list": {
            const Tag = block.ordered ? "ol" : "ul";
            return (
              <Tag
                key={key}
                data-tasks={block.items.some((item) => item.task !== null) || undefined}
              >
                {block.items.map((item, at) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a list's items are its places.
                  <li key={at} data-task={item.task !== null || undefined}>
                    {item.task !== null && (
                      <input
                        type="checkbox"
                        className="matter-checkbox"
                        checked={item.task.checked}
                        disabled={!hasTask || item.task.line < 0}
                        aria-label={item.task.checked ? "Done" : "To do"}
                        onChange={(event) => {
                          if (item.task !== null && item.task.line >= 0)
                            stableTask(item.task.line, event.target.checked);
                        }}
                      />
                    )}
                    {draw(item.blocks, `${key}.${at}.`)}
                  </li>
                ))}
              </Tag>
            );
          }
        }
        return null;
      });
    return draw(blocks, "b");
  }, [blocks, breaks, hasTask, stableOpen, stableTask]);
  return <div className="code-md">{rendered}</div>;
});
