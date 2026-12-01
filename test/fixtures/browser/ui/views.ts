import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

/** The stand-in's one place, and each tab as the gluon another quark holds. */
export const views = defineViews({
  browse: { title: "Tabs", params: Schema.Struct({ tab: Schema.optionalKey(Schema.String) }) },
  tab: { title: "Tab", gluon: { place: "browse", param: "tab" } },
});
