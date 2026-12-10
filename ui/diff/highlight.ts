// Syntax colours for one line, as much as reading a diff needs: keywords,
// strings, numbers, comments, types, function names and tags, by the file's
// extension. Each line is read alone, as a diff shows lines out of their file.

export type TokenKind =
  | "keyword"
  | "string"
  | "number"
  | "comment"
  | "type"
  | "function"
  | "tag"
  | "plain";
export interface Token {
  text: string;
  kind: TokenKind;
}

interface Language {
  keywords: ReadonlySet<string>;
  lineComments: readonly string[];
  /** Its block comment; a line that starts with `*` continues one. */
  block?: readonly [string, string];
  quotes: string;
  /** `<Name` and `</name` are tags (JSX, HTML). */
  tags?: boolean;
  /** Keywords match whatever their case (SQL). */
  anyCase?: boolean;
}

const words = (text: string) => new Set(text.split(/\s+/).filter(Boolean));
const JS = words(`
  abstract as async await break case catch class const continue debugger declare default delete do
  else enum export extends false finally for from function get if implements import in infer
  instanceof interface is keyof let new null of private protected public readonly return satisfies
  set static super switch this throw true try type typeof undefined unique var void while with yield`);
const C_LIKE = words(`
  abstract auto bool boolean break byte case catch char class const continue default do double else
  enum extends false final finally float for fun func goto if implements import in int interface
  internal is let long namespace new nil null object open override package private protected public
  return self short static struct super switch this throw throws true try typealias using val var
  void volatile when while`);
const GO = words(`
  break case chan const continue default defer else fallthrough false for func go goto if import
  interface map nil package range return select struct switch true type var`);
const RUST = words(`
  as async await break const continue crate dyn else enum extern false fn for if impl in let loop
  match mod move mut pub ref return self Self static struct super trait true type unsafe use where
  while`);
const PYTHON = words(`
  and as assert async await break class continue def del elif else except False finally for from
  global if import in is lambda None nonlocal not or pass raise return True try while with yield`);
const RUBY = words(`
  alias and begin break case class def defined do else elsif end ensure false for if in module next
  nil not or redo rescue retry return self super then true undef unless until when while yield`);
const SHELL = words(`
  case do done elif else esac export fi for function if in local return then until while`);
const DATA = words("true false null yes no on off");
const SQL = words(`
  add all alter and as asc begin by case check commit constraint create default delete desc distinct
  drop else end exists foreign from group having if in index inner insert into is join key left like
  limit not null on or order outer primary references returning right rollback select set table then
  transaction union unique update values view when where with`);
const NONE: ReadonlySet<string> = new Set();

const js: Language = { keywords: JS, lineComments: ["//"], block: ["/*", "*/"], quotes: "\"'`" };
const LANGUAGES: Record<string, Language> = {
  ts: js,
  mts: js,
  cts: js,
  js,
  mjs: js,
  cjs: js,
  tsx: { ...js, tags: true },
  jsx: { ...js, tags: true },
  json: { keywords: DATA, lineComments: ["//"], quotes: '"' },
  jsonc: { keywords: DATA, lineComments: ["//"], block: ["/*", "*/"], quotes: '"' },
  go: { keywords: GO, lineComments: ["//"], block: ["/*", "*/"], quotes: "\"'`" },
  rs: { keywords: RUST, lineComments: ["//"], block: ["/*", "*/"], quotes: '"' },
  py: { keywords: PYTHON, lineComments: ["#"], quotes: "\"'" },
  rb: { keywords: RUBY, lineComments: ["#"], quotes: "\"'" },
  sh: { keywords: SHELL, lineComments: ["#"], quotes: "\"'" },
  bash: { keywords: SHELL, lineComments: ["#"], quotes: "\"'" },
  zsh: { keywords: SHELL, lineComments: ["#"], quotes: "\"'" },
  yaml: { keywords: DATA, lineComments: ["#"], quotes: "\"'" },
  yml: { keywords: DATA, lineComments: ["#"], quotes: "\"'" },
  toml: { keywords: DATA, lineComments: ["#"], quotes: "\"'" },
  css: { keywords: NONE, lineComments: [], block: ["/*", "*/"], quotes: "\"'" },
  scss: { keywords: NONE, lineComments: ["//"], block: ["/*", "*/"], quotes: "\"'" },
  sql: { keywords: SQL, lineComments: ["--"], block: ["/*", "*/"], quotes: "'", anyCase: true },
  html: { keywords: NONE, lineComments: [], block: ["<!--", "-->"], quotes: "\"'", tags: true },
  xml: { keywords: NONE, lineComments: [], block: ["<!--", "-->"], quotes: "\"'", tags: true },
  svg: { keywords: NONE, lineComments: [], block: ["<!--", "-->"], quotes: "\"'", tags: true },
};
for (const extension of ["java", "kt", "kts", "swift", "c", "h", "cc", "cpp", "hpp", "cs", "m"])
  LANGUAGES[extension] = {
    keywords: C_LIKE,
    lineComments: ["//"],
    block: ["/*", "*/"],
    quotes: "\"'",
  };

