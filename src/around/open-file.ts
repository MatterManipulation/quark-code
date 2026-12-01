// Opening a file at a line in the editor the person chose in Code's
// settings, for a path in a thread's diff or an agent's answer.
import { Settings } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { settings } from "../service.ts";
import type { Target } from "./editors.ts";
import { EditorNotChosen } from "./errors.ts";
import { OpenIn } from "./open-in.ts";

/** Opens `target` in the chosen editor; none chosen refuses EDITOR_NOT_CHOSEN. */
export const openedInEditor = Effect.fn("openedInEditor")(function* (target: Target) {
  const editor = yield* Settings.get(settings.editor);
  if (editor === "none") return yield* new EditorNotChosen();
  yield* (yield* OpenIn).open(editor, target);
});
