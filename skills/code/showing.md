# Show something beside a thread

A Code thread holds live items beside its conversation: a page of Browser's, a terminal, a device, a project, any quark's gluon, or a video file. The person sees the one in front at the panel's size, the others a press apart, and adds their own with + or with Beside on an item in the thread's conversation. Each stays its own quark's: holding grants nothing, and letting go closes nothing.

## Show one

`show_beside_thread` takes the thread (leave it out for your own) and one of:

- `address`: a page to open as your own Browser tab and hold, on any port: `localhost:4173` or a whole `https://` address. Start the server first, then show it.
- `gluon`: an item of any quark, exactly as `matter_gluons` or its quark's tool gave it: `{ quark, kind, id }`. A tab from `matter_browser_open` is `{ quark: "browser", kind: "tab", id }`; a terminal from `matter_terminal_open` is `{ quark: "terminal", kind: "terminal", id }`.
- `video`: the absolute path of a `.webm`, `.mp4` or `.mov`, such as the recording `matter_record` answered, to show the person the flow you built working. It plays in the panel; `holds` names it `{ quark: "code", kind: "video", id: <path> }`.

It brings the item forward wherever a window shows the thread and answers `{ held: { quark, kind, id, title } }`. Go on with the item's own quark's tools on that `id`: for a page, Browser's snapshot, act and logs. Showing an item again brings it forward; it is never held twice.

Both answers list what the thread `holds` now. `arrange_beside_thread` takes `keep` (items to keep, first, in the order the person should see them) and `letGo` (items to let go: they stay open in their own quarks), each as `holds` names it. An item you don't name stays where it is, as does one the person added since you read.

Any quark's item can be shown this way, a device or a project as much as a tab. Matter refuses one its quark doesn't offer (`GLUON_KIND_UNKNOWN`, naming the kinds it does), one that is gone (`GLUON_GONE`) and one of a quark that isn't running (`DEPENDENCY_UNAVAILABLE`).

## When not to

- To check a page yourself, read it with Browser's tools: show it when the person should look.
- A worktree's dev server on its `PORT` is listed in the panel already; show it when you want the person to see it now.

The tool needs "Change threads"; then your mode decides.
