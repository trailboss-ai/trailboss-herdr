// Reading from `trailboss serve` when one is running: the read endpoints instead of starting
// the CLI, and `GET /events` instead of polling `trailboss events`. Every endpoint answers what
// its command prints with --json, so the views read the same JSON either way. Pure apart from
// the `io` passed in (connect, fetch, readFile, sleep), so node can test it: serve.test.mjs.
//
// The token is only ever put in a request's Authorization header: never in a URL, an error
// message or anything shown.

import { older } from "./cli.js";

export const DEFAULT_PORT = 7420;
// The oldest CLI whose server this mod reads.
export const SERVE_NEEDS = "0.7.8";
// A followed stream that sends nothing, not even the keep-alive comment the server sends every
// 15 seconds, for this long (three missed) is treated as dropped and followed again.
export const STALL_MS = 45000;

// Where the server keeps its token when the CLI is too old to say (`version`'s `token_file`):
// `serve-token` in the platform's data folder ($XDG_DATA_HOME or ~/.local/share,
// ~/Library/Application Support on macOS).
export function tokenPaths(home, xdgData) {
  const dirs = [xdgData, `${home}/.local/share`, `${home}/Library/Application Support`].filter(Boolean);
  return [...new Set(dirs)].map((d) => `${d}/trailboss/serve-token`);
}

// --------------------------------------------------------------- which reads the server answers

// A read command's long flags (and the short ones the mod passes) as the endpoint's options.
// `values`: flags that take a value; `switches`: flags that don't. A command not here, or a
// flag or argument its endpoint doesn't take, runs the CLI.
const ROUTES = {
  version: {},
  doctor: {},
  live: { switches: { "--board": "board", "--all": "all" } },
  sessions: { values: { "-n": "limit", "--limit": "limit", "--agent": "agent", "--under": "under", "--filter": "filter" } },
  search: { values: { "-n": "limit", "--limit": "limit" }, switches: { "--all": "all" }, words: "q" },
  thread: { switches: { "--tree": "tree" }, segment: true },
  recap: { values: { "--since": "since" }, optional: "session" },
  usage: { values: { "--by": "by", "--since": "since" } },
  quota: { values: { "--provider": "provider" } },
  plans: {},
  insights: {
    values: { "--period": "period", "--year": "year", "--provider": "provider", "--model": "model", "--day": "day" },
    switches: { "--no-cache": "no-cache", "--monday": "monday" },
  },
  stats: { values: { "--days": "days" }, switches: { "--prs": "prs" } },
  task: {},
  queue: {},
};

const enc = (s) => encodeURIComponent(s);
const has = (o, k) => Boolean(o) && Object.prototype.hasOwnProperty.call(o, k);

// The endpoint (path and query) answering `trailboss --json <args>`, or null when the CLI
// has to run it (an action, or a flag no endpoint takes).
export function serveRoute(args) {
  const [cmd, ...rest] = args ?? [];
  const r = has(ROUTES, cmd ?? "") ? ROUTES[cmd] : null;
  if (!r) return null;
  const query = [];
  const plain = [];
  for (let i = 0; i < rest.length; i++) {
    const a = String(rest[i]);
    if (has(r.values, a)) {
      if (i + 1 >= rest.length) return null;
      query.push(`${r.values[a]}=${enc(String(rest[++i]))}`);
    } else if (has(r.switches, a)) {
      query.push(r.switches[a]);
    } else if (a.startsWith("-")) {
      return null;
    } else {
      plain.push(a);
    }
  }
  let path = `/${cmd}`;
  if (r.words) {
    if (!plain.length) return null;
    for (const w of plain) query.push(`${r.words}=${enc(w)}`);
  } else if (r.segment) {
    if (plain.length !== 1) return null;
    path += `/${enc(plain[0])}`;
  } else if (r.optional) {
    if (plain.length > 1) return null;
    if (plain.length) query.push(`${r.optional}=${enc(plain[0])}`);
  } else if (plain.length) {
    return null;
  }
  if (cmd === "live" && query.includes("board")) {
    path = "/live/board";
    query.splice(query.indexOf("board"), 1);
  } else if (cmd === "live" && query.length) {
    return null; // --all only goes with --board
  }
  return query.length ? `${path}?${query.join("&")}` : path;
}

