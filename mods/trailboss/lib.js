// Shared by every Trailboss view: finding and running the CLI, and formatting.
import { div } from "gpui-kit";
import { exec, home, appHome, readTextFile, shared, setShared, checking } from "herdr";
import net from "net";
import { NEEDS, cliProblem, problemText, paidTier, hasBlock, fitSize, dragSize } from "./cli.js";
import { serveClient, tokenPaths, DEFAULT_PORT } from "./serve.js";

export const MOD = "trailboss";
// The Trailboss mark (docs/brand/mark.svg), as a path in Herdr's home folder.
export const ICON = `mods/${MOD}/icons/trailboss.svg`;

// Apps started from a desktop launcher can miss ~/.cargo/bin on PATH.
let found;
export async function findBin() {
  if (found !== undefined) return found;
  for (const b of ["trailboss", `${home()}/.cargo/bin/trailboss`, `${home()}/.local/bin/trailboss`]) {
    try {
      if ((await exec(b, ["--version"])).code === 0) return (found = b);
    } catch {}
  }
  return (found = null);
}

export const MISSING = "The trailboss CLI isn't installed: open the Trailboss dashboard and click Install";

// Whether the CLI found works with this mod: { bin, version, problem, text }. `problem` is
// null when it does; otherwise the views show `text` with an Install / Update button.
export async function cliStatus() {
  const bin = await findBin();
  let v = null;
  if (bin) {
    try {
      const r = await exec(bin, ["--json", "version"]);
      if (r.code === 0) v = JSON.parse(r.stdout);
    } catch {}
  }
  const problem = cliProblem(bin, v);
  return { bin, version: v?.version ?? null, paid: paidTier(v), problem, text: problemText(problem, v) };
}

// Whether the CLI's paid commands work, for a view that doesn't ask cliStatus itself.
// ponytail: asked once per Herdr start; a license installed meanwhile shows after a restart.
let paid;
export const isPaid = () => (paid ??= cliStatus().then((s) => s.paid, () => false));

// A window's maximize button, remembered per window ("dashboard", "insights"). Read by Grip.
const MAXIMIZED = "trailboss.maximized";
export const isMaximized = (w) => Boolean(shared(MAXIMIZED)?.[w]);
export const toggleMaximized = (w) => setShared(MAXIMIZED, { ...(shared(MAXIMIZED) ?? {}), [w]: !isMaximized(w) });

// A corner grip that resizes a window by dragging. Herdr can't resize an overlay, and a window
// that follows its content stays pinned at its top-left, so the dashboard and Insights open as
// frameless dialogs over the whole Herdr window and draw their box themselves, centered (dialog()).
// `k` is 2 there, as the box grows on both sides; `maxed` (when it returns true) fills nearly all
// the room. The size is remembered per window.
// ponytail: bottom-right grip only; a centered box grows on all sides from it anyway.
const MIN = { width: 560, height: 360 };
export class Grip {
  constructor(name, width, height, k = 1) {
    this.key = `trailboss.size.${name}`;
    this.def = { width, height };
    this.k = k;
    this.drag = null;
    this.maxed = () => false;
  }

  size() {
    let room = null;
    try {
      const v = window.viewport_size();
      room = { width: v.width - 24, height: v.height - 24 };
    } catch {}
    if (room && this.maxed()) return { width: Math.round(room.width * 0.97), height: Math.round(room.height * 0.97) };
    return fitSize(this.drag?.size ?? shared(this.key) ?? this.def, MIN, room);
  }

