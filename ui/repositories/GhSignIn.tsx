// The GitHub CLI's sign-in under way, where the person finishes it: its
// one-time code large, a character to a cell as GitHub prints it (as T3
// Code draws a device code), the one way to GitHub's page, and Cancel.

import { useCall } from "@matter/sdk/window";
import { Button, ProblemNotice } from "@matter/ui";
import { connectionsService } from "../../src/repositories/service.ts";

export function GhSignIn({ code, openPage }: { code: string; openPage: () => void }) {
  const cancel = useCall(connectionsService.cancelSignIn);
  return (
    <div className="code-gh-sign-in">
      <p className="code-gh-sign-in-line">
        Enter this code on GitHub to sign in the GitHub CLI on this computer. Other programs use
        that sign-in too.
      </p>
      <p className="code-gh-sign-in-code">
        {/* The code is drawn in cells: read whole, once, by a screen reader. */}
        <span className="code-sr">{code}</span>
        {Array.from(code.matchAll(/./g), (char) =>
          char[0] === "-" ? (
            <span key={char.index} aria-hidden className="code-gh-sign-in-dash">
              –
            </span>
          ) : (
            <span key={char.index} aria-hidden className="code-gh-sign-in-cell">
              {char[0]}
            </span>
          ),
        )}
      </p>
      <div className="code-actions">
        <Button
          size="sm"
          variant="primary"
          onClick={() => {
            // What the person copies lands on the clipboard; the page owns no failure of it.
            void navigator.clipboard.writeText(code);
            openPage();
          }}
        >
          Copy code and open GitHub
        </Button>
        <Button size="sm" busy={cancel.busy} onClick={() => void cancel.run()}>
          Cancel
        </Button>
      </div>
      <ProblemNotice problem={cancel.problem} />
    </div>
  );
}
