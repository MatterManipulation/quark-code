// Run with node scripts/connections-docs.ts, or by its path from any folder.
import { readFileSync, writeFileSync } from "node:fs";
import { connectingGuide, connectingGuides } from "../src/domain/hosts/connection-needs.ts";

const readme = new URL("../README.md", import.meta.url);
const manifest = new URL("../quark.json", import.meta.url);
const start = "<!-- code-connections:start -->";
const end = "<!-- code-connections:end -->";
const body = connectingGuide();
const text = readFileSync(readme, "utf8");
const section = `${start}\n## Connect a host\n\n${body}\n${end}`;
writeFileSync(
  readme,
  text.slice(0, text.indexOf(start)) + section + text.slice(text.indexOf(end) + end.length),
);
const quark = JSON.parse(readFileSync(manifest, "utf8"));
const guides = connectingGuides();
quark.guides = quark.guides.map(
  (guide: { title: string }) => guides.find((each) => each.title === guide.title) ?? guide,
);
writeFileSync(manifest, `${JSON.stringify(quark, null, 2)}\n`);
