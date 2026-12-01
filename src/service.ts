// Code's settings and commands. Its services are declared beside their
// owners: `repositories/service.ts` and `threads/service.ts`. The window
// imports this file: no Node here.
import { defineCommands, defineSettings, Setting } from "@matter/sdk";
import { views } from "../ui/views.ts";
import { EDITORS } from "./around/editors.ts";

/** Code's rows in Matter's settings. */
export const settings = defineSettings({
  branchPrefix: Setting.text({
    title: "Branch prefix",
    help: "New branches use this prefix followed by a slash.",
    default: "code",
    maxLength: 40,
  }),
  writingStyle: Setting.select({
    title: "Commit and PR style",
    help: "Drafts commits and pull requests in this style.",
    options: [
      { value: "repository", label: "The repository's own" },
      { value: "conventional", label: "Conventional Commits" },
      { value: "own", label: "My instructions" },
    ],
    default: "repository",
  }),
  writingInstructions: Setting.text({
    title: "My instructions",
    help: "What Code's drafts follow when the style is My instructions.",
    multiline: true,
    default: "",
    maxLength: 2000,
  }),
  prKind: Setting.select({
    title: "New pull requests",
    help: "Remembers the last choice in the pull request dialog.",
    options: [
      { value: "ready", label: "Ready for review" },
      { value: "draft", label: "Draft" },
    ],
    default: "ready",
  }),
  prTemplate: Setting.toggle({
    title: "Follow the pull request template",
    help: "Uses the repository’s template when drafting a pull request.",
    default: true,
  }),
  dropAgentCoAuthors: Setting.toggle({
    title: "Remove agent credits on merge",
    help: "Takes agents’ Co-Authored-By lines out of the merge commit.",
    default: false,
  }),
  editor: Setting.select({
    title: "Editor",
    help: "Opens file links in this app.",
    options: [
      { value: "none", label: "No external editor" },
      ...EDITORS.map((editor) => ({ value: editor.id, label: editor.name })),
    ],
    default: "none",
  }),
  diffLayout: Setting.select({
    title: "Diff layout",
    help: "Puts removed and added lines above or beside each other.",
    options: [
      { value: "stacked", label: "Stacked" },
      { value: "split", label: "Side by side" },
    ],
    default: "stacked",
  }),
  diffWrap: Setting.toggle({
    title: "Wrap long lines",
    help: "Keeps diff lines within the panel’s width.",
    default: true,
  }),
  diffWhitespace: Setting.toggle({
    title: "Hide whitespace changes",
    help: "Leaves changes to spaces, tabs and line breaks out of diffs.",
    default: true,
  }),
  diffHideTests: Setting.toggle({
    title: "Hide test files",
    help: "Also hides mocks and fixtures, identified by their names and folders.",
    default: false,
  }),
  diffColors: Setting.select({
    title: "Diff colours",
    help: "Sets the colours of added and removed lines.",
    options: [
      { value: "red-green", label: "Green and red" },
      { value: "blue-orange", label: "Blue and orange" },
    ],
    default: "red-green",
  }),
});

/** Go to thread 1 to 9 in the list, as T3 Code's Mod+1 to Mod+9 do. */
const threadJumps = Object.fromEntries(
  Array.from({ length: 9 }, (_, at) => [
    `thread${at + 1}`,
    { title: `Go to thread ${at + 1} in the list`, keys: [`Mod+${at + 1}`], inFields: true },
  ]),
) as Record<
  `thread${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`,
  { title: string; keys: string[]; inFields: true }
>;

// T3 Code's shortcuts, with its default keys, for what Code has. Toggling the
// thread list and the review panel is Matter's frame's (its title row's
// buttons); the preview's has no counterpart yet.
export const commands = defineCommands({
  newThread: {
    title: "New thread",
    keys: ["Mod+N", "Mod+Shift+O"],
    inFields: true,
    open: { view: views.start },
  },
  repositories: {
    title: "Repositories",
    keys: [],
    inFields: true,
    open: { view: views.repositories },
  },
  addRepository: { title: "Add a repository", keys: [], inFields: true },
  worktrees: { title: "Worktrees", keys: [], inFields: true, open: { view: views.worktrees } },
  pullRequests: { title: "Pull requests", keys: [], inFields: true, open: { view: views.pulls } },
  /** The draft's own: it starts the thread and stays on a fresh draft. */
  sendAndStay: {
    title: "Send and start another thread",
    keys: ["Mod+Enter", "Mod+Alt+Enter"],
    inFields: true,
  },
  previousThread: { title: "Go to the thread above", keys: ["Mod+Shift+["], inFields: true },
  nextThread: { title: "Go to the thread below", keys: ["Mod+Shift+]"], inFields: true },
  ...threadJumps,
  newScratchThread: {
    title: "New thread with no repository",
    keys: ["Mod+Alt+N"],
    inFields: true,
    open: { view: views.start, params: { scratch: true } },
  },
  settleThread: { title: "Settle this thread", keys: ["Mod+Shift+S"], inFields: true },
  pinThread: { title: "Pin or unpin this thread", keys: ["Mod+Shift+P"], inFields: true },
  /** The list's latest Undo (a move or a settle); in a text field, ⌘Z is the field's. */
  undoInList: { title: "Undo the last change to the thread list", keys: ["Mod+Z"] },
  copyPrNumber: { title: "Copy the pull request's number", keys: ["Mod+Shift+K"], inFields: true },
  openIn: { title: "Open this thread in…", keys: ["Mod+O"], inFields: true },
  toggleTerminal: { title: "Show or hide the thread's terminal", keys: ["Mod+J"], inFields: true },
});
