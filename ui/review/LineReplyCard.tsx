// The agent's reply on lines, as one line in its conversation: where it
// went. The reply itself is under those lines in the review panel.
import type { CardPropsOf } from "@matter/sdk/window";
import type { views } from "../views.ts";

export function LineReplyCard({ result }: CardPropsOf<typeof views, "replied">) {
  if (result === undefined) return null;
  return (
    <p className="code-line-reply-card">
      Replied on <code>{result.at}</code>
    </p>
  );
}
