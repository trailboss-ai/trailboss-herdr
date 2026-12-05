// The start-up resume's notice. Sessions it can't resume (a folder that's gone, no saved
// conversation) stay on the CLI's list, so the same skips come back at every Herdr start:
// say them once, and again only when the list changes. Pure, so resume.test.mjs runs it.

// Shared state: the skips last shown, so a restart doesn't repeat them.
export const SKIPS_KEY = "trailboss.resume.skips";

// The skipped rows, as one string to compare.
export const skipsKey = (rows) =>
  JSON.stringify((rows ?? []).filter((r) => r.action === "skipped").map((r) => [r.where, r.detail]).sort());

// Whether the start-up notice can stay quiet: nothing resumed, and the same skips as last shown.
export const sameSkips = (rows, shown) => !(rows ?? []).some((r) => r.action === "resumed") && skipsKey(rows) === shown;