// ------------------------------------------------------------------------------- the client

// A server found once answers until a request fails; then the CLI runs for `retryMs` before
// the server is tried again. `io`: { fetch, readFile, paths: () => string[] | Promise<…>,
// port: () => number | null (null: don't use a server), now }.
export function serveClient(io, { retryMs = 30000 } = {}) {
  let token = null; // read from the file, kept until a 401
  let ready = false; // /version answered with a CLI this mod reads
  let downUntil = 0;

  async function readToken() {
    if (token) return token;
    for (const p of await io.paths()) {
      try {
        const t = (await io.readFile(p))?.trim();
        if (t) return (token = t);
      } catch {}
    }
    return null;
  }

  const down = () => {
    ready = false;
    downUntil = io.now() + retryMs;
  };

  async function request(port, path) {
    const t = await readToken();
    if (!t) throw new Error("no server token");
    const r = await io.fetch(`http://127.0.0.1:${port}${path}`, { headers: { Authorization: `Bearer ${t}`, Accept: "application/json" } });
    if (r.status === 401) token = null; // read the file again next time: the server may have made a new one
    if (r.status !== 200) throw Object.assign(new Error(`the server answered ${r.status}`), { status: r.status });
    return JSON.parse(await r.text());
  }

  // Whether a usable server answers, checking /version once after each failure.
  async function up(port) {
    if (ready) return true;
    if (io.now() < downUntil) return false;
    try {
      const v = await request(port, "/version");
      if (!v?.version || older(v.version, SERVE_NEEDS) || v.api !== io.api) throw new Error("unsupported server");
      return (ready = true);
    } catch {
      down();
      return false;
    }
  }

  return {
    // The parsed answer, or undefined when the CLI has to run it: no route, no server, or any
    // error (the CLI then reports it as it always has).
    async get(args) {
      const route = serveRoute(args);
      const port = route && io.port();
      if (!port || !(await up(port))) return undefined;
      try {
        return await request(port, route);
      } catch (e) {
        // 400 / 500: the command refused or failed, and the CLI says why in its own words.
        // Anything else (no answer, a refused token): the CLI runs for a while.
        if (e?.status !== 400 && e?.status !== 500) down();
        return undefined;
      }
    },
    readToken,
    up,
    down,
    forgetToken: () => (token = null),
  };
}

// ------------------------------------------------------------------- HTTP over a raw socket

// Bytes to text, keeping a multi-byte character split across reads for the next one.
export function utf8Decoder() {
  let pend = [];
  return (bytes) => {
    const b = pend.length ? [...pend, ...bytes] : bytes;
    pend = [];
    let out = "";
    let i = 0;
    while (i < b.length) {
      const c = b[i];
      const n = c < 0x80 ? 1 : c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 0;
      if (n === 0) {
        out += "�";
        i++;
        continue;
      }
      if (i + n > b.length) {
        pend = Array.from(b.slice(i));
        break;
      }
      let cp = n === 1 ? c : c & (0xff >> (n + 1));
      for (let k = 1; k < n; k++) cp = (cp << 6) | (b[i + k] & 0x3f);
      out += String.fromCodePoint(cp);
      i += n;
    }
    return out;
  };
}

const concat = (a, b) => {
  if (!a.length) return b;
  const c = new Uint8Array(a.length + b.length);
  c.set(a);
  c.set(b, a.length);
  return c;
};

const latin1 = (bytes) => {
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return s;
};

