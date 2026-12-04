/** A button of the window's title row, found from `from` in the window's
 * page: the first labelled `label` up from it, so the window's own. Outside
 * Matter's window (a test) the action is drawn where `WindowActions` stands. */
export const titleButton = (from: Element, label: string): HTMLElement | null => {
  for (let at = from.parentElement; at !== null; at = at.parentElement) {
    const found = at.querySelector<HTMLElement>(`button[aria-label="${label}"]`);
    if (found !== null) return found;
  }
  return null;
};
