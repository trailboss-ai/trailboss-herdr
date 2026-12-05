// The dashboard's Usage breakdown and Quota bars (pure, so node can test them: breakdown.test.mjs).

// What the Usage tab can break the last 14 days down by: `usage --by <by>`.
export const BY = [["day", "Day"], ["project", "Project"], ["session", "Session"]];

// Days stay in date order; projects and sessions go most expensive first.
export const byCost = (rows, by) => (by === "day" ? rows : [...rows].sort((a, b) => (b.cost_usd ?? 0) - (a.cost_usd ?? 0)));

// A quota window's bar: filled to used_percent, a marker at pace_percent (null with no pace),
// both as 0–100; `ahead` when the window is on pace to run out before it resets.
export function quotaBar(q) {
  const clamp = (x) => Math.max(0, Math.min(100, x));
  return {
    used: clamp(q.used_percent ?? 0),
    pace: q.pace_percent == null ? null : clamp(q.pace_percent),
    ahead: (q.pace_percent ?? 0) > 100,
  };
}
