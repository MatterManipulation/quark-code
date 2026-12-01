// A push's command as Code ran it, under the failure it ended in: Matter's
// command block, with Run in the thread's conversation's folder while a quark
// that runs shell code is on, and Copy always.
import type { ConversationAddress } from "@matter/sdk";
import { CommandBlock } from "@matter/ui";

export function GitCommand({
  command,
  owner,
}: {
  command: string;
  /** The thread's conversation; until Matter has it, the command alone. */
  owner: ConversationAddress | undefined;
}) {
  if (owner === undefined) return <pre className="code-git-output">{command}</pre>;
  return <CommandBlock language="shell" code={command} owner={owner} />;
}
