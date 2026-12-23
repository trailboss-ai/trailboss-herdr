// Which Trailboss CLI this mod works with (pure, so node can test it: cli.test.mjs).

// The oldest CLI this mod works with, and the --json version (`trailboss --json version`'s
// `api`) it reads. Raise `version` when the mod starts using a field a release added.
export const NEEDS = { version: "0.7.4", api: 1 };

// a < b, comparing 0.10.0 > 0.9.9 as numbers; a pre-release suffix (-rc1) is ignored.
export function older(a, b) {
  const p = (v) => String(v).split("-")[0].split(".").map((n) => parseInt(n, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  }
  return false;
}

// What's wrong with the CLI found, from `trailboss --json version` (null when it has no such
// command, i.e. it predates it): null when it's fine, else "missing", "old" or "newer-api".
export function cliProblem(found, v, needs = NEEDS) {
  if (!found) return "missing";
  if (!v?.version || older(v.version, needs.version)) return "old";
  // A newer api renamed or removed something this mod reads: the mod needs updating.
  if (v.api > needs.api) return "newer-api";
  return null;
}

// Whether the CLI found is on a paid tier (`version`'s `tier`): its paid commands work. A CLI
// without `tier` is free.
export const paidTier = (v) => Boolean(v?.tier) && v.tier !== "free";

// The status line for a problem.
export function problemText(problem, v, needs = NEEDS) {
  if (problem === "missing") return "Trailboss isn't installed";
  // No `version` command at all: older than any release this mod can name.
  if (problem === "old") return v?.version ? `Trailboss ${needs.version} needed (have ${v.version})` : "A newer Trailboss is needed";
  if (problem === "newer-api") return `Update the Trailboss mod for Trailboss ${v?.version}`;
  return "";
}

// Whether a layout has Trailboss's status-bar block (the mod with no `view`): tracking and
// resume only run while it's shown.
export function hasBlock(node) {
  if (Array.isArray(node)) return node.some(hasBlock);
  if (!node || typeof node !== "object") return false;
  if (node.type === "block" && node.content?.mod === "trailboss" && !node.content?.props?.view) return true;
  return Object.values(node).some(hasBlock);
}

// A window's size while its corner grip is dragged: `from` plus the pointer's move times `k`
// (2 for a centered dialog, which grows on both sides), kept between `min` and the space `room`
// leaves (null when unknown).
export function fitSize(size, min, room) {
  const fit = (n, lo, hi) => Math.round(Math.max(lo, hi ? Math.min(hi, n) : n));
  return { width: fit(size.width, min.width, room?.width), height: fit(size.height, min.height, room?.height) };
}
export const dragSize = (from, start, pos, k) => ({ width: from.width + (pos.x - start.x) * k, height: from.height + (pos.y - start.y) * k });