  // The box over the dialog's whole area, centered; a press beside it closes, as beside a framed dialog.
  dialog(content, t, close) {
    return div()
      .id("tb-backdrop")
      .size_full()
      .flex()
      .items_center()
      .justify_center()
      .on_mouse_down("left", close)
      .child(
        this.wrap(content, t)
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .overflow_hidden()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()),
      );
  }

  // The window's root, sized, holding `content` and the grip; follows a drag anywhere in the window.
  wrap(content, t) {
    const { width, height } = this.size();
    return div()
      .id("tb-sized")
      .relative()
      .w(width)
      .h(height)
      .on_window_mouse_move((e, cx) => {
        if (!this.drag) return;
        this.drag.size = dragSize(this.drag.from, this.drag.start, e.position, this.k);
        cx.notify();
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (!this.drag) return;
        const size = this.size();
        this.drag = null;
        setShared(this.key, size);
        cx.notify();
      })
      .child(content.size_full())
      .when(!this.maxed(), (el) => el.child(
        div()
          .id("tb-grip")
          .absolute()
          .right(0)
          .bottom(0)
          .w(16)
          .h(16)
          .flex()
          .items_center()
          .justify_center()
          .cursor_nwse_resize()
          .text_size(10)
          .text_color(t.dim)
          .hover((s) => s.text_color(t.foreground))
          .on_mouse_down("left", (e, cx) => {
            cx.stop_propagation(); // a press a mod doesn't stop moves the window
            this.drag = { start: e.position, from: this.size() };
          })
          .child("◢"),
      ));
  }
}

// Whether the current layout has the status-bar block; null when that can't be read.
export async function blockInLayout() {
  try {
    const sh = JSON.parse((await readTextFile(`${appHome()}/shared.json`)) ?? "{}");
    const text = await readTextFile(`${appHome()}/layouts/${sh.layout || "main"}.json`);
    return text ? hasBlock(JSON.parse(text)) : null;
  } catch {
    return null;
  }
}

// Runs one of setup_mod.py's steps ("get-cli", "add-block", "record"), which ships in this
// folder so it works however the mod was installed. get-cli and add-block only ever on a click.
// { ok, message }.
export async function setupStep(step) {
  const args = [`${appHome()}/mods/${MOD}/setup_mod.py`, step, ...(step === "get-cli" ? ["--min", NEEDS.version] : [])];
  let r;
  try {
    r = await exec("python3", args);
  } catch (e) {
    return { ok: false, message: `Couldn't run python3: ${e?.message ?? e}` };
  }
  if (step === "get-cli") found = undefined; // look for the binary again
  const out = ((r.code === 0 ? r.stdout : r.stderr || r.stdout) || "").trim().split("\n").pop();
  return { ok: r.code === 0, message: out || (r.code === 0 ? "Done" : `${step} failed`) };
}

// The install record (data/trailboss/install.json) for `trailboss doctor`, written once per
// Herdr start when there's none, as after a package-manager install, which never runs
// install.py, or rewritten when the package manager updated the mod to another version. It
// stays inside Herdr's folder, so it needs no click; it never replaces a record for the same
// version.
// Tried again on the next open if it failed.
let recording = null;
export function recordInstall() {
  recording ??= setupStep("record").then((r) => {
    if (!r.ok) recording = null;
  });
  return recording;
}

// `trailboss serve`, when one is running: reads go to it instead of starting the CLI (see
// serve.js). Shared state "trailboss.serve.port" picks the port it listens on (default 7420);
// false turns this off.
let dataDirs;
export const serveIO = {
  fetch: (url, o) => fetch(url, o),
  readFile: (p) => readTextFile(p),
  // `version`'s `token_file` names the file; a CLI too old to print it leaves the platform's
  // usual places.
  async paths() {
    if (!dataDirs) {
      const bin = await findBin();
      try {
        const r = bin && (await exec(bin, ["--json", "version"]));
        const f = r?.code === 0 ? JSON.parse(r.stdout).token_file : undefined;
        if (typeof f === "string" && f) dataDirs = [f];
      } catch {}
    }
    if (!dataDirs) {
      let xdg = "";
      try {
        xdg = (await exec("/bin/sh", ["-c", 'printf %s "$XDG_DATA_HOME"'])).stdout?.trim() ?? "";
      } catch {}
      dataDirs = tokenPaths(home(), xdg);
    }
    return dataDirs;
  },
  port() {
    if (checking()) return null; // `herdr-app check` grants no network
    const p = shared("trailboss.serve.port");
    if (p === false || p === 0) return null;
    return Number.isInteger(p) && p > 0 && p < 65536 ? p : DEFAULT_PORT;
  },
  now: () => Date.now(),
  api: NEEDS.api,
  connect: (host, port) => net.connect(host, port),
};
export const serve = serveClient(serveIO);

