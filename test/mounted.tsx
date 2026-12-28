// A React tree in jsdom, taken away once its test ends.
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished } from "vitest";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

export async function mounted(node: ReactNode) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const redraw = (next: ReactNode) => act(async () => root.render(next));
  const gone = async () => {
    await act(async () => root.unmount());
    element.remove();
  };
  onTestFinished(gone);
  await redraw(node);
  return { element, redraw, gone };
}

/** Types `text` into a field as React hears it. */
export const typeInto = (
  field: HTMLInputElement | HTMLTextAreaElement | null | undefined,
  text: string,
) =>
  act(async () => {
    if (field == null) throw new Error("No field to type in");
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
