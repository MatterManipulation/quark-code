// A clone's own Git settings are whoever's can write its folder, and an
// agent working in one of its worktrees can. Git has dozens of settings that
// start a program (a filter, a helper, a transport's command, an alternate
// refs command, a promisor remote's upload-pack) and gains more, so a list
// of those is never whole, and one missed is a program run as the person.
// The rule is the other way round: Code's Git works in a clone only while
// its own configuration holds nothing but what `git clone` and `git init`
// write there, or exactly the settings the person was shown and trusted.
// The person's own settings (global, system) are theirs.
import { createHash } from "node:crypto";
import { withoutUserinfo } from "../userinfo.ts";

/** How Git lists the settings a command in a folder would read, each with
 * where it comes from. It reads configuration files and nothing else: no
 * object, no index, no program. */
export const LIST_SETTINGS = ["config", "--includes", "--show-scope", "--list", "-z"] as const;

/** The one fetch rule `git clone` writes. */
const CLONED_FETCH = "+refs/heads/*:refs/remotes/origin/*";

/** Settings Git writes into a new clone, or that name the person, whatever
 * their value: none can start a program or move a fetch. */
const HARMLESS =
  /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks)|user\.(?:name|email)|lfs\.repositoryformatversion)$/;

const ORIGIN = "remote.origin.url";

/** The ways Git checks a submodule out that name no program. */
const UPDATES = new Set(["checkout", "rebase", "merge", "none"]);

/**
 * Whether a submodule setting is one `git submodule update --init` writes
 * into the clone (Code's own `submodules` step, `code.json`), none of which
 * can start a program: `active` is only yes; `url` is where the submodule is
 * fetched from, through Git's own transports alone (a remote helper,
 * `<name>::`, runs a program, and a value like an option isn't an address),
 * and Git applies its protocol rules for submodules to it; `update` is how it
 * is checked out, and Git never copies the `!command` form from
 * `.gitmodules`, so only its four named ways are plain. Anything else under
 * those keys is the clone's own, asked about like any setting.
 */
const isSubmodules = (key: string, value: string | undefined): boolean => {
  if (value === undefined) return false;
  if (key.endsWith(".active")) return value === "true";
  if (key.endsWith(".url")) return !value.includes("::") && !value.startsWith("-");
  return UPDATES.has(value);
};

/** Whether a setting is as Git itself wrote it into the clone: by its value
 * too, since the address and the fetch rule decide what a fetch brings and
 * which refs it overwrites. */
const isPlain = (
  key: string,
  value: string | undefined,
  madeFrom: (address: string) => boolean,
): boolean => {
  if (key === ORIGIN) return value !== undefined && madeFrom(value);
  if (key === "remote.origin.fetch") return value === CLONED_FETCH;
  if (/^branch\..+\.remote$/.test(key)) return value === "origin";
  if (/^branch\..+\.merge$/.test(key)) return value?.startsWith("refs/heads/") === true;
  if (/^submodule\..+\.(?:active|url|update)$/.test(key)) return isSubmodules(key, value);
  return HARMLESS.test(key);
};

/** One setting of a clone's own beyond the plain ones. */
export interface OwnSetting {
  /** Its name, as every failure, card and log shows it: no URL in it keeps
   * its userinfo (`url.https://user:secret@host/.insteadof`). */
  readonly key: string;
  /** As the person is shown it: its name, then its value quoted, so a value
   * that holds a line break or an `=` never reads as a second setting.
   * A bare name, which Git reads as `true`, has none. Bytes that aren't
   * text are written out (`\x80`), so two different values never look alike.
   * No URL in either keeps its userinfo. */
  readonly shown: string;
  /** What its trust is kept by: the bytes Git listed for it, name and
   * value, and nothing else. */
  readonly digest: string;
}

const LF = 0x0a;
const loose = new TextDecoder();
/** Text only when the bytes are text, and all of it: a byte order mark at
 * the front stays (`ignoreBOM` keeps it), or a value with one would read,
 * and be judged plain, as the value without. */
const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export const textOf = (bytes: Uint8Array): string | undefined => {
  try {
    return strict.decode(bytes);
  } catch {
    return undefined;
  }
};

/** Bytes that aren't text, quoted: the printable ones as they are, each
 * other as `\xNN`. No quoted text reads the same: there a backslash is doubled. */
