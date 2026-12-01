// A failure whose remedy is the person's trust, not another try: Code's Git
// refused to work in a clone whose own settings they haven't read.
import type { GitSettingsUntrusted } from "../src/domain/git/failures.ts";

const SETTINGS_UNTRUSTED: GitSettingsUntrusted["_tag"] = "GIT_SETTINGS_UNTRUSTED";

export const waitsForTrust = (code: string): boolean => code === SETTINGS_UNTRUSTED;
