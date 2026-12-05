// node mods/trailboss/fleet/resume.test.mjs
import assert from "node:assert/strict";
import { skipsKey, sameSkips } from "./resume.js";

const gone = { action: "skipped", where: "api / Claude Code", detail: "its folder is gone" };
const none = { action: "skipped", where: "web / Codex", detail: "no saved conversation to resume" };
const yours = { action: "run it yourself", where: "pid:1", detail: "cd /work && claude --resume x" };
const back = { action: "resumed", where: "api / Claude Code", detail: "" };

const shown = skipsKey([gone, none]);
assert.equal(skipsKey([none, yours, gone]), shown, "order and other rows don't matter");
assert.equal(sameSkips([none, gone], shown), true);
assert.equal(sameSkips([gone], shown), false, "the list changed");
assert.equal(sameSkips([gone, none, back], shown), false, "something was resumed");
assert.equal(sameSkips([gone, none], undefined), false, "never shown");
console.log("resume.test.mjs: ok");