// An HTTP/1.1 response read off a socket: `feed(bytes)` gives back the body bytes in them
// (de-chunked when the body is chunked); `head()` is { status, headers } once read.
export function responseParser() {
  let buf = new Uint8Array(0);
  let head = null;
  let chunked = false;
  let left = -1; // bytes left in the current chunk; -1 reading a size line; -2 reading its CRLF
  let done = false;

  const findCRLF = (b, from = 0) => {
    for (let i = from; i + 1 < b.length; i++) if (b[i] === 13 && b[i + 1] === 10) return i;
    return -1;
  };

  function feed(bytes) {
    buf = concat(buf, bytes);
    const body = [];
    if (!head) {
      let end = -1;
      for (let i = 0; i + 3 < buf.length; i++) {
        if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) {
          end = i;
          break;
        }
      }
      if (end < 0) return body;
      const lines = latin1(buf.slice(0, end)).split("\r\n");
      const status = parseInt(lines[0].split(" ")[1], 10) || 0;
      const headers = {};
      for (const l of lines.slice(1)) {
        const k = l.indexOf(":");
        if (k > 0) headers[l.slice(0, k).trim().toLowerCase()] = l.slice(k + 1).trim();
      }
      head = { status, headers };
      chunked = /chunked/i.test(headers["transfer-encoding"] ?? "");
      buf = buf.slice(end + 4);
    }
    if (!chunked) {
      if (buf.length) body.push(buf);
      buf = new Uint8Array(0);
      return body;
    }
    while (!done && buf.length) {
      if (left === -1) {
        const e = findCRLF(buf);
        if (e < 0) break;
        left = parseInt(latin1(buf.slice(0, e)).split(";")[0].trim(), 16);
        buf = buf.slice(e + 2);
        if (!(left >= 0)) {
          done = true; // unreadable framing: treat as the end
          break;
        }
        if (left === 0) done = true;
      } else if (left === -2) {
        if (buf.length < 2) break;
        buf = buf.slice(2);
        left = -1;
      } else {
        const take = Math.min(left, buf.length);
        body.push(buf.slice(0, take));
        buf = buf.slice(take);
        left -= take;
        if (left === 0) left = -2;
      }
    }
    return body;
  }

  return { feed, head: () => head, done: () => done };
}

// ------------------------------------------------------------------------ server-sent events

// `feed(text)` gives back the events completed in it, as { event, data, id }: `event` defaults
// to "message", `id` is the last id seen (it carries over to later events, as in a browser).
// Comment lines (":…") are skipped.
export function sseParser() {
  let rest = "";
  let data = [];
  let event = "";
  let id = null;
  return {
    feed(text) {
      rest += text;
      const out = [];
      for (;;) {
        const m = /\r\n|\r|\n/.exec(rest);
        if (!m) break;
        // A lone \r at the end may be the first half of \r\n: wait for more.
        if (m[0] === "\r" && m.index === rest.length - 1) break;
        const line = rest.slice(0, m.index);
        rest = rest.slice(m.index + m[0].length);
        if (line === "") {
          if (data.length) out.push({ event: event || "message", data: data.join("\n"), id });
          data = [];
          event = "";
          continue;
        }
        if (line.startsWith(":")) continue;
        const k = line.indexOf(":");
        const field = k < 0 ? line : line.slice(0, k);
        let value = k < 0 ? "" : line.slice(k + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "data") data.push(value);
        else if (field === "event") event = value;
        else if (field === "id" && !value.includes("\0")) id = value;
      }
      return out;
    },
    lastId: () => id,
  };
}

// --------------------------------------------------------------------------------- following

