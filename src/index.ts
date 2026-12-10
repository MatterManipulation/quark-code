import { browser } from "@matter/browser/browser";
import { Copies as CopiesHook, defineQuark } from "@matter/sdk/backend";
import { terminal } from "@matter/terminal/terminal";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Desktop } from "./around/desktop.ts";
import { drawerHandlers } from "./around/drawer-handlers.ts";
import { drawerService } from "./around/drawer-service.ts";
import { Drawers } from "./around/drawers.ts";
import { openInHandlers } from "./around/handlers.ts";
import { Holds } from "./around/holds.ts";
import { holdsHandlers } from "./around/holds-handlers.ts";
import { holdsService } from "./around/holds-service.ts";
import { OpenIn } from "./around/open-in.ts";
import { Ports } from "./around/ports.ts";
import { Servers } from "./around/servers.ts";
import { serversHandlers } from "./around/servers-handlers.ts";
import { serversService } from "./around/servers-service.ts";
import { openInService } from "./around/service.ts";
import { programs } from "./domain/bindings.ts";
import { Checkpoints } from "./domain/checkpoints/checkpoints.ts";
import { Restores } from "./domain/checkpoints/restore.ts";
import { Commits } from "./domain/commit/commit.ts";
import { Diffs } from "./domain/diffs/diffs.ts";
import { Git } from "./domain/git/git.ts";
import { Hosts } from "./domain/hosts/hosts.ts";
import { Http } from "./domain/hosts/http.ts";
import { Pushes } from "./domain/push/push.ts";
import { Worktrees } from "./domain/worktrees/worktrees.ts";
import { filesHandlers } from "./files/handlers.ts";
import { filesService } from "./files/service.ts";
import { Chosen } from "./git/chosen.ts";
import { gitHandlers } from "./git/handlers.ts";
import { gitService } from "./git/service.ts";
import { gitToolsService } from "./git/tools-service.ts";
import { Guides } from "./guides/guides.ts";
import { guidesHandlers } from "./guides/handlers.ts";
import { KeptGuides } from "./guides/kept.ts";
import { guidesService } from "./guides/service.ts";
import { Cleanup } from "./list/cleanup.ts";
import { ThreadGluon, threadGluonHandlers } from "./list/gluons.ts";
import { threadListHandlers } from "./list/handlers.ts";
import { Search } from "./list/search.ts";
import { threadListService } from "./list/service.ts";
import { Settling } from "./list/settling.ts";
import { Turns } from "./list/turns.ts";
import { HandOffs } from "./prs/hand-offs.ts";
import { listHandlers } from "./prs/list-handlers.ts";
import { listService } from "./prs/list-service.ts";
import { PrLists } from "./prs/lists.ts";
import { PullRequests } from "./prs/prs.ts";
import { prService } from "./prs/service.ts";
import { PrStatuses } from "./prs/statuses.ts";
import { prToolsService } from "./prs/tools-service.ts";
import { Watches, WatchReads } from "./prs/watches.ts";
import { Connections } from "./repositories/connections.ts";
import { connectionsHandlers } from "./repositories/connections-handlers.ts";
import { repositoriesHandlers, trust } from "./repositories/handlers.ts";
import { Repositories } from "./repositories/repositories.ts";
import { connectionsService, repositoriesService } from "./repositories/service.ts";
import { syncing } from "./repositories/syncing.ts";
import { reviewHandlers } from "./review/handlers.ts";
import { Points } from "./review/points.ts";
import { reviewAgentService, reviewService } from "./review/service.ts";
import { commands, settings } from "./service.ts";
import { Paths } from "./stored/paths.ts";
import { Store } from "./stored/store.ts";
import { Acts } from "./threads/acts.ts";
import { ThreadAgents } from "./threads/agents.ts";
import { Copies } from "./threads/copies.ts";
import { copiesHandlers } from "./threads/copies-handlers.ts";
import { FirstMessages } from "./threads/first-message.ts";
import { threadsHandlers } from "./threads/handlers.ts";
import { Listed } from "./threads/listed.ts";
import { ProjectScripts } from "./threads/project-scripts.ts";
import { RestoreOnTurn } from "./threads/returns.ts";
import { threadsService } from "./threads/service.ts";
import { Setups } from "./threads/setups.ts";
import { Starts } from "./threads/starts.ts";
import { Threads } from "./threads/threads.ts";

