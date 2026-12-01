/** The breadcrumb includes its whole name, mark and Add repository. */
export const headerActions = (
  width: number,
  breadcrumb: number,
  controls: number,
): "inline" | "menu" => (width - breadcrumb - 12 >= controls ? "inline" : "menu");
