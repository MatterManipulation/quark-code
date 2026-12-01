// The ids of what Code stores. Each is a letter for its kind and eleven
// lowercase letters and digits: twelve characters, which is what its folder
// is named (`paths.ts`). The letter makes each kind a type of its own, so a
// thread's id is never passed where a membership's goes; nothing reads it to
// tell kinds apart. No Node here: the window reads these too.
import * as Schema from "effect/Schema";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const RANDOM_LENGTH = 11;

const kind = <Letter extends string>(letter: Letter) =>
  Schema.TemplateLiteral([letter, Schema.String]).check(
    Schema.isPattern(new RegExp(`^${letter}[a-z0-9]{${RANDOM_LENGTH}}$`)),
  );

const fresh = <Letter extends string>(letter: Letter): `${Letter}${string}` => {
  const bytes = crypto.getRandomValues(new Uint8Array(RANDOM_LENGTH));
  return `${letter}${Array.from(bytes, (byte) => ALPHABET[byte % ALPHABET.length]).join("")}`;
};

export const RepositoryId = kind("r");
export type RepositoryId = typeof RepositoryId.Type;
export const newRepositoryId = (): RepositoryId => fresh("r");

export const ConnectionId = kind("c");
export type ConnectionId = typeof ConnectionId.Type;
export const newConnectionId = (): ConnectionId => fresh("c");

export const ThreadId = kind("t");
export type ThreadId = typeof ThreadId.Type;
export const newThreadId = (): ThreadId => fresh("t");

/** A conversation the person started on lines of a diff in a thread. */
export const LineThreadId = kind("l");
export type LineThreadId = typeof LineThreadId.Type;
export const newLineThreadId = (): LineThreadId => fresh("l");

/** A thread's membership in one repository: its worktree's own id. */
export const MembershipId = kind("m");
export type MembershipId = typeof MembershipId.Type;
export const newMembershipId = (): MembershipId => fresh("m");

/** A subagent's own copy: its worktrees' folder, `s/<copy>`. */
export const CopyId = kind("s");
export type CopyId = typeof CopyId.Type;
export const newCopyId = (): CopyId => fresh("s");
