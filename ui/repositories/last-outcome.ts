// How a row's last action went. Each of its actions keeps its own failure
// until it runs again, so reading them in a fixed order would let an old
// failure hide a newer one: this keeps only the latest action's outcome, and
// an earlier action that answers late never replaces it. Declining a
// confirmation is the person's answer, not a failure.
export interface Outcome<Problem> {
  readonly ok: boolean;
  readonly problem?: Problem | undefined;
}

export const lastOutcome = <Problem extends { readonly code?: string }>(
  show: (problem: Problem | undefined) => void,
) => {
  let latest = 0;
  return (run: Promise<Outcome<Problem>>): void => {
    latest += 1;
    const mine = latest;
    show(undefined);
    void run.then((ran) => {
      if (mine === latest)
        show(ran.ok || ran.problem?.code === "DECLINED" ? undefined : ran.problem);
    });
  };
};