/** Code's own services, one graph for the run: what Code keeps, then its
 * repositories and their sync, then its threads. Built by `start` over
 * whatever reaches outside Code, so a test stands in for that alone. */
const kept = Layer.mergeAll(Repositories.layer, Connections.layer, Threads.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(Paths.layer, Store.layer)),
);
/** Git checks a clone's own settings against what the person trusted, so
 * it stands on Code's records. */
const git = Git.layer.pipe(Layer.provideMerge(trust), Layer.provideMerge(kept));
const repositories = Layer.mergeAll(
  syncing,
  Hosts.layer.pipe(Layer.provide(Connections.credentials)),
).pipe(Layer.provideMerge(git));
const threadsAndPrs = Layer.mergeAll(
  PrStatuses.layer,
  PrLists.layer,
  Watches.layer,
  Drawers.layer,
  Servers.layer,
  Holds.layer,
  HandOffs.layer,
  // A turn in a thread whose worktrees were removed makes them again.
  RestoreOnTurn,
).pipe(
  // The one pull request lane tells Watch each read it makes while a thread watches.
  Layer.provideMerge(
    Layer.mergeAll(
      Settling.layer,
      OpenIn.layer,
      WatchReads.lane,
      Search.layer,
      Acts.layer,
      // The drawer is in the repository the header acts on.
      Chosen.layer,
    ),
  ),
  // Settling's hourly check runs cleanup, which removes as Delete now does.
  Layer.provideMerge(Cleanup.layer),
  Layer.provideMerge(Listed.layer),
  // Search reads in each turn as it ends.
  Layer.provideMerge(Turns.layer),
  Layer.provideMerge(Layer.mergeAll(Starts.layer, WatchReads.layer)),
  Layer.provideMerge(Layer.mergeAll(Setups.layer, Copies.layer)),
  Layer.provideMerge(FirstMessages.layer),
  // Points reads a turn's id from its agent's journal as the turn ends.
  Layer.provideMerge(Layer.mergeAll(Points.layer, Restores.layer)),
  Layer.provideMerge(ThreadAgents.layer),
  Layer.provideMerge(ProjectScripts.layer),
  Layer.provideMerge(Worktrees.layer),
  Layer.provideMerge(Layer.mergeAll(Commits.layer, Pushes.layer, PullRequests.layer)),
  Layer.provideMerge(Layer.mergeAll(Checkpoints.layer, Diffs.layer)),
  Layer.provideMerge(repositories),
);
/** Review guides read pull requests' live status and run agents of Code's. */
const code = Guides.layer.pipe(
  Layer.provideMerge(KeptGuides.layer),
  Layer.provideMerge(threadsAndPrs),
);

export default defineQuark({
  services: [
    repositoriesService,
    connectionsService,
    threadsService,
    gitService,
    gitToolsService,
    prService,
    prToolsService,
    listService,
    reviewService,
    reviewAgentService,
    threadListService,
    ThreadGluon,
    filesService,
    openInService,
    drawerService,
    serversService,
    holdsService,
    guidesService,
    CopiesHook,
  ],
  // Terminal and Browser are optional: the drawer and the panel say so.
  uses: [terminal.v1, browser.v1],
  settings,
  commands,
  // What reaches outside Code: the programs it starts, the hosts' HTTP and the
  // computer Open in looks for apps on.
  provide: Layer.mergeAll(programs, Http.layer, Desktop.layer, Ports.layer),
  // Built in the run's scope: what Code holds is held until the run ends.
  start: Effect.flatMap(Layer.build(code), (services) =>
    Effect.all(
      [
        repositoriesHandlers,
        connectionsHandlers,
        threadsHandlers,
        gitHandlers,
        listHandlers,
        reviewHandlers,
        threadListHandlers,
        threadGluonHandlers,
        filesHandlers,
        openInHandlers,
        drawerHandlers,
        serversHandlers,
        holdsHandlers,
        guidesHandlers,
        copiesHandlers,
      ],
      { concurrency: "unbounded" },
    ).pipe(
      // Git serves two doors, the window's and the agent's, over one set of acts.
      Effect.map((all) => all.flat()),
      Effect.provide(services),
    ),
  ),
});
