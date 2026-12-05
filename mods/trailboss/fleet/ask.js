// A request one view leaves in shared state for another ({ ..., at }): taken only while
// fresh, so one left behind (its command never arrived) doesn't steer a later open.
export const ASK_MS = 10000;

export function fresh(ask, now) {
  return ask && typeof ask.at === "number" && now >= ask.at && now - ask.at < ASK_MS ? ask : null;
}