// Runs `trailboss --json <args>` and gives back { code, stdout, stderr } as is, for a command
// whose output is read whatever its exit code (`branch`).
export async function tbRun(args) {
  const bin = await findBin();
  if (!bin) throw new Error(MISSING);
  return exec(bin, ["--json", ...args]);
}

// Runs `trailboss --json <args>` and parses its output. A read a running `trailboss serve`
// answers goes to it instead (the same JSON); without one, or on any error there, the CLI runs.
export async function tb(args) {
  const answer = await serve.get(args);
  if (answer !== undefined) return answer;
  const bin = await findBin();
  if (!bin) throw new Error(MISSING);
  const r = await exec(bin, ["--json", ...args]);
  if (r.code !== 0) {
    const msg = (r.stderr || r.stdout).trim().split("\n").pop();
    throw new Error(msg || `trailboss ${args[0]} failed`);
  }
  return JSON.parse(r.stdout);
}

export const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
export const money = (x) => (x == null ? "—" : `$${x >= 100 ? Math.round(x).toLocaleString("en") : x.toFixed(2)}`);
export const ymd = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const daysAgo = (n) => ymd(new Date(Date.now() - n * 86400000));
export const short = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : (s ?? ""));
export const err = (e) => String(e?.message ?? e);

// 1.2K, 3.4M, 5.6B, 7T: compact enough for a tile.
export function compact(n) {
  if (n == null) return "—";
  const a = Math.abs(n);
  for (const [v, s] of [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]]) {
    if (a >= v) {
      const x = n / v;
      return `${x >= 100 ? Math.round(x) : x >= 10 ? x.toFixed(1) : x.toFixed(2)}${s}`;
    }
  }
  return Math.round(n).toLocaleString("en");
}

// 2h 13m, 4d 3h, 45s.
export function duration(ms) {
  if (ms == null) return "—";
  const s = Math.round(ms / 1000);
  if (s < 1) return "<1s";
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d) return `${d}d ${h % 24}h`;
  if (h) return `${h}h ${m % 60}m`;
  return `${m}m`;
}

// now, 5m, 3h, 2d, 4mo: how long ago an ISO time was.
export function age(iso) {
  const ms = Date.now() - Date.parse(iso ?? "");
  if (!(ms >= 0)) return "";
  const m = Math.floor(ms / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  if (h < 24) return `${h}h`;
  if (d < 31) return `${d}d`;
  return `${Math.floor(d / 30)}mo`;
}

// "Wkd, Mon D, YYYY" for a YYYY-MM-DD.
export function longDate(day) {
  const [y, m, d] = (day ?? "").split("-").map(Number);
  if (!y) return day ?? "";
  return new Date(y, m - 1, d).toLocaleDateString("en", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

export function monthDay(day) {
  const [y, m, d] = (day ?? "").split("-").map(Number);
  if (!y) return "";
  return new Date(y, m - 1, d).toLocaleDateString("en", { month: "short", day: "numeric" });
}

// A shell-safe rendering of an argv, for "copy command".
export const shellWords = (argv) =>
  argv.map((a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(" ");

export function statusColor(t, status) {
  if (!status) return t.dim;
  if (status === "working" || status === "busy") return t.working;
  if (status === "blocked") return t.blocked;
  if (status === "done") return t.done;
  if (status.startsWith("lost") || status === "suspended") return t.blocked;
  return t.idle;
}
