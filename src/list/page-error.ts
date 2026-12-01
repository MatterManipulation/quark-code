import { CodedError } from "@matter/sdk";

export class PageStale extends CodedError<PageStale>()("PAGE_STALE", {
  message: "What that page was read from has changed since.",
  guidance: "Read again from the start, without the cursor.",
}) {}
