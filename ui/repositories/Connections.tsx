// The two hosts and how Code signs in to each: the person's one choice per
// host, shown as the control that changes it.

import { problemOf } from "@matter/sdk";
import type { QuarkViewProps } from "@matter/sdk/window";
import { useCall, useLive } from "@matter/sdk/window";
import {
  Button,
  MenuField,
  ProblemNotice,
  SettingRow,
  SettingsCard,
  SettingsGroup,
  StatusDot,
  useCompact,
  Working,
} from "@matter/ui";
import { type ReactNode, Suspense, useContext, useState } from "react";
import {
  bitbucketTokenNeeds,
  type ConnectionHelp,
  connectionNeeds,
  GH_DEVICE_PAGE,
  permissionList,
} from "../../src/domain/hosts/connection-needs.ts";
import {
  type ConnectionWay,
  connectionsService,
  connectionWayOf,
  type GhSignIn as SignIn,
} from "../../src/repositories/service.ts";
import type { Connection } from "../../src/stored/repositories.ts";
import { ClientContext } from "../client.ts";
import { Waits } from "../Frame.tsx";
import { type Asked, Asks } from "../thread/arrived.tsx";
import { GhSignIn } from "./GhSignIn.tsx";
import { lastOutcome } from "./last-outcome.ts";

type Way = ConnectionWay | "none";
type Problem = { readonly code?: string; readonly message: string; readonly guidance?: string };

const HOSTS = [
  {
    host: "github",
    title: "GitHub",
    ways: [
      { value: "none", label: "Not connected" },
      { value: "github-gh", label: "GitHub CLI" },
      { value: "github-token", label: "Personal access token" },
    ],
  },
  {
    host: "bitbucket",
    title: "Bitbucket",
    ways: [
      { value: "none", label: "Not connected" },
      { value: "bitbucket-token", label: "Atlassian API token" },
    ],
  },
] as const satisfies readonly {
  host: Connection["authentication"]["_tag"];
  title: string;
  ways: readonly { value: Way; label: string }[];
}[];

const wayOf = (connection: Connection | undefined): Way =>
  connection === undefined ? "none" : connectionWayOf(connection);

function Account({
  connection,
  checking,
  lacks,
  replace,
  busy,
  help,
  openSource,
  end,
}: {
  connection: Connection;
  checking: boolean;
  /** What a read was refused for lacking this run, where one was. */
  lacks: string | undefined;
  replace(): void;
  busy: boolean;
  help: ConnectionHelp;
  openSource(): void;
  /** A phone's What it needs, at the end of the account's line, with Replace
   * token as words beside it; none on a computer. */
  end?: ReactNode;
}) {
  const check = useCall(connectionsService.checkAgain);
  const { account, authentication } = connection;
  /** The account's line: on a phone with what it can do at its end. */
  const line = (status: ReactNode, more?: ReactNode) =>
    end === undefined ? (
      status
    ) : (
      <div className="code-connection-line">
        {status}
        {more}
        {end}
      </div>
    );
  if (checking)
    return line(
      <p className="code-row-status" role="status">
        <Working label="Checking" /> Checking…
      </p>,
    );
  const replacement = (
    <Button size="sm" disabled={busy || check.busy} onClick={replace}>
      {authentication._tag === "github" && authentication.credential === "gh"
        ? "Use a token"
        : "Replace token"}
    </Button>
  );
  const actions = (
    <div className="code-actions">
      <Button
        size="sm"
        busy={check.busy}
        disabled={busy}
        onClick={() => void check.run({ id: connection.id })}
      >
        Check again
      </Button>
      {replacement}
      <Button size="sm" variant="link" onClick={openSource}>
        {help.source.label}
      </Button>
    </div>
  );
  if (account._tag === "verified") {
    // A Bitbucket token is replaced from its line; a phone says it in words.
    const replaced = lacks === undefined && authentication._tag === "bitbucket";
    return (
      <>
        {line(
          <p className="code-row-status">
            <StatusDot tone="ok" size="sm" /> Signed in as {account.title}
            {authentication._tag === "bitbucket" ? ` (${authentication.email})` : ""}
          </p>,
          replaced && end !== undefined && (
            <Button size="sm" variant="link" disabled={busy || check.busy} onClick={replace}>
              Replace token
            </Button>
          ),
        )}
        {lacks !== undefined && (
          // Signed in, yet refused a read for a scope the token hasn't: the
          // token is what fixes it, so it is said here, where it is changed.
          <>
            <ProblemNotice
              problem={{
                ...(authentication._tag === "bitbucket"
                  ? { message: bitbucketTokenNeeds }
                  : {
                      message: `This token can't do everything Code needs: it lacks ${lacks}.`,
                      guidance: "Replace it with a token that has this scope.",
                    }),
              }}
            />
            {actions}
          </>
        )}
        {replaced && end === undefined && <div className="code-actions">{replacement}</div>}
      </>
    );
  }
  return (
    <>
      {account._tag === "failed" ? (
        // Drawn as the Add field's refusal is: the failure in the danger
        // colour, its next step quiet beside it.
        <ProblemNotice
          problem={{
            message: account.failure.reason,
            ...(account.failure.guidance === undefined
              ? {}
              : { guidance: account.failure.guidance }),
          }}
        />
      ) : (
        // Code was stopped while it asked the host: nothing is asking now.
        line(
          <p className="code-row-status">
            <StatusDot tone="warn" size="sm" /> Not checked yet
          </p>,
        )
      )}
      <ProblemNotice problem={check.problem} />
      {actions}
    </>
  );
}

