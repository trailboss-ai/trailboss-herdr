// Which plan windows to warn about: those on pace to run out before they reset, once per
// window (provider, window and reset time). `warned` is what was already warned about, kept
// in shared state so another copy of the block, or a restart, doesn't repeat it.
export function toWarn(rows, warned, nowS) {
  const keep = Object.fromEntries(Object.entries(warned ?? {}).filter(([, resetsAt]) => resetsAt > nowS));
  const warn = [];
  for (const q of rows ?? []) {
    if (!(q.pace_percent > 100) || !q.resets_at || q.resets_at <= nowS) continue;
    const key = `${q.provider}:${q.window}:${q.resets_at}`;
    if (key in keep) continue;
    keep[key] = q.resets_at;
    warn.push(q);
  }
  return { warn, warned: keep };
}

// "Claude 5h limit in ~40m at this pace", from `limit_in`; a CLI without it:
// "Claude 5h limit: on pace for 130% before it resets".
export function warning(q) {
  const name = q.provider[0].toUpperCase() + q.provider.slice(1);
  return {
    title: q.limit_in
      ? `${name} ${q.window} limit in ~${q.limit_in} at this pace`
      : `${name} ${q.window} limit: on pace for ${Math.round(q.pace_percent)}% before it resets`,
    body: `${Math.round(q.used_percent ?? 0)}% used; resets in ${q.resets_in ?? "?"}`,
  };
}