/** The language a path's extension names, or none (Markdown, text, the unknown). */
export function languageOf(path: string): Language | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (name === "Dockerfile" || name === "Makefile") return LANGUAGES.sh;
  return dot > 0 ? LANGUAGES[name.slice(dot + 1).toLowerCase()] : undefined;
}

const NUMBER = /(?:0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
const IDENTIFIER = /[A-Za-z_$][\w$]*/y;
const TAG = /<\/?[A-Za-z][\w.:-]*/y;

const isWordChar = (code: number) =>
  (code >= 48 && code <= 57) ||
  (code >= 65 && code <= 90) ||
  (code >= 97 && code <= 122) ||
  code === 95 ||
  code === 36;

function nextNonSpace(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12) {
      i += 1;
    } else if (code >= 0xa0 && /\s/.test(text[i] as string)) {
      i += 1;
    } else {
      break;
    }
  }
  return i;
}

/** A line's tokens; without a language, the line as one plain token. */
export function highlight(text: string, language: Language | undefined): Token[] {
  if (!language) return text ? [{ text, kind: "plain" }] : [];
  const tokens: Token[] = [];
  const push = (part: string, kind: TokenKind) => {
    if (!part) return;
    const last = tokens.at(-1);
    if (last?.kind === kind) last.text += part;
    else tokens.push({ text: part, kind });
  };
  let at = 0;
  const { block, lineComments, quotes, tags, keywords, anyCase } = language;
  // A line inside a block comment, as its `*` says.
  if (block?.[0] === "/*" && /^\s*\*/.test(text)) {
    const end = text.indexOf("*/");
    at = end < 0 ? text.length : end + 2;
    push(text.slice(0, at), "comment");
  }
  while (at < text.length) {
    let lineComment = false;
    for (let i = 0; i < lineComments.length; i += 1) {
      if (text.startsWith(lineComments[i] as string, at)) {
        lineComment = true;
        break;
      }
    }
    if (lineComment) {
      push(text.slice(at), "comment");
      break;
    }
    if (block && text.startsWith(block[0], at)) {
      const end = text.indexOf(block[1], at + block[0].length);
      const stop = end < 0 ? text.length : end + block[1].length;
      push(text.slice(at, stop), "comment");
      at = stop;
      continue;
    }
    const char = text[at] as string;
    if (quotes.includes(char)) {
      let end = at + 1;
      while (end < text.length && text[end] !== char) end += text[end] === "\\" ? 2 : 1;
      end = Math.min(end + 1, text.length);
      push(text.slice(at, end), "string");
      at = end;
      continue;
    }
    const hasWordPrev = at > 0 && isWordChar(text.charCodeAt(at - 1));
    if (!hasWordPrev) {
      NUMBER.lastIndex = at;
      const number = NUMBER.exec(text);
      if (number) {
        push(number[0], "number");
        at += number[0].length;
        continue;
      }
    }
    if (tags) {
      TAG.lastIndex = at;
      const tag = TAG.exec(text);
      if (tag) {
        push(tag[0], "tag");
        at += tag[0].length;
        continue;
      }
    }
    IDENTIFIER.lastIndex = at;
    const identifier = IDENTIFIER.exec(text);
    if (identifier) {
      const word = identifier[0];
      const nextAt = nextNonSpace(text, at + word.length);
      const keyword = keywords.has(anyCase ? word.toLowerCase() : word);
      const firstCode = word.charCodeAt(0);
      push(
        word,
        keyword
          ? "keyword"
          : text.charCodeAt(nextAt) === 40
            ? "function"
            : firstCode >= 65 && firstCode <= 90
              ? "type"
              : "plain",
      );
      at += word.length;
      continue;
    }
    push(char, "plain");
    at += 1;
  }
  return tokens;
}
