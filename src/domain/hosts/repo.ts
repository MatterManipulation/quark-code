// A repository on one of the two hosts Code works with, read only from a
// parsed remote address: its host exactly github.com or bitbucket.org, over
// https, ssh or git on the scheme's own port, with an owner and a name; over
// SSH also Atlassian's own alias for Bitbucket, ssh.bitbucket.org. A
// lookalike host, another port or a deeper path is no host repository. The
// address stays as the person gave it; only the host repository is read.
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const Host = Schema.Literals(["github.com", "bitbucket.org"]);
export type Host = typeof Host.Type;

export const HostRepo = Schema.Struct({
  host: Host,
  /** GitHub's owner, Bitbucket's workspace. */
  owner: Schema.String,
  name: Schema.String,
});
export type HostRepo = typeof HostRepo.Type;

/** Each host's name as the person reads it. */
export const hostName = (host: Host): string => (host === "github.com" ? "GitHub" : "Bitbucket");

/** `owner/name`, as both hosts write a repository. */
export const repoSlug = (repo: HostRepo): string => `${repo.owner}/${repo.name}`;

/** Whether two name one repository: hosts compare them without case. */
export const sameRepo = (one: HostRepo, other: HostRepo) =>
  one.host === other.host && repoSlug(one).toLowerCase() === repoSlug(other).toLowerCase();

const SCHEME_PORTS: Readonly<Record<string, string>> = { https: "443", ssh: "22", git: "9418" };
const SCP = /^(?:[^@/:]+@)?([^/:@]+):(?!\/\/)(.+)$/;

/** Hosts' other names for SSH alone, each read as the host it names. */
const SSH_ALIASES: Readonly<Record<string, Host>> = { "ssh.bitbucket.org": "bitbucket.org" };

const hostOf = (hostname: string, ssh: boolean): Option.Option<Host> => {
  const lower = hostname.toLowerCase();
  if (Schema.is(Host)(lower)) return Option.some(lower);
  const alias = ssh ? SSH_ALIASES[lower] : undefined;
  return alias === undefined ? Option.none() : Option.some(alias);
};

const fromPath = (host: Host, path: string): Option.Option<HostRepo> => {
  const parts = path
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/i, "")
    .split("/");
  const [owner, name] = parts;
  return parts.length === 2 && owner && name ? Option.some({ host, owner, name }) : Option.none();
};

/** The host repository a remote address names, compared exactly; none for any other. */
export const hostRepoOf = (remote: string): Option.Option<HostRepo> => {
  const address = remote.trim();
  const scp = SCP.exec(address);
  if (scp && !address.includes("://")) {
    const [, hostname = "", path = ""] = scp;
    // An address of the form user@host:path is SSH's.
    return Option.flatMap(hostOf(hostname, true), (host) => fromPath(host, path));
  }
  if (!URL.canParse(address)) return Option.none();
  const url = new URL(address);
  const port = SCHEME_PORTS[url.protocol.slice(0, -1)];
  if (port === undefined || (url.port !== "" && url.port !== port)) return Option.none();
  return Option.flatMap(hostOf(url.hostname, url.protocol === "ssh:"), (host) =>
    fromPath(host, url.pathname),
  );
};
