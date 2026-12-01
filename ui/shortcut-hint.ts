// Quarks can read declared defaults, not the person's resolved key overrides.
// Say "default" rather than claiming that a rebound shortcut is still active.
export function shortcutHint(
  title: string,
  command: { readonly spec: { readonly keys: readonly string[] } },
): string {
  const key = command.spec.keys[0];
  if (!key) return title;
  const shown = /Mac|iPhone|iPad|iPod/.test(navigator.platform)
    ? key.replace("Mod+", "⌘")
    : key.replace("Mod", "Ctrl");
  return `${title} (default ${shown})`;
}
