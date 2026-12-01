/** At most three names, with the rest counted, before the call line budgets them. */
export const describedList = (names: readonly string[]) =>
  `${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;
