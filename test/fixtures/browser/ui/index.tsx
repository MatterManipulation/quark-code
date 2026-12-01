import { defineUi, type GluonProps } from "@matter/sdk/window";
import { views } from "./views.ts";

function Tabs() {
  return <p>Tabs</p>;
}

function Tab({ id }: Pick<GluonProps<typeof views>, "id">) {
  return <p>{id}</p>;
}

export default defineUi({ views, components: { browse: Tabs, tab: Tab } });
