import { publicInterface, WEB_LIMITS } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { openErrors } from "./errors.js";

/** What other quarks may ask of Browser. */
export const browser = publicInterface(
  { provider: "browser", name: "browser" },
  {
    v1: {
      /**
       * Opens `url`, an http or https address, in `profile` (a profile's id),
       * else in Default. With no agent behind the
       * call, the tab is the person's own and nothing is asked: call it on their
       * own action, as an "Open in Browser" does. With one, the tab is that
       * agent's, opened only as its mode and the person's answers allow, as
       * Browser's own `open` tool is. The person's tab comes forward in
       * Browser's window, their focus with it; an agent's doesn't, as what the
       * person sees is theirs to change. With `show: false`, the person's
       * tab is made without coming forward, for a page the caller draws
       * itself as the gluon of kind `tab` (Browser's to draw wherever it is
       * held). Answers the tab's id, which is that gluon's id.
       */
      open: {
        errors: openErrors,
        input: Schema.Struct({
          url: Schema.mutableKey(
            Schema.String.check(Schema.isMinCodePoints(1)).check(
              Schema.isMaxCodePoints(WEB_LIMITS.urlChars),
            ),
          ),
          profile: Schema.mutableKey(Schema.optionalKey(Schema.String.check(Schema.isUUID()))),
          show: Schema.mutableKey(Schema.optionalKey(Schema.Boolean)),
        }).fields,
        output: Schema.Struct({ tab: Schema.mutableKey(Schema.String) }),
      },
    },
  },
);
