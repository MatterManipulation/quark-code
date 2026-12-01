// A command Code ran, as the person types it in their shell: each word read
// back whole, so a failed commit's or push's command can be run again as it
// was, a URL's userinfo removed. One function for both; the window imports
// this file: no Node here.
import { withoutUserinfo } from "./userinfo.ts";

/** The shell a terminal on the person's computer reads commands in. */
export type PersonShell = "posix" | "windows";

/** Words a POSIX shell reads as they are. */
const PLAIN = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** A word as a POSIX shell reads it whole: as it is when nothing in it is
 * special, else in single quotes, each quote in it closed and reopened. */
const posixWord = (word: string) =>
  PLAIN.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

/** A word as PowerShell reads it whole: single quotes, each quote doubled. */
const powerShellWord = (word: string) => `'${word.replaceAll("'", "''")}'`;

/**
 * `argv` as a line `shell` reads back word for word, the program first and
 * no URL's userinfo (`withoutUserinfo`); none on Windows for a word holding a
 * double quote, which Windows PowerShell 5.1 doesn't pass whole to a program.
 */
export function commandLine(shell: PersonShell, argv: readonly string[]): string | null {
  const [program = "", ...words] = argv.map(withoutUserinfo);
  if (shell === "posix") return [program, ...words].map(posixWord).join(" ");
  if (words.some((word) => word.includes('"'))) return null;
  return [program, ...words.map(powerShellWord)].join(" ");
}

/** The shell of the computer `platform` names. */
export const shellOf = (platform: string): PersonShell =>
  platform === "win32" ? "windows" : "posix";
