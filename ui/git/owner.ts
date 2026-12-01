// The thread's conversation as Matter names it, once Matter has it: what a
// command block runs in (its agent's folder) and whose it is.
import type { ConversationAddress } from "@matter/sdk";
import { useAgentConversation } from "@matter/ui";
import type { Thread } from "../../src/stored/threads.ts";

export const useConversationOf = (
  thread: Pick<Thread, "agentKey">,
): ConversationAddress | undefined => useAgentConversation(thread.agentKey).address;