const quotedBytes = (bytes: Uint8Array): string =>
  `"${[...bytes]
    .map((byte) =>
      byte >= 0x20 && byte < 0x7f && byte !== 0x22 && byte !== 0x5c
        ? String.fromCharCode(byte)
        : `\\x${byte.toString(16).padStart(2, "0")}`,
    )
    .join("")}"`;

export interface ParsedOwnEntry {
  readonly entry: Uint8Array;
  readonly key: string;
  readonly value: Uint8Array | undefined;
}

/** The clone's own settings in `LIST_SETTINGS`' output, as bytes: where a
 * setting comes from, then its name, and its value after the first line
 * break (a name holds none); a name alone is a bare `true`. */
export const parseOwn = (listing: Uint8Array): readonly ParsedOwnEntry[] => {
  const own: ParsedOwnEntry[] = [];
  let scope: string | undefined;
  for (let from = 0; from < listing.length; ) {
    const end = listing.indexOf(0, from);
    const part = listing.subarray(from, end === -1 ? listing.length : end);
    from = end === -1 ? listing.length : end + 1;
    if (scope === undefined) {
      scope = loose.decode(part);
      continue;
    }
    if (scope === "local" || scope === "worktree") {
      const cut = part.indexOf(LF);
      own.push({
        entry: part,
        // A name Git lists is text; one that isn't is never a plain one.
        key: textOf(cut === -1 ? part : part.subarray(0, cut)) ?? quotedBytes(part),
        value: cut === -1 ? undefined : part.subarray(cut + 1),
      });
    }
    scope = undefined;
  }
  return own;
};

/** The addresses the clone says its origin has, from already-parsed own entries. */
export const originsFrom = (entries: readonly ParsedOwnEntry[]): string[] =>
  entries.flatMap(({ key, value }) => {
    const address = key === ORIGIN && value !== undefined ? textOf(value) : undefined;
    return address === undefined ? [] : [address];
  });

/** The addresses the clone says its origin has. */
export const originsIn = (listing: Uint8Array): string[] => originsFrom(parseOwn(listing));

/** The settings beyond the plain ones from already-parsed own entries. */
export const ownSettingsFrom = (
  entries: readonly ParsedOwnEntry[],
  madeFrom: (address: string) => boolean,
): readonly OwnSetting[] => {
  const own = new Map<string, OwnSetting>();
  for (const { entry, key, value } of entries) {
    const text = value === undefined ? undefined : textOf(value);
    // A value that isn't text is never a plain one.
    if ((value === undefined || text !== undefined) && isPlain(key, text, madeFrom)) continue;
    const digest = createHash("sha256").update(entry).digest("hex");
    own.set(digest, {
      key: withoutUserinfo(key),
      shown: withoutUserinfo(
        value === undefined
          ? key
          : `${key}=${text === undefined ? quotedBytes(value) : JSON.stringify(text)}`,
      ),
      digest,
    });
  }
  return [...own.values()];
};

/** The settings beyond the plain ones in `LIST_SETTINGS`' output, in Git's
 * order, each name with each value once; `madeFrom` says whether the clone
 * was made from an address. Every value a name has is here, so each is
 * trusted or not on its own: which of them Git lets win is not kept. */
export const ownSettings = (
  listing: Uint8Array,
  madeFrom: (address: string) => boolean,
): readonly OwnSetting[] => ownSettingsFrom(parseOwn(listing), madeFrom);

/** The names of settings, each once, in order. */
export const namesOf = (settings: readonly OwnSetting[]): string[] =>
  [...new Set(settings.map((each) => each.key))].sort();

/** The keys of the settings and hooks that are new, gone or changed between
 * two reads of a clone's own (`Git.settings`), each once, in order: what an
 * act that read them before it ran says changed while it ran. */
export const changedKeys = (
  before: readonly OwnSetting[],
  after: readonly OwnSetting[],
): string[] => {
  const was = new Set(before.map((each) => each.digest));
  const now = new Set(after.map((each) => each.digest));
  const keys = [
    ...before.filter((each) => !now.has(each.digest)),
    ...after.filter((each) => !was.has(each.digest)),
  ].map((each) => each.key);
  return [...new Set(keys)].sort();
};
