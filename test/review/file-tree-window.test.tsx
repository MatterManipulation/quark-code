// @vitest-environment jsdom
import { act } from "react";
import { expect, test } from "vitest";
import { FileTree } from "../../ui/review/FileTree.tsx";
import { mounted } from "../mounted.tsx";

test("the keyboard walks the tree, closes a folder and picks a file; a Viewed file says so", async () => {
  const picked: string[] = [];
  const { element: host } = await mounted(
    <FileTree
      paths={["README.md", "src/a.ts", "src/b.ts"]}
      viewed={new Set(["src/b.ts"])}
      pick={(path) => picked.push(path)}
    />,
  );
  const items = () => [...host.querySelectorAll<HTMLElement>("[role='treeitem']")];
  const key = (element: Element | null, name: string) =>
    act(async () => {
      element?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
    });
  // A file marked Viewed says so.
  expect(items().map((each) => each.textContent)).toEqual([
    "README.md",
    "src/",
    "a.ts",
    "b.tsViewed",
  ]);
  // One row is in the tab order at a time.
  expect(items().filter((each) => each.tabIndex === 0)).toHaveLength(1);
  await key(items()[0] ?? null, "ArrowDown");
  expect(document.activeElement?.textContent).toBe("src/");
  await key(document.activeElement, "ArrowLeft");
  expect(items().map((each) => each.textContent)).toEqual(["README.md", "src/"]);
  await key(document.activeElement, "ArrowRight");
  await key(document.activeElement, "ArrowRight");
  await key(document.activeElement, "Enter");
  expect(picked).toEqual(["src/a.ts"]);
});
