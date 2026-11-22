// node mods/trailboss/serve.test.mjs
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  serveRoute,
  tokenPaths,
  utf8Decoder,
  responseParser,
  sseParser,
  serveClient,
  followOnce,
  follow,
  closeIfStalled,
  backoff,
  STALL_MS,
} from "./serve.js";

// ------------------------------------------------------------------------------ routes

assert.equal(serveRoute(["live"]), "/live");
assert.equal(serveRoute(["live", "--board"]), "/live/board");
assert.equal(serveRoute(["live", "--board", "--all"]), "/live/board?all");
assert.equal(serveRoute(["live", "--all"]), null); // --all only with --board
assert.equal(serveRoute(["live", "--pin", "t1"]), null); // an action
assert.equal(serveRoute(["sessions", "-n", "120", "--agent", "claude,codex"]), "/sessions?limit=120&agent=claude%2Ccodex");
assert.equal(serveRoute(["search", "-n", "200", "fix", "the bug"]), "/search?limit=200&q=fix&q=the%20bug");
assert.equal(serveRoute(["search", "-n", "5"]), null); // no words
assert.equal(serveRoute(["thread", "claude:s-1"]), "/thread/claude%3As-1");
assert.equal(serveRoute(["thread", "claude:s-1", "--tree"]), "/thread/claude%3As-1?tree");
assert.equal(serveRoute(["thread"]), null);
assert.equal(serveRoute(["recap", "claude:s-1"]), "/recap?session=claude%3As-1");
assert.equal(serveRoute(["usage", "--by", "day", "--since", "2026-01-01"]), "/usage?by=day&since=2026-01-01");
assert.equal(serveRoute(["quota", "--provider", "claude"]), "/quota?provider=claude");
assert.equal(serveRoute(["insights", "--period", "year", "--year", "2026", "--no-cache", "--monday"]), "/insights?period=year&year=2026&no-cache&monday");
assert.equal(serveRoute(["stats"]), "/stats");
assert.equal(serveRoute(["queue"]), "/queue");
assert.equal(serveRoute(["queue", "rm", "q1"]), null);
assert.equal(serveRoute(["task", "ls"]), null);
assert.equal(serveRoute(["until", "ls"]), null);
assert.equal(serveRoute(["events"]), null); // the stream, not a read
assert.equal(serveRoute(["sessions", "-n"]), null);
assert.equal(serveRoute(["sessions", "--db", "x"]), null);
assert.equal(serveRoute(["toString"]), null);
assert.equal(serveRoute([]), null);

assert.deepEqual(tokenPaths("/h", ""), ["/h/.local/share/trailboss/serve-token", "/h/Library/Application Support/trailboss/serve-token"]);
assert.deepEqual(tokenPaths("/h", "/x").slice(0, 1), ["/x/trailboss/serve-token"]);
assert.equal(tokenPaths("/h", "/h/.local/share").length, 2);

// --------------------------------------------------------------------------- parsing

{
  const d = utf8Decoder();
  const b = Buffer.from("a·é😀b", "utf8");
  let s = "";
  for (const x of b) s += d(Uint8Array.of(x)); // one byte at a time
  assert.equal(s, "a·é😀b");
}
{
  const p = responseParser();
  const raw = Buffer.from("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: text/event-stream\r\n\r\n5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n");
  let body = "";
  for (let i = 0; i < raw.length; i += 3) for (const c of p.feed(raw.subarray(i, i + 3))) body += Buffer.from(c).toString();
  assert.equal(p.head().status, 200);
  assert.equal(p.head().headers["content-type"], "text/event-stream");
  assert.equal(body, "hello world");
  assert.equal(p.done(), true);
}
{
  const p = responseParser();
  const out = p.feed(Buffer.from("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n{\"error\":\"no\"}"));
  assert.equal(p.head().status, 401);
  assert.equal(Buffer.from(out[0]).toString(), '{"error":"no"}');
}
{
  const p = sseParser();
  const got = [
    ...p.feed(": keep-alive\n\nid: 1\r\nevent: needs_you\r\ndata: {\"a\":"),
    ...p.feed("1}\r\n\r\nid: 2\nevent: live\ndata: [1,\ndata: 2]\n\n"),
    ...p.feed("data: x\n\n"),
  ];
  assert.deepEqual(got, [
    { event: "needs_you", data: '{"a":1}', id: "1" },
    { event: "live", data: "[1,\n2]", id: "2" },
    { event: "message", data: "x", id: "2" },
  ]);
}
assert.equal(backoff(1), 2000);
assert.equal(backoff(3), 8000);
assert.equal(backoff(20), 60000);

// ------------------------------------------------------------------- a fake server

const TOKEN = "test-token-not-real";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-serve-"));
const tokenFile = path.join(dir, "trailboss", "serve-token");
fs.mkdirSync(path.dirname(tokenFile));
fs.writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });

const LIVE1 = [{ where: "t1 work · app", agent: "claude", status: "blocked" }];
const LIVE2 = [{ where: "t1 work · app", agent: "claude", status: "working" }];
const NEEDS = { kind: "needs_you", key: "herdr:t1", where: "t1 work · app", agent: "claude" };
const TURN = { kind: "turn_finished", key: "herdr:t1", where: "t1 work · app", agent: "claude" };

// Every request it got, and how /events answers: a list of frames per connection.
function fakeServer({ version = "0.7.8", api = 1, eventsStatus = 200 } = {}) {
  const seen = [];
  const streams = [];
  const srv = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization, last: req.headers["last-event-id"] ?? null, host: req.headers.host });
    if (req.headers.authorization !== `Bearer ${srv.token ?? TOKEN}`) {
      res.writeHead(401, { "WWW-Authenticate": "Bearer", "Content-Type": "application/json" });
      return res.end('{"error":"unauthorized"}\n');
    }
    if (req.url === "/version") return res.end(JSON.stringify({ api, version }) + "\n");
    if (req.url === "/live") return res.end(JSON.stringify(LIVE1) + "\n");
    if (req.url.startsWith("/search")) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end('{"error":"bad query"}\n');
    }
    if (req.url === "/events") {
      if (eventsStatus !== 200) {
        res.writeHead(eventsStatus, { "Content-Type": "application/json" });
        return res.end('{"error":"busy"}\n');
      }
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.flushHeaders();
      streams.push(res);
      srv.onStream?.(res, req.headers["last-event-id"] ?? null);
      return;
    }
    res.writeHead(404);
    res.end('{"error":"no such endpoint"}\n');
  });
  srv.seen = seen;
  srv.streams = streams;
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok(srv)));
}

const close = (srv) =>
  new Promise((ok) => {
    for (const s of srv.streams) s.destroy();
    srv.close(() => ok());
  });

