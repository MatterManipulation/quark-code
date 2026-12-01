import { publicInterface } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { openErrors } from "./errors.js";

/** Terminal's contract: what other quarks may ask of it. */
export const terminal = publicInterface(
  { provider: "terminal", name: "terminal" },
  {
    v1: {
      /**
       * Opens a terminal running the person's shell in `cwd`, named `name` (the
       * folder's name when left out), and brings Terminal's window to it. With
       * no agent behind the call, as an "Open in Terminal" the person clicks,
       * nothing is asked. With one, it needs the allowed action and the
       * person's yes that Terminal's own open tool needs, refused
       * PERMISSION_OFF or DECLINED otherwise. `show: false` leaves Terminal's
       * window as it is, for a quark that draws the terminal itself, held as
       * Terminal's gluon. Answers the new terminal's id.
       */
      open: {
        errors: openErrors,
        input: {
          cwd: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(4_096)),
          name: Schema.optionalKey(
            Schema.Trimmed.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(80)),
          ),
          show: Schema.optionalKey(Schema.Boolean),
        },
        output: Schema.Struct({ id: Schema.String }),
      },
    },
  },
);
