import assert from "node:assert/strict";
import { fresh, ASK_MS } from "./ask.js";

const ask = { folder: "/w/api", session: "claude:s1", at: 1000 };
assert.equal(fresh(ask, 1000), ask);
assert.equal(fresh(ask, 1000 + ASK_MS - 1), ask);
assert.equal(fresh(ask, 1000 + ASK_MS), null, "stale");
assert.equal(fresh(ask, 999), null, "from the future");
assert.equal(fresh(null, 1000), null);
assert.equal(fresh({ folder: "/w" }, 1000), null, "no time");
console.log("ask: ok");
