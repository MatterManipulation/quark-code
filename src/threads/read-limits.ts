// What a review reads of files at most before it refuses rather than remove
// what it hasn't read: Delete's of a thread's folder, Remove's of a clone's
// own files. The services' words say it, so no Node here.
export const FILES_READ = 2_000;
export const BYTES_READ = 64 * 1024 * 1024;

/** The two limits as a person reads them. */
export const READ_LIMITS = `${FILES_READ.toLocaleString("en-US")} files and ${BYTES_READ / (1024 * 1024)} MB`;
