// The host forms' words, checked against Code's requests. Cards, recovery,
// windows and the generated connecting docs all read these same lists.

/** Where GitHub takes the GitHub CLI's one-time code: the page `gh` names
 * for github.com, which Code's window opens beside the code. */
export const GH_DEVICE_PAGE = "https://github.com/login/device";

/** What Code itself needs of a GitHub sign-in, whichever way it is made. */
export const CODE_NEEDS = "repo";

const bitbucketReplacement = "Choose Replace token in Connections to change it.";

const githubPermissions = [
  { label: CODE_NEEDS, value: "Full control of private repositories" },
] as const;

export const connectionNeeds = {
  "github-token": {
    title: "GitHub · Personal access token",
    summary: "Use a personal access token (classic). Fine-grained tokens can't show checks.",
    permissions: githubPermissions,
    source: {
      label: "Create a classic token",
      url: `https://github.com/settings/tokens/new?${new URLSearchParams({
        scopes: githubPermissions.map(({ label }) => label).join(","),
        description: "Matter Code",
      })}`,
    },
    steps: [
      "Choose an Expiration.",
      "Keep repo selected, then choose Generate token.",
      "Copy the token and paste it below.",
    ],
  },
  "github-gh": {
    title: "GitHub · GitHub CLI",
    summary:
      "Code uses the GitHub CLI's active account on github.com, and signs the CLI in with you when it isn't.",
    permissions: [
      ...githubPermissions,
      { label: "read:org", value: "Read org and team membership" },
      { label: "gist", value: "Create gists" },
    ],
    source: {
      label: "GitHub CLI sign-in help",
      url: "https://cli.github.com/manual/gh_auth_login",
    },
    steps: [
      "Choose GitHub CLI as the way Code signs in to GitHub.",
      "If the CLI isn't signed in, Code shows a code in Settings → Connections: choose Copy code and open GitHub, paste it there and approve.",
      `If its sign-in lacks ${CODE_NEEDS}, gh auth refresh -h github.com -s ${CODE_NEEDS} in a terminal adds it.`,
    ],
  },
  "bitbucket-token": {
    title: "Bitbucket · Atlassian API token",
    summary:
      "Use your Atlassian account's email in Matter and create a token with scopes for Bitbucket.",
    permissions: [
      { label: "User: Read", value: "read:user:bitbucket" },
      { label: "Workspaces: Read", value: "read:workspace:bitbucket" },
      { label: "Repositories: Read", value: "read:repository:bitbucket" },
      { label: "Pull requests: Read", value: "read:pullrequest:bitbucket" },
      { label: "Pull requests: Write", value: "write:pullrequest:bitbucket" },
    ],
    source: {
      label: "Create an API token",
      url: "https://id.atlassian.com/manage-profile/security/api-tokens",
    },
    steps: [
      "Choose Create API token with scopes.",
      "Name it, choose an expiry date, then Next.",
      "Choose Bitbucket, then Next. Select the scopes above.",
      "Choose Next, then Create token. Copy it and paste it below.",
    ],
  },
} as const;

export type ConnectionHelp = (typeof connectionNeeds)[keyof typeof connectionNeeds];

export const permissionList = (help: ConnectionHelp): string =>
  help.permissions
    .map(({ label, value }) =>
      label === "repo" || label === "read:org" || label === "gist" ? label : `${label} (${value})`,
    )
    .join(", ");

/** GitHub names alternative permission sets with semicolons, each set's
 * required permissions with commas. Keep that distinction in its guidance. */
export const githubPermissionWords = (required: string): string => {
  const names: Readonly<Record<string, string>> = {
    checks: "Checks",
    statuses: "Commit statuses",
    contents: "Contents",
    pull_requests: "Pull requests",
    issues: "Issues",
    metadata: "Metadata",
  };
  return required
    .split(";")
    .map((set) =>
      set
        .split(",")
        .map((permission) => {
          const [name = "", access] = permission.trim().split("=");
          return names[name] && (access === "read" || access === "write")
            ? `${names[name]}: ${access === "read" ? "Read-only" : "Read and write"}`
            : permission.trim();
        })
        .join(" and "),
    )
    .join(" or ");
};

// Bitbucket's refusal names no individual scope. Give the names from its token form.
export const bitbucketScopes = new Intl.ListFormat("en").format(
  connectionNeeds["bitbucket-token"].permissions.map(({ label }) => label),
);
export const bitbucketTokenNeeds = `The Bitbucket token needs ${bitbucketScopes}.`;
export const bitbucketTokenGuidance = "Replace the token in Code's Settings → Connections.";

/** Static manifest and marketplace prose are generated from the runtime's
 * lists by scripts/connections-docs.ts. */
export const connectingGuide = () =>
  Object.values(connectionNeeds)
    .map((help) =>
      [
        `### ${help.title}`,
        "",
        help.summary,
        "",
        ...help.permissions.map(({ label, value }) => `- ${label} — ${value}`),
        "",
        ...help.steps.map(
          (step, index) =>
            `${index + 1}. ${step.replace("below", "into Matter").replace("above", "listed here")}`,
        ),
        "",
        `[${help.source.label}](${help.source.url})`,
        ...(help === connectionNeeds["bitbucket-token"] ? ["", bitbucketReplacement] : []),
      ].join("\n"),
    )
    .join("\n\n");

export const connectingGuides = () => [
  {
    title: "Connect a host",
    body: [
      "Code Settings → Connections.",
      `GitHub: classic token with ${permissionList(connectionNeeds["github-token"])}. Fine-grained tokens can't show checks.`,
      connectionNeeds["github-token"].source.url,
      `GitHub CLI: ${permissionList(connectionNeeds["github-gh"])}.`,
      connectionNeeds["github-gh"].source.url,
      `Bitbucket: Atlassian email, API token scopes ${bitbucketScopes}.`,
      connectionNeeds["bitbucket-token"].source.url,
      bitbucketReplacement,
    ].join("\n"),
  },
];
