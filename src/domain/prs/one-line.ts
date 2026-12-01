// A host's one-line string (a name, a path, an address) as Code quotes it:
// its white space, line breaks included, made one space, so nothing in it
// can start a line of its own that reads as Code's words. Fix's message and
// Watch PR's wake both quote through it.

export const oneLine = (text: string): string => text.replace(/\s+/gu, " ").trim();
