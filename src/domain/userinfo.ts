// What Code shows of a URL: never its userinfo. A clone's settings can hold an
// address with a password or token in it (`url.https://user:secret@host/.insteadOf`),
// and a setting's name, an address or a Git command reaches failures, cards,
// the command block and logs, which agents read too. The window imports
// this file, so no Node here.

/** A URL's scheme and `//`, then its userinfo: everything up to the last `@`
 * before the host ends (a password may hold an `@`). */
const USERINFO = /([a-z][a-z0-9+.-]*):\/\/([^/?#\s]*)@/gi;

/** SSH's schemes, whose user name is who to sign in as, not a secret. */
const SSH = /^(?:ssh|git\+ssh|ssh\+git)$/i;

/** `text` with the userinfo of every URL in it removed: `https://user:secret@host/x`
 * is shown as `https://host/x`. An SSH address keeps a user name with no
 * password (`ssh://git@host/x`), as the repository's own address may have it
 * and a command shown to run again needs it; so does `user@host:path`. */
export const withoutUserinfo = (text: string): string =>
  text.replace(USERINFO, (whole, scheme: string, userinfo: string) =>
    SSH.test(scheme) && !userinfo.includes(":") ? whole : `${scheme}://`,
  );