function HostRow({
  host,
  connection,
  checking,
  lacks,
  signIn,
}: {
  host: (typeof HOSTS)[number];
  connection: Connection | undefined;
  checking: boolean;
  lacks: string | undefined;
  /** The GitHub CLI's sign-in Code runs with the person: GitHub's row alone. */
  signIn?: SignIn;
}) {
  const connect = useCall(connectionsService.connect);
  const remove = useCall(connectionsService.remove);
  const client = useContext(ClientContext);
  const phone = useCompact();
  const [helpOpen, setHelpOpen] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const [act] = useState(() => lastOutcome<Problem>(setProblem));
  const way = wayOf(connection);
  const help =
    connectionNeeds[
      way === "none" ? (host.host === "github" ? "github-token" : "bitbucket-token") : way
    ];
  const open = (url: string) => {
    void client?.openExternal(url).catch((error: unknown) => setProblem(problemOf(error)));
  };
  const openSource = () => open(help.source.url);
  const failed = connection?.account._tag === "failed";
  // While the CLI signs in, the menu says so and waits: Cancel is the way out.
  const signing = signIn?._tag === "waiting" || signIn?._tag === "checking";
  const signInFailed = signIn?._tag === "failed" ? signIn.failure : undefined;
  const choose = (way: Way) => {
    if (way === wayOf(connection)) return;
    if (way !== "none") act(connect.run({ way }));
    else if (connection) act(remove.run({ id: connection.id }));
  };
  const needs = !failed && (
    <Button
      size="sm"
      variant="link"
      aria-expanded={helpOpen}
      onClick={() => setHelpOpen(!helpOpen)}
    >
      What it needs
    </Button>
  );
  // On a phone the way alone stands beside the name: What it needs ends the
  // line under it, the account's where there is one.
  const end = phone ? needs || undefined : undefined;
  const hasNote =
    end !== undefined ||
    (helpOpen && !failed) ||
    connection !== undefined ||
    (signIn !== undefined && signIn._tag !== "idle") ||
    problem !== undefined;
  return (
    <SettingRow
      name={host.title}
      note={
        hasNote ? (
          <div className="code-connection-note">
            {helpOpen && !failed && (
              <div className="code-connection-help">
                <p>{help.summary}</p>
                <p>{permissionList(help)}</p>
                <p className="code-connection-steps">{help.steps.join("\n")}</p>
                <Button size="sm" variant="link" onClick={openSource}>
                  {help.source.label}
                </Button>
              </div>
            )}
            {connection && (
              <Account
                connection={connection}
                checking={checking}
                lacks={lacks}
                busy={connect.busy || remove.busy}
                help={help}
                openSource={openSource}
                end={end}
                replace={() =>
                  act(
                    connect.run({
                      way: host.host === "github" ? "github-token" : "bitbucket-token",
                    }),
                  )
                }
              />
            )}
            {!connection && end !== undefined && <div className="code-connection-line">{end}</div>}
            {signIn?._tag === "waiting" && (
              <GhSignIn code={signIn.code} openPage={() => open(GH_DEVICE_PAGE)} />
            )}
            {signIn?._tag === "checking" && (
              <p className="code-row-status" role="status">
                <Working label="Checking" /> Checking…
              </p>
            )}
            <ProblemNotice problem={problem} />
            {signInFailed && (
              <ProblemNotice
                problem={{
                  message: signInFailed.reason,
                  ...(signInFailed.guidance === undefined
                    ? {}
                    : { guidance: signInFailed.guidance }),
                }}
              />
            )}
            {(problem?.code === "GH_SIGN_IN_FAILED" ||
              signInFailed?.code === "GH_SIGN_IN_FAILED") && (
              // The CLI didn't sign in: the token is the way that stands.
              <div className="code-actions">
                <Button
                  size="sm"
                  disabled={connect.busy || remove.busy}
                  onClick={() => act(connect.run({ way: "github-token" }))}
                >
                  Use a token
                </Button>
              </div>
            )}
          </div>
        ) : undefined
      }
    >
      <MenuField<Way>
        label={`How Code signs in to ${host.title}`}
        value={signing ? "github-gh" : wayOf(connection)}
        options={host.ways}
        disabled={checking || connect.busy || remove.busy || signing}
        onChange={choose}
      />
      {!phone && needs}
    </SettingRow>
  );
}

