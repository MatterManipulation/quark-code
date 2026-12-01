// A repository's `.matter/code.json`: what it may say, one schema published
// beside Code, and the preview address a worktree's PORT fills in.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  codeJsonSchema,
  commandsOf,
  previewUrl,
  trustRows,
} from "../../../src/domain/worktrees/commands.ts";

const SCHEMA_FILE = join(import.meta.dirname, "..", "..", "..", "schemas", "code.json");

describe(".matter/code.json", () => {
  test("takes a preview address, a settle command, submodules and its $schema beside the rest", () => {
    const read = commandsOf(
      JSON.stringify({
        $schema: "https://example.invalid/code.json",
        setup: "npm ci",
        teardown: "npm run clean",
        settle: "npm run stop",
        waitForSetup: true,
        submodules: true,
        preview: "http://localhost:$PORT/",
      }),
    );
    expect(read).toMatchObject({ settle: "npm run stop", submodules: true });
    expect(read).toMatchObject({ preview: "http://localhost:$PORT/" });
  });

  test("refuses a key it doesn't know, and a preview that isn't this computer's", () => {
    expect(commandsOf(JSON.stringify({ unknown: true }))).toBeTypeOf("string");
    expect(commandsOf(JSON.stringify({ preview: "https://example.com/" }))).toBeTypeOf("string");
    expect(commandsOf(JSON.stringify({ preview: "file:///etc/passwd" }))).toBeTypeOf("string");
    expect(commandsOf(JSON.stringify({ preview: "http://127.0.0.1:$PORT/app" }))).toBeTypeOf(
      "object",
    );
  });

  test("refuses actions, which Code doesn't run: no command it holds goes unreviewed", () => {
    expect(
      commandsOf(JSON.stringify({ actions: [{ name: "Test", command: "npm test" }] })),
    ).toBeTypeOf("string");
  });

  test("shows the person every field on the trust card, each as Code will run it", () => {
    const read = commandsOf(
      JSON.stringify({
        setup: "npm ci",
        teardown: "npm run clean",
        settle: "npm run stop",
        waitForSetup: true,
        submodules: true,
        preview: "http://localhost:$PORT/",
        scripts: [{ name: "Dev", command: "npm run dev" }],
      }),
    );
    if (typeof read === "string") throw new Error(read);
    expect(trustRows(read)).toEqual([
      { label: "Setup, in each new worktree", value: "npm ci" },
      { label: "Teardown, before one is removed", value: "npm run clean" },
      { label: "Settle, in each worktree as its thread settles", value: "npm run stop" },
      {
        label: "Submodules, in each new worktree",
        value: "git submodule update --init --recursive",
      },
      { label: "Your first message", value: "Waits until setup has ended" },
      {
        label: "Script Dev, run from the thread's header, on a phone its title's menu",
        value: "npm run dev",
      },
      {
        label: "Preview, offered in Open in",
        value: "http://localhost:$PORT/ ($PORT: the worktree's port)",
      },
    ]);
    expect(trustRows({})).toEqual([]);
  });

  test("fills a worktree's PORT into its preview address", () => {
    expect(previewUrl("http://localhost:$PORT/docs", 4123)).toBe("http://localhost:4123/docs");
    expect(previewUrl("http://[::1]:$PORT/", 4123)).toBe("http://[::1]:4123/");
  });

  test("is published as one schema, made from the one Code reads", () => {
    const made = `${JSON.stringify(codeJsonSchema, null, 2)}\n`;
    if (process.env.WRITE_CODE_JSON_SCHEMA === "1") writeFileSync(SCHEMA_FILE, made);
    // As Biome formats it; what it says is the schema Code reads.
    expect(JSON.parse(readFileSync(SCHEMA_FILE, "utf8"))).toEqual(codeJsonSchema);
  });
});
