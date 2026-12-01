// Run with node scripts/connections-docs.ts, or by its path from any folder.
import { readFileSync, writeFileSync } from "node:fs";
import {
  connectingGuide,
  connectingGuides,
  connectionNeeds,
} from "../src/domain/hosts/connection-needs.ts";

const readme = new URL("../README.md", import.meta.url);
const manifest = new URL("../quark.json", import.meta.url);
const start = "<!-- code-connections:start -->";
const end = "<!-- code-connections:end -->";
const body = connectingGuide();
const text = readFileSync(readme, "utf8");
const section = `${start}\n## Connect a host\n\n${body}\n${end}`;
writeFileSync(
  readme,
  text.includes(start)
    ? text.slice(0, text.indexOf(start)) + section + text.slice(text.indexOf(end) + end.length)
    : text.replace("## Using Code", `${section}\n\n## Using Code`),
);
const quark = JSON.parse(readFileSync(manifest, "utf8"));
const guides = connectingGuides();
const titles = new Set([
  "Connect a host",
  ...Object.values(connectionNeeds).map(({ title }) => title),
]);
// Each generated guide keeps its place among the others; a new one goes last.
const kept: { title: string; body: string }[] = quark.guides.filter(
  (guide: { title: string }) =>
    !titles.has(guide.title) || guides.some((each) => each.title === guide.title),
);
quark.guides = [
  ...kept.map((guide) => guides.find((each) => each.title === guide.title) ?? guide),
  ...guides.filter((guide) => !kept.some((each) => each.title === guide.title)),
];
writeFileSync(manifest, `${JSON.stringify(quark, null, 2)}\n`);
