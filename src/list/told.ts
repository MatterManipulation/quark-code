// What an agent's send_to_thread tells the thread's agent: its words, and
// each file or image it named as a path the receiving agent reads itself,
// under its own access. Code reads none of them. No Node here.
import type { CallAgent } from "@matter/sdk";
import type { QuarkAgentMessage } from "@matter/sdk/backend";

/** The words alone when nothing goes with them and no agent wrote them, as
 * before files could go. */
export const toldOf = (
  text: string,
  files: readonly string[] | undefined,
  from: CallAgent | undefined,
): string | QuarkAgentMessage => {
  // Named by its last part, as a file a person attaches is: the chip in the
  // thread says "app.ts", and the agent still reads the whole path.
  const context = (files ?? []).map((path) => {
    const name = path.split(/[\\/]/).findLast((part) => part !== "");
    return { kind: "file" as const, path, ...(name ? { title: name } : {}) };
  });
  if (context.length === 0) return from === undefined ? text : { text, from };
  return { text, context, ...(from === undefined ? {} : { from }) };
};
