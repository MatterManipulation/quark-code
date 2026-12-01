import { assert, describe, it } from "@effect/vitest";
import * as Option from "effect/Option";
import { hostRepoOf } from "../../../src/domain/hosts/repo.ts";

describe("A remote's host repository", () => {
  it("reads GitHub and Bitbucket over https, ssh and scp-style", () => {
    assert.deepStrictEqual(
      [
        "https://github.com/acme/app.git",
        "git@github.com:acme/app.git",
        "ssh://git@bitbucket.org/team/site",
        "https://GitHub.com:443/acme/app/",
      ].map(hostRepoOf),
      [
        Option.some({ host: "github.com", owner: "acme", name: "app" }),
        Option.some({ host: "github.com", owner: "acme", name: "app" }),
        Option.some({ host: "bitbucket.org", owner: "team", name: "site" }),
        Option.some({ host: "github.com", owner: "acme", name: "app" }),
      ],
    );
  });

  it("reads Atlassian's SSH alias as Bitbucket, over SSH alone", () => {
    // The address Bitbucket's own clone dialog gives for SSH.
    const bitbucket = {
      host: "bitbucket.org",
      owner: "acme",
      name: "acmecloud.web.dashboards-test",
    };
    assert.deepStrictEqual(
      [
        "git@ssh.bitbucket.org:acme/acmecloud.web.dashboards-test.git",
        "ssh://git@ssh.bitbucket.org/acme/acmecloud.web.dashboards-test.git",
      ].map(hostRepoOf),
      [Option.some(bitbucket), Option.some(bitbucket)],
    );
    for (const remote of [
      "https://ssh.bitbucket.org/acme/repo",
      "git@ssh.github.com:acme/app.git",
      "git@ssh.bitbucket.org.evil.example:team/site.git",
    ])
      assert.isTrue(Option.isNone(hostRepoOf(remote)), remote);
  });

  it("names no host repository for a lookalike, another port, a deeper path or a folder", () => {
    for (const remote of [
      "https://github.com.evil.example/acme/app",
      "https://github.com:8443/acme/app",
      "https://gitlab.com/group/sub/app",
      "https://github.com/acme",
      "/Users/ada/app",
      "file:///tmp/app",
    ])
      assert.isTrue(Option.isNone(hostRepoOf(remote)), remote);
  });
});