export function Connections() {
  const connections = useLive(connectionsService.connections);
  const checking = useLive(connectionsService.checking);
  const signIn = useLive(connectionsService.ghSignIn);
  const owed = useLive(connectionsService.tokensToDelete);
  const lacking = useLive(connectionsService.lacking);
  // A phone says what connecting is for only while nothing is connected.
  const phone = useCompact();
  return (
    <SettingsGroup title="Connections">
      {(!phone || connections.length === 0) && (
        <p className="code-connection-summary">
          Connect GitHub or Bitbucket to read and open pull requests.
        </p>
      )}
      {owed.some((each) => each.failed) && (
        <ProblemNotice
          problem={{
            message: "Matter couldn't delete a token Code no longer uses.",
            guidance: "Code tries again when it starts.",
          }}
        />
      )}
      <SettingsCard>
        {HOSTS.map((host) => {
          const connection = connections.find((each) => each.authentication._tag === host.host);
          return (
            <HostRow
              key={host.host}
              host={host}
              connection={connection}
              checking={connection !== undefined && checking.includes(connection.id)}
              lacks={lacking[host.host === "github" ? "github.com" : "bitbucket.org"]}
              {...(host.host === "github" ? { signIn } : {})}
            />
          );
        })}
      </SettingsCard>
    </SettingsGroup>
  );
}

const ASKS: Asked = [
  connectionsService.connections,
  connectionsService.checking,
  connectionsService.ghSignIn,
  connectionsService.tokensToDelete,
  connectionsService.lacking,
];

export function ConnectionsSettings({ client }: QuarkViewProps) {
  return (
    <ClientContext value={client}>
      <Asks of={ASKS} />
      <Suspense fallback={<Waits />}>
        <Connections />
      </Suspense>
    </ClientContext>
  );
}
