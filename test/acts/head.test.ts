// The words and waits of a thread's head's acts: the Git button's, what
// failed there and the way on, and the scripts'.
import { describe, expect, test } from "vitest";
import { gitAct, gitFailures, scriptAct } from "../../ui/acts/head.ts";
import { faceOf } from "../../ui/git/button.ts";

const git = (over: Partial<Parameters<typeof gitAct>[0]> = {}) =>
  gitAct({
    face: faceOf({ _tag: "unpushed", head: "h", branch: "b" } as never),
    away: false,
    reading: false,
    pushing: false,
    merging: false,
    ...over,
  });

describe("The Git act", () => {
  test("says the act its repository is at; before Git is read it is Git, reading", () => {
    expect(git()).toEqual({
      label: "Push",
      icon: "arrowUp",
      disabled: false,
      detail: undefined,
      busy: false,
      waiting: true,
    });
    // Read again, it stays as last read.
    expect(git({ reading: true })).toEqual(git());
    expect(git({ face: null, reading: true })).toEqual({
      label: "Git",
      icon: "pending",
      disabled: "Reading Git status",
      detail: undefined,
      busy: false,
      waiting: false,
    });
    // Its read failed, which the page says.
    expect(git({ face: null })).toMatchObject({ disabled: true, busy: false });
  });

  test("with nothing to do it is off and says why; its computer away, it is off alone", () => {
    expect(git({ face: faceOf({ _tag: "nothing" } as never) })).toMatchObject({
      label: "Commit",
      disabled: "Nothing to commit",
    });
    const face = faceOf({ _tag: "diverged", branch: "b" } as never);
    expect(git({ face })).toMatchObject({ disabled: false, detail: face.hint });
    expect(git({ face, away: true })).toMatchObject({ disabled: true, detail: undefined });
  });

  test("waits for the person where it changes something and can be pressed, never to view", () => {
    const waits = (standing: object, away = false) =>
      git({ face: faceOf({ branch: "b", head: "h", ...standing } as never), away }).waiting;
    expect(waits({ _tag: "changes", unpushed: null })).toBe(true);
    expect(waits({ _tag: "unpushed" })).toBe(true);
    expect(waits({ _tag: "pushed", host: "github.com" })).toBe(true);
    expect(waits({ _tag: "diverged" })).toBe(true);
    expect(waits({ _tag: "pr", number: 7 })).toBe(false);
    expect(waits({ _tag: "nothing" })).toBe(false);
    expect(waits({ _tag: "unpushed" }, true)).toBe(false);
  });

  test("has a sign wherever it stands, the act's own, so the sheet's rows line up", () => {
    const sign = (standing: object) =>
      git({ face: faceOf({ branch: "b", head: "h", ...standing } as never) }).icon;
    expect(sign({ _tag: "changes", unpushed: null })).toBe("check");
    expect(sign({ _tag: "nothing" })).toBe("check");
    expect(sign({ _tag: "local" })).toBe("check");
    expect(sign({ _tag: "unpushed" })).toBe("arrowUp");
    expect(sign({ _tag: "pushed", host: null })).toBe("arrowUp");
    expect(sign({ _tag: "diverged" })).toBe("arrowDown");
    expect(sign({ _tag: "pushed", host: "github.com" })).toBe("share");
    expect(sign({ _tag: "pr", number: 7 })).toBe("show");
    expect(sign({ _tag: "detached" })).toBe("pending");
    expect(git({ face: null, reading: true }).icon).toBe("pending");
  });

  test("under way it says so", () => {
    expect(git({ pushing: true })).toMatchObject({ label: "Pushing…", busy: true });
    expect(git({ merging: true })).toMatchObject({ label: "Push", busy: true });
  });

  test("each failure has its words and its one way on, off while its computer is away", () => {
    const ways: string[] = [];
    const failures = (away: boolean) =>
      gitFailures({
        away,
        title: "harbor",
        signsInWithGh: true,
        look: { problem: { message: "No host." }, busy: true, again: () => void ways.push("look") },
        read: { problem: { message: "No Git." }, again: () => void ways.push("read") },
        act: { _tag: "REPOSITORY_UNTRUSTED", message: "Not trusted.", output: "", command: null },
        trust: { busy: false, press: () => void ways.push("trust") },
      });
    const said = failures(false);
    expect(said.map(({ at, problem, again }) => [at, problem.message, again?.label])).toEqual([
      ["look", "No host.", "Try again"],
      ["read", "No Git.", "Read again"],
      ["act", "Not trusted.", "Trust harbor…"],
    ]);
    expect([said[2]?.output, said[2]?.command]).toEqual([undefined, undefined]);
    for (const each of said) each.again?.press();
    expect(ways).toEqual(["look", "read", "trust"]);
    expect(failures(true).map(({ again }) => again?.off)).toEqual([true, true, true]);
  });

  test("a push Git couldn't sign in for says what to do, what Git printed and its command", () => {
    expect(
      gitFailures({
        away: false,
        title: "harbor",
        signsInWithGh: true,
        look: null,
        read: null,
        act: { _tag: "GIT_AUTH", message: "Refused.", output: "fatal", command: "git push" },
        trust: { busy: false, press: () => {} },
      }),
    ).toMatchObject([
      {
        problem: { guidance: expect.stringContaining("gh auth setup-git") },
        output: "fatal",
        command: "git push",
      },
    ]);
  });
});

describe("The script act", () => {
  const ended = { name: "dev", running: false, code: 2, failure: null };
  const script = (over: Partial<Parameters<typeof scriptAct>[0]> = {}) =>
    scriptAct({ first: "dev", trusted: true, run: undefined, away: false, ...over });

  test("runs the first, stops what runs, and says how the last one ended", () => {
    expect(script()).toEqual({ label: "Run dev", words: "dev", hint: "Run dev", off: false });
    expect(script({ run: { ...ended, running: true } })).toMatchObject({
      label: "Stop dev",
      words: "Stop dev",
      hint: "Stop dev",
    });
    expect(script({ run: ended }).hint).toBe("dev ended with code 2. Run dev");
  });

  test("untrusted it is off and says how, but what runs can be stopped; away, off", () => {
    expect(script({ trusted: false })).toMatchObject({
      hint: "Trust this repository's commands on Repositories to run its scripts",
      off: true,
    });
    expect(script({ trusted: false, run: { ...ended, running: true } }).off).toBe(false);
    expect(script({ away: true }).off).toBe(true);
  });

  test("with none it adds one", () => {
    expect(script({ first: undefined, trusted: false })).toMatchObject({
      label: "Add action",
      hint: "Add a script to .matter/code.json",
      off: false,
    });
  });
});
