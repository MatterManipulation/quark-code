import { CodedError } from "@matter/sdk";

export class AgentWorking extends CodedError<AgentWorking>()("AGENT_WORKING", {
  message: "The agent is working in this thread.",
  guidance: "Stop it, then try again.",
  agentGuidance: "Stop the thread with stop_thread, then retry.",
}) {}

export class AgentWaitsOnPerson extends CodedError<AgentWaitsOnPerson>()("AGENT_WAITS_ON_PERSON", {
  message: "Its agent waits on you: an approval or its setup.",
  guidance: "Answer it in the thread, then snooze it.",
  agentGuidance:
    "Its agent waits on the person's approval or setup, which only they answer in the thread; snooze it with move_thread after.",
}) {}
