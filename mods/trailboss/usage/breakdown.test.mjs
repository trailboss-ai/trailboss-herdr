// node mods/trailboss/usage/breakdown.test.mjs
import assert from "node:assert/strict";
import { byCost, quotaBar } from "./breakdown.js";

const rows = [{ key: "a", cost_usd: 1 }, { key: "b", cost_usd: 5 }, { key: "c", cost_usd: 3 }];
assert.deepEqual(byCost(rows, "day").map((r) => r.key), ["a", "b", "c"], "days keep their order");
assert.deepEqual(byCost(rows, "project").map((r) => r.key), ["b", "c", "a"]);
assert.deepEqual(rows.map((r) => r.key), ["a", "b", "c"], "not sorted in place");

assert.deepEqual(quotaBar({ used_percent: 62, pace_percent: 130 }), { used: 62, pace: 100, ahead: true });
assert.deepEqual(quotaBar({ used_percent: 20, pace_percent: 80 }), { used: 20, pace: 80, ahead: false });
assert.deepEqual(quotaBar({ used_percent: 3 }), { used: 3, pace: null, ahead: false }, "no pace yet: no marker");
assert.deepEqual(quotaBar({ note: "offline" }), { used: 0, pace: null, ahead: false });
console.log("breakdown.test.mjs: ok");
