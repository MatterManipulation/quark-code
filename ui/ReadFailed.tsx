// A read that failed, where what it reads would be: why, and Try again.
import { Button, ProblemNotice } from "@matter/ui";
import type { ComponentProps } from "react";

export function ReadFailed({
  problem,
  again,
  className = "",
}: {
  problem: ComponentProps<typeof ProblemNotice>["problem"];
  again: () => void;
  className?: string;
}) {
  return (
    <div className={`code-review-state ${className}`.trimEnd()}>
      <ProblemNotice problem={problem} />
      <Button size="sm" onClick={again}>
        Try again
      </Button>
    </div>
  );
}
