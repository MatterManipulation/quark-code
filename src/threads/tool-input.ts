// Agent-facing thread identity, shared by tools in every Code service. No Node.
import { CodedError } from "@matter/sdk";

export { ownThreadInput, toolThreadInput } from "./thread-id-input.ts";

export class ThreadRequired extends CodedError<ThreadRequired>()("THREAD_REQUIRED", {
  message: "Choose a Code thread.",
  guidance: "Choose a thread from Code’s list.",
  agentGuidance: "Use list_threads and pass its threadId; only a thread’s own agent may omit it.",
}) {}
