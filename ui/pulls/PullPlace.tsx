// A pull request on a phone, a page of its own: the window's title names it
// ("harbor-web · #412") and its Back goes to the list as it was left
// (`kept.ts`); its menu holds the acts that were behind the dots. Wider than
// a phone (a tablet turned, a window widened), it goes back to the list with
// this pull request open, as a desktop shows it.
import {
  type PlaceProps,
  useComputer,
  useLive,
  useNavigate,
  useWindowName,
} from "@matter/sdk/window";
import { ListState, useCompact } from "@matter/ui";
import { useEffectEvent, useLayoutEffect } from "react";
import { prKey } from "../../src/domain/prs/model.ts";
import { gitService } from "../../src/git/service.ts";
import { prOfUrl } from "../../src/prs/name.ts";
import { prService } from "../../src/prs/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { ClientContext } from "../client.ts";
import { Frame, Framed } from "../Frame.tsx";
import { PrDetail } from "../pr/PrDetail.tsx";
import { type Asked, DIFF_ASKS } from "../thread/arrived.tsx";
import type { views } from "../views.ts";
import { commentDrafts, keptList } from "./kept.ts";
import { codeAt, opening } from "./logic.ts";
import "../pr/pr.css";
import "./pulls.css";

const ASKS: Asked = [
  prService.handedOff,
  gitService.watches,
  gitService.prStatuses,
  gitService.pullRequests,
];
const CODE_ASKS: Asked = [...ASKS, ...DIFF_ASKS];

export function PullPlace(props: PlaceProps<typeof views, "pull">) {
  const navigate = useNavigate<typeof views>();
  return (
    <Framed
      at={{ place: "pulls" }}
      navigate={navigate}
      asks={props.params.tab === "code" ? CODE_ASKS : ASKS}
    >
      <PullPage {...props} />
    </Framed>
  );
}

function PullPage({ params, client }: PlaceProps<typeof views, "pull">) {
  const navigate = useNavigate<typeof views>();
  const compact = useCompact();
  const computer = useComputer();
  const repositories = useLive(repositoriesService.repositories);
  const ref = prOfUrl(params.page);
  // Wider than a phone, or no pull request at that address: the list, with it open.
  const widen = useEffectEvent(() => {
    const list = keptList() ?? {};
    navigate(
      "pulls",
      ref === null
        ? list
        : {
            ...opening(list, params.page),
            ...(params.tab === undefined ? {} : { tab: params.tab }),
            ...(params.commit === undefined ? {} : { commit: params.commit }),
          },
    );
  });
  const away = !compact || ref === null;
  useLayoutEffect(() => {
    if (away) widen();
  }, [away]);
  const repository =
    ref === null
      ? ""
      : (repositories.find((each) => each.title.toLowerCase() === ref.repo.name.toLowerCase())
          ?.title ?? ref.repo.name);
  useWindowName(ref === null ? undefined : `${repository} · #${ref.number}`);
  if (away || ref === null)
    return (
      <Frame at={{ place: "pulls" }} navigate={navigate}>
        <ListState tone="loading">Opening the pull request…</ListState>
      </Frame>
    );
  const draftKey = `${computer?.on ?? ""}\0${prKey(ref)}`;
  // A value left out is its default, never written.
  const set = (patch: Partial<typeof params>) =>
    navigate(
      "pull",
      Object.fromEntries(
        Object.entries({ ...params, ...patch }).filter(([, value]) => value !== undefined),
      ) as typeof params,
    );
  return (
    <ClientContext value={client}>
      <Frame at={{ place: "pulls" }} navigate={navigate} stage>
        <div className="code-pulls-beside">
          <PrDetail
            key={params.page}
            page={{
              pr: ref,
              tab: params.tab,
              setTab: (tab) => set({ tab: tab === "summary" ? undefined : tab }),
              commit: params.commit,
              setCommit: (commit) => set({ commit }),
              openCode: (commit) => set(codeAt(commit)),
              openThread: (id) => navigate("thread", { id }),
              commentDraft: {
                initial: commentDrafts.get(draftKey) ?? "",
                keep: (body) => {
                  if (body.length === 0) commentDrafts.delete(draftKey);
                  else commentDrafts.set(draftKey, body);
                },
              },
            }}
            kept={{ ref, branch: "", mergedAt: null }}
            repository={repository}
          />
        </div>
      </Frame>
    </ClientContext>
  );
}