// The mod's io, on node: Herdr's `net` socket shape over node's.
function nodeSocket(host, port) {
  return new Promise((ok, fail) => {
    const s = net.connect(port, host);
    const chunks = [];
    let waiting = null;
    let ended = false;
    const wake = () => {
      if (!waiting) return;
      const w = waiting;
      waiting = null;
      w(chunks.length ? new Uint8Array(chunks.shift()) : null);
    };
    s.on("data", (c) => {
      chunks.push(c);
      wake();
    });
    s.on("end", () => {
      ended = true;
      wake();
    });
    s.on("close", () => {
      ended = true;
      wake();
    });
    s.on("error", (e) => (ended ? null : fail(e)));
    s.on("connect", () =>
      ok({
        write: (t) => new Promise((done) => s.write(t, () => done())),
        read: () => (chunks.length ? Promise.resolve(new Uint8Array(chunks.shift())) : ended ? Promise.resolve(null) : new Promise((w) => (waiting = w))),
        close: () => s.destroy(),
      }),
    );
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const io = (port) => ({
  fetch: (url, o) => fetch(url, o),
  readFile: async (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null),
  paths: () => [path.join(dir, "missing", "serve-token"), tokenFile],
  port: () => port,
  now: () => Date.now(),
  api: 1,
  connect: nodeSocket,
  sleep: (ms) => sleep(Math.min(ms, 20)), // tests don't wait out the back-off
});

const eventsFrame = (id, name, data) => `id: ${id}\nevent: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

// Reads come from the server, with the token, and the same JSON as the CLI's.
{
  const srv = await fakeServer();
  const port = srv.address().port;
  const c = serveClient(io(port));
  assert.deepEqual(await c.get(["live"]), LIVE1);
  assert.equal(await c.get(["live", "--pin", "t1"]), undefined); // an action: the CLI runs it
  // A refused query: the CLI runs it (and says why), and the server still answers the next.
  assert.equal(await c.get(["search", "x"]), undefined);
  assert.deepEqual(await c.get(["live"]), LIVE1);
  assert.ok(srv.seen.every((r) => r.auth === `Bearer ${TOKEN}` && r.host === `127.0.0.1:${port}`));
  assert.ok(srv.seen.every((r) => !r.url.includes(TOKEN)));
  await close(srv);
}

// No server: the CLI runs it, and the server isn't asked again for a while.
{
  const srv = await fakeServer();
  const port = srv.address().port;
  await close(srv);
  let now = 1000;
  const c = serveClient({ ...io(port), now: () => now });
  assert.equal(await c.get(["live"]), undefined);
  const srv2 = await new Promise((ok) => {
    const s = http.createServer((_q, r) => r.end("[]\n"));
    s.listen(port, "127.0.0.1", () => ok(s));
  }).catch(() => null);
  if (srv2) {
    assert.equal(await c.get(["live"]), undefined); // still backing off
    srv2.close();
  }
}

// A wrong token (401): the CLI runs it, the error never carries the token, and the file is
// read again, so a new token is picked up once the back-off is over.
{
  const srv = await fakeServer();
  srv.token = "another-token";
  const port = srv.address().port;
  let now = 1000;
  const c = serveClient({ ...io(port), now: () => now });
  assert.equal(await c.get(["live"]), undefined);
  fs.writeFileSync(tokenFile, "another-token\n");
  now += 31000;
  assert.deepEqual(await c.get(["live"]), LIVE1);
  fs.writeFileSync(tokenFile, `${TOKEN}\n`);
  await close(srv);
}

// A server older than the mod reads, or with another api: the CLI runs it.
for (const v of [{ version: "0.7.7" }, { api: 2 }]) {
  const srv = await fakeServer(v);
  const c = serveClient(io(srv.address().port));
  assert.equal(await c.get(["live"]), undefined);
  await close(srv);
}

// Following: events, then the look's live rows, as { live, events }.
{
  const srv = await fakeServer();
  const port = srv.address().port;
  srv.onStream = (res) => res.write(": hi\n\n" + eventsFrame("a-1", "needs_you", NEEDS) + eventsFrame("a-2", "live", LIVE1));
  const got = [];
  let opened = false;
  const r = await followOnce(io(port), {
    port,
    token: TOKEN,
    lastId: null,
    onOpen: () => (opened = true),
    onEvent: (e) => {
      got.push(e);
      if (got.length === 2) srv.streams[0].end();
    },
  });
  assert.equal(opened, true);
  assert.equal(r.status, 200);
  assert.equal(r.lastId, "a-2");
  assert.deepEqual(got.map((e) => [e.event, JSON.parse(e.data)]), [["needs_you", NEEDS], ["live", LIVE1]]);
  assert.equal(srv.seen.at(-1).auth, `Bearer ${TOKEN}`);
  await close(srv);
}

// Resuming after a disconnect: the second connection sends the last id, and gets what it
// missed, then the latest live.
{
  const srv = await fakeServer();
  const port = srv.address().port;
  srv.onStream = (res, last) => {
    if (!last) {
      res.write(eventsFrame("b-1", "live", LIVE1));
      setTimeout(() => res.destroy(), 30); // dropped
    } else if (last === "b-1") {
      res.write(eventsFrame("b-2", "turn_finished", TURN) + eventsFrame("b-3", "live", LIVE2));
    }
  };
  const looks = [];
  const changes = [];
  const state = {};
  let stop = false;
  const c = serveClient(io(port));
  const done = follow(io(port), c, state, {
    onLook: (live, events) => {
      looks.push({ live, events });
      if (looks.length === 2) stop = true;
    },
    onChange: (on) => changes.push(on),
    stopped: () => stop,
  });
  for (let i = 0; i < 200 && looks.length < 2; i++) await sleep(10);
  for (const s of srv.streams) s.end();
  await done;
  assert.deepEqual(looks, [
    { live: LIVE1, events: [] },
    { live: LIVE2, events: [TURN] },
  ]);
  const events = srv.seen.filter((r) => r.url === "/events");
  assert.deepEqual(events.map((r) => r.last), [null, "b-1"]);
  assert.equal(changes[0], true);
  assert.equal(changes.at(-1), false);
  assert.equal(state.streaming, false);
  await close(srv);
}

// /events refused (401) or no server: never streaming, and reads go to the CLI.
{
  const srv = await fakeServer({ eventsStatus: 401 });
  const port = srv.address().port;
  const state = {};
  let tries = 0;
  const c = serveClient(io(port));
  await follow(io(port), c, state, { onLook: () => assert.fail("no looks"), stopped: () => tries++ >= 2 });
  assert.equal(state.streaming, false);
  assert.equal(await c.get(["live"]), undefined); // backing off after the failure
  await close(srv);
}
{
  const srv = await fakeServer();
  const port = srv.address().port;
  await close(srv);
  const state = {};
  let tries = 0;
  const c = serveClient(io(port));
  await follow(io(port), c, state, { onLook: () => assert.fail("no looks"), stopped: () => tries++ >= 3 });
  assert.equal(state.streaming, false);
}

// No port (the server turned off for the mod): nothing is asked.
{
  const c = serveClient({ ...io(null), port: () => null, fetch: () => assert.fail("no request") });
  assert.equal(await c.get(["live"]), undefined);
}

// A stream that has sent nothing for a while is closed, so follow() follows again.
{
  let closed = false;
  const state = { streaming: true, sock: { close: () => (closed = true) }, lastByte: 0 };
  assert.equal(closeIfStalled(state, STALL_MS - 1), false);
  assert.equal(closeIfStalled(state, STALL_MS), true);
  assert.equal(closed, true);
  assert.equal(closeIfStalled({ streaming: false, sock: state.sock, lastByte: 0 }, STALL_MS * 2), false);
}

fs.rmSync(dir, { recursive: true, force: true });
console.log("serve: ok");
