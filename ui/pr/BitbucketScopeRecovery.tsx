import { Button } from "@matter/ui";
import { useContext } from "react";
import { bitbucketTokenNeeds } from "../../src/domain/hosts/connection-needs.ts";
import type { Host } from "../../src/domain/hosts/repo.ts";
import type { Failure } from "../../src/stored/repositories.ts";
import { ClientContext } from "../client.ts";
import { Glyph } from "./glyphs.tsx";
import { useOpen } from "./parts.tsx";

export const isBitbucketScopeFailure = (
  host: Host,
  failure: Pick<Failure, "code" | "needs"> | null | undefined,
): boolean =>
  host === "bitbucket.org" && failure?.code === "HOST_REFUSED" && failure.needs !== undefined;

export function BitbucketScopeRecovery({
  compact = false,
  page,
}: {
  compact?: boolean;
  page?: string;
}) {
  const client = useContext(ClientContext);
  const open = useOpen();
  const connections = (
    <Button size={compact ? "xs" : "sm"} onClick={() => void client?.openSettings("connections")}>
      Open Connections
    </Button>
  );
  return (
    <>
      <span className="code-pr-muted">{bitbucketTokenNeeds}</span>
      {page === undefined ? (
        connections
      ) : (
        <div className="code-pr-unavailable-actions">
          {connections}
          <Button size="sm" onClick={() => open(page)} icon={<Glyph name="external" />}>
            Open on Bitbucket
          </Button>
        </div>
      )}
    </>
  );
}