// Follows GET /events once, until the connection ends. `onOpen()` when it answers 200,
// `onEvent({ event, data, id })` per event, `onBytes()` per read (any read: keep-alive
// comments too). Gives back { status, lastId }: status 0 when it couldn't connect or no
// answer came. `io.connect(host, port)` → { write(text), read() → bytes | null, close() }.
export async function followOnce(io, { port, token, lastId, onOpen, onEvent, onBytes, onSocket }) {
  let sock;
  try {
    sock = await io.connect("127.0.0.1", port);
  } catch {
    return { status: 0, lastId };
  }
  onSocket?.(sock);
  const http = responseParser();
  const decode = utf8Decoder();
  const sse = sseParser();
  let status = 0;
  try {
    const resume = lastId ? `Last-Event-ID: ${String(lastId).replace(/[\r\n]/g, "")}\r\n` : "";
    await sock.write(
      `GET /events HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${token}\r\n` +
        `Accept: text/event-stream\r\nCache-Control: no-store\r\n${resume}Connection: close\r\n\r\n`,
    );
    for (;;) {
      const bytes = await sock.read();
      if (bytes === null) break;
      onBytes?.();
      const body = http.feed(bytes);
      const head = http.head();
      if (!head) continue;
      if (!status) {
        status = head.status;
        if (status !== 200) break;
        onOpen?.();
      }
      for (const b of body) {
        for (const e of sse.feed(decode(b))) {
          if (e.id != null) lastId = e.id;
          onEvent?.(e);
        }
      }
      if (http.done()) break;
    }
  } catch {
    // a dropped connection ends this follow like EOF does
  } finally {
    try {
      sock.close();
    } catch {}
  }
  return { status, lastId };
}

// How long to wait before following again after `failures` failed tries in a row:
// 2 s doubling to 60 s.
export const backoff = (failures) => Math.min(60000, 2000 * 2 ** Math.max(0, failures - 1));

// Follows GET /events for as long as `stopped()` is false, following again after a drop with
// the last id it got (so the server sends what was missed) and backing off while no server
// answers. Each look's `live` event calls `onLook(live, events)`, with the events that came
// before it: the same { live, events } as `trailboss --json events`. `state` is shared with the
// caller: `streaming` (true while a stream is open, when the caller stops polling the CLI),
// `lastByte` and `sock` (for stalled()). `io` as serveClient's, plus connect and sleep.
export async function follow(io, client, state, { onLook, onChange, stopped }) {
  let lastId = null;
  let failures = 0;
  let pending = [];
  const set = (on) => {
    if (state.streaming === on) return;
    state.streaming = on;
    onChange?.(on);
  };
  while (!stopped()) {
    const port = io.port();
    let res = { status: 0, lastId };
    let tried = false;
    if (port && (await client.up(port))) {
      const token = await client.readToken();
      if (token) {
        tried = true;
        res = await followOnce(io, {
          port,
          token,
          lastId,
          onSocket: (s) => (state.sock = s),
          onBytes: () => (state.lastByte = io.now()),
          onOpen: () => {
            failures = 0;
            state.lastByte = io.now();
            set(true);
          },
          onEvent: (e) => {
            let v;
            try {
              v = JSON.parse(e.data);
            } catch {
              return;
            }
            if (e.event === "live") {
              const events = pending;
              pending = [];
              onLook(Array.isArray(v) ? v : [], events);
            } else if (v && typeof v === "object") {
              pending.push(v);
            }
          },
        });
      }
    }
    state.sock = null;
    lastId = res.lastId;
    set(false);
    if (stopped()) break;
    if (res.status === 200) {
      await io.sleep(1000); // it ended (the server stopped, or a stall): follow again soon
      continue;
    }
    failures++;
    if (res.status === 401) client.forgetToken();
    // No answer, or one that isn't the stream: reads go to the CLI for a while too. A full
    // server (503) still answers reads. (Not tried: up() already said no, and when.)
    if (tried && res.status !== 503) client.down();
    await io.sleep(backoff(failures));
  }
  set(false);
}

// Whether an open stream has sent nothing for STALL_MS: then close it, and follow() follows
// again.
export function closeIfStalled(state, now) {
  if (!state.streaming || !state.sock || now - (state.lastByte ?? now) < STALL_MS) return false;
  try {
    state.sock.close();
  } catch {}
  return true;
}
