// A stand-in for `gh auth login --hostname github.com --web` run with no
// terminal, printing what gh 2.88.1 prints (fixtures/gh) and ending as the
// test says: node gh-stand-in.mjs <folder> <ending> <gh's arguments…>.
// It notes its PID and what it was started with in <folder>, prints its
// code and waits, as gh polls GitHub, until <folder>/done appears (the
// person has done their part on GitHub's page: a file, as signals other
// than a kill don't reach a process on Windows); then it ends as `ending` says. `offline`
// ends at once, before any code, as gh does when GitHub can't be reached.
// `approves` writes the token `gh auth token` then prints, as gh keeps its sign-in.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [folder, ending, ...args] = process.argv.slice(2);
const fixture = (name) => readFileSync(new URL(`fixtures/gh/${name}`, import.meta.url), "utf8");
writeFileSync(
  join(folder, "started.json"),
  JSON.stringify({
    pid: process.pid,
    args,
    prompt: process.env.GH_PROMPT_DISABLED ?? null,
    colour: process.env.NO_COLOR ?? null,
  }),
);

const end = (printed, code) => process.stderr.write(printed, () => process.exit(code));

if (ending === "offline") end(fixture("login-offline.txt"), 1);
else {
  process.stderr.write(fixture("login-waiting.txt"));
  // Polls as gh polls GitHub, until the test says the person is done.
  const polling = setInterval(() => {
    if (!existsSync(join(folder, "done"))) return;
    clearInterval(polling);
    if (ending === "approves") {
      writeFileSync(join(folder, "token"), "gho_signed_in");
      end(fixture("login-approved.txt"), 0);
    } else end(fixture(ending === "declines" ? "login-declined.txt" : "login-expired.txt"), 1);
  }, 20);
}
