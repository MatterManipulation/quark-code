import { defineUi } from "@matter/sdk/window";
import { GuideSettings } from "./guides/GuideSettings.tsx";
import { Layout } from "./Layout.tsx";
import { ThreadGluon } from "./list/ThreadGluon.tsx";
import { PullPlace } from "./pulls/PullPlace.tsx";
import { PullsPlace } from "./pulls/PullsPlace.tsx";
import { ConnectionsSettings } from "./repositories/Connections.tsx";
import { RepositoriesPlace } from "./repositories/RepositoriesPlace.tsx";
import { LineReplyCard } from "./review/LineReplyCard.tsx";
import { StorageSettings } from "./settings/StorageSettings.tsx";
import { StartPlace } from "./start/StartPlace.tsx";
import { ThreadPlace } from "./thread/ThreadPlace.tsx";
import { views } from "./views.ts";
import { WorktreesPlace } from "./worktrees/WorktreesPlace.tsx";
import "./styles.css";
import "./hand.css";

export default defineUi({
  views,
  layout: Layout,
  settingsPages: {
    connections: ConnectionsSettings,
    guides: GuideSettings,
    storage: StorageSettings,
  },
  components: {
    start: StartPlace,
    thread: ThreadPlace,
    repositories: RepositoriesPlace,
    worktrees: WorktreesPlace,
    pulls: PullsPlace,
    pull: PullPlace,
    "thread-gluon": ThreadGluon,
    replied: LineReplyCard,
  },
});
