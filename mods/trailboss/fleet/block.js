import { div, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec, theme, openOverlay, notify as post, shared, setShared, home, readTextFile, focused, checking, run } from "herdr";
import { MOD, ICON, cliStatus, setupStep, tb, plural, money, ymd, short, serve, serveIO } from "../lib.js";
import { follow, closeIfStalled } from "../serve.js";
import { quotaRows } from "../usage/quota.js";
import { toWarn, warning } from "../usage/pace.js";
import { needsWords, detailsOn, needsByTerminal, NEEDS_KEY, spendNotice } from "./live.js";
import { toAnnounce, announceText, belongs } from "./send.js";
import { SKIPS_KEY, skipsKey, sameSkips } from "./resume.js";
import { unreadCount, seenInFront, UNREAD_KEY, unreadTerminals, nextWanting, seenOnFocus, rowIn, knowsUnread, toggleSeenArgs } from "./unread.js";

// The status-bar block: agents running, working / blocked, today's cost and the Claude
// 5-hour window. It keeps `trailboss` tracking which session runs in which terminal (every
// `live` call tracks), and when Herdr starts it runs `resume --auto`, which brings back
// what a reboot lost. While a `trailboss serve` runs, it follows the server's event stream
// instead of running `trailboss events`: the same looks, as they happen.

const POLL_MS = 15000;
const TODAY_EVERY = 4; // polls between cost refreshes (~1 min)
const QUOTA_EVERY = 20; // polls between quota checks (~5 min): those go to the network
const WARNED = "trailboss.quota.warned";
// Finished queued messages already notified (shared state, so once each across restarts).
const QUEUE_NOTIFIED = "trailboss.queue.notified";

// Whether this Herdr run has done its start-up `resume --auto`. Module code runs once per run
// (and per version of the mod) and is shared by every copy of the block, so another layout's
// fresh block doesn't run it again. ponytail: a mod update runs it once more; that's harmless.
let autoResumed = false;

// Trailboss's config file (`~/.config/trailboss/config.json`, or the platform's config folder,
// where the CLI keeps it), or
// null when there's none or it can't be read.
let configDirs;
async function readConfig() {
  if (!configDirs) {
    configDirs = [`${home()}/.config`, `${home()}/Library/Application Support`];
    try {
      const xdg = (await exec("/bin/sh", ["-c", 'printf %s "$XDG_CONFIG_HOME"'])).stdout?.trim();
      if (xdg) configDirs.unshift(xdg);
    } catch {}
  }
  for (const d of configDirs) {
    try {
      const text = await readTextFile(`${d}/trailboss/config.json`);
      if (text) return JSON.parse(text);
    } catch {}
  }
  return null;
}

// Workspaces where two or more agents are working at once: they can overwrite each other.
export function crowded(live) {
  const by = {};
  for (const r of live ?? []) {
    if (r.workspace && (r.status === "working" || r.status === "busy")) (by[r.workspace] ??= []).push(r);
  }
  return Object.values(by).filter((rs) => rs.length > 1);
}

export class Block {
  init(_props, cx) {
    this.bin = null;
    this.error = null;
    this.live = [];
    this.today = null;
    this.quota = [];
    this.polls = 0;
    this.busy = false;
    this.cli = null; // cliStatus() while the CLI is missing or too old
    this.setup = null; // "Installing…", or why installing failed
    this.loaded = false; // the first poll (which builds the index on a first run) is done
    this.details = false; // the config's notifications.details: say what an agent asks, not just its kind
    this.stream = { streaming: false }; // follow()'s state: streaming while the server's stream is open
    this.following = false;
    this.looked = Promise.resolve(); // looks from the stream, one after another
    cx.spawn((cx) => this.start(cx));
    cx.timer.every(POLL_MS, (cx) => cx.spawn((cx) => this.poll(cx)));
  }

  async start(cx) {
    const s = await cliStatus();
    this.cli = s.problem ? s : null;
    this.bin = s.problem ? null : s.bin;
    this.paid = s.paid;
    cx.notify();
    if (!this.bin) return;
    if (!this.following && !checking()) {
      this.following = true;
      cx.spawn((cx) => this.follow(cx));
    }
    // Track first, so a resume knows the terminals as they are now.
    await this.poll(cx);
    if (autoResumed) return;
    autoResumed = true;
    await this.resume(cx, true);
  }

  notify(n) {
    return post(n);
  }

  // The agent whose terminal is in front at a look is being read: mark its reply seen
  // (`trailboss seen`, on a CLI that tracks unread replies) and drop its dot at once.
  markSeen(live) {
    const seen = seenInFront(focused()?.terminal ?? null, live);
    if (!seen) return;
    const r = live.find((x) => x.terminal === seen[1]);
    tb(seen).then(() => {
      r.unread = false;
      this.shareNeeds(this.live);
    }, () => {});
  }

  // Install or update the CLI: only ever on a click.
  async install(cx) {
    this.setup = "Installing…";
    cx.notify();
    const r = await setupStep("get-cli");
    this.setup = r.ok ? null : r.message;
    this.notify({ title: r.ok ? r.message : "Couldn't install Trailboss", body: r.ok ? "" : r.message, level: r.ok ? "success" : "error", icon: ICON });
    if (r.ok) await this.start(cx);
    cx.notify();
  }

  // Herdr already notifies about agents in its own terminals; Trailboss covers the rest
  // (VS Code, plain terminals). Set shared "trailboss.notify.herdr" to true for all of them.
  // Agents working in the same folder, agents making no progress and spending over a limit
  // from the config's alerts are Trailboss's own warnings, wherever they run.
  announce(events) {
    const all = shared("trailboss.notify.herdr") === true;
    for (const e of events ?? []) {
      if (e.kind === "same_folder") {
        const first = (e.terminals ?? []).find((t, i) => t && (e.hosts?.[i] ?? "herdr") === "herdr");
        this.notify({
          title: `${e.agents?.length ?? 2} agents are working in the same folder`,
          body: `${e.where}\n${e.cwd}`,
          level: "warning",
          icon: ICON,
          ...(first ? { action: { name: "pane.focus", args: { terminal: first } } } : {}),
        });
        continue;
      }
      if (e.kind === "stuck") {
        this.notify({
          title: `${e.agent} ${e.where ?? ""} has made no progress for ${e.quiet_min ?? 10} min`.replace(/ +/g, " "),
          body: e.title ?? e.cwd ?? "",
          level: "warning",
          icon: ICON,
          ...(e.terminal && e.in_herdr ? { action: { name: "pane.focus", args: { terminal: e.terminal } } } : {}),
        });
        continue;
      }
      if (e.kind === "spend_alert") {
        const n = spendNotice(e);
        if (n)
          this.notify({
            ...n,
            level: "warning",
            icon: ICON,
            ...(e.terminal && e.in_herdr ? { action: { name: "pane.focus", args: { terminal: e.terminal } } } : {}),
          });
        continue;
      }
      // Every turn's end (turn_finished) and an agent ending aren't news on the desktop.
      if ((e.kind !== "needs_you" && e.kind !== "finished") || (e.in_herdr && !all)) continue;
      const who = `${e.agent} ${e.where ?? ""}`.trim();
      const mins = Math.floor((e.worked_ms ?? 0) / 60000);
      // Anyone near the screen sees a notification: only the kind of request, as the CLI's own.
      const why = needsWords(e, this.details);
      this.notify({
        title:
          e.kind === "needs_you"
            ? `${who} needs you${why ? `: ${why}` : ""}`
            : `${who} finished${mins ? ` after ${mins} min` : ""}`,
        body: e.title ?? e.cwd ?? "",
        level: e.kind === "needs_you" ? "warning" : "success",
        icon: ICON,
        ...(e.terminal && e.in_herdr ? { action: { name: "pane.focus", args: { terminal: e.terminal } } } : {}),
      });
    }
  }

  // For the spaces sidebar, only when it changed (shared state is saved to disk).
  shareNeeds(live) {
    const now = needsByTerminal(live);
    if (JSON.stringify(now) !== JSON.stringify(shared(NEEDS_KEY) ?? {})) setShared(NEEDS_KEY, now);
    const unread = unreadTerminals(live);
    if (JSON.stringify(unread) !== JSON.stringify(shared(UNREAD_KEY) ?? [])) setShared(UNREAD_KEY, unread);
  }

  // Alt+Shift+N: the next agent that waits on you or has an unread reply, from the last look.
  // An unread one is marked seen, as the dashboard's rows do when they focus a terminal.
  jumpNext() {
    const r = nextWanting(this.live, focused()?.terminal ?? null);
    if (!r) {
      this.notify({ title: "Trailboss", body: "No agent is waiting for you or has an unread reply.", timeout: 4000 });
      return;
    }
    run("pane.focus", { terminal: r.terminal });
    const seen = r.unread === true ? seenOnFocus(r) : null;
    if (seen)
      tb(seen).then(() => {
        r.unread = false;
        this.shareNeeds(this.live);
      }, () => {});
  }

  // Alt+Shift+U: the focused agent's session read, or unread again (`trailboss seen [--unread]`).
  async toggleSeen(cx) {
    const r = rowIn(this.live, focused()?.terminal ?? null);
    const say = (body, level = "info") => this.notify({ title: "Trailboss", body, level, timeout: 4000 });
    if (!r) return say("Focus an agent's terminal first, then mark it read or unread.");
    if (!knowsUnread(r)) return say("This Trailboss doesn't track unread replies; update it to mark them.");
    const args = toggleSeenArgs(r);
    if (!args) return say(`Trailboss can't tell which session ${r.where ?? "this agent"} runs yet.`);
    const who = r.where ?? r.agent;
    try {
      const [row] = await tb(args);
      r.unread = row?.unread ?? !r.unread;
      say(`${who} marked ${r.unread ? "unread" : "read"}.`, "success");
    } catch (e) {
      say(`Couldn't mark ${who}: ${String(e?.message ?? e)}`, "error");
    }
    this.shareNeeds(this.live);
    cx.notify();
  }

  // Once per queued message that finished held, with no reaction, or unknown: someone who
  // queued it and walked away learns it didn't go in. Click to go to its agent's terminal.
  async announceQueue(live) {
    if (!this.paid) return; // the queue is a paid command
    const queue = await tb(["queue"]).catch(() => null);
    if (!queue) return;
    const before = shared(QUEUE_NOTIFIED) ?? [];
    const { fresh, notified } = toAnnounce(queue, before, Date.now());
    if (JSON.stringify(notified) !== JSON.stringify(before)) setShared(QUEUE_NOTIFIED, notified);
    for (const q of fresh) {
      const row = (live ?? []).find((r) => r.terminal && (r.host ?? "herdr") === "herdr" && belongs(q, r));
      this.notify({
        ...announceText(q),
        level: "warning",
        icon: ICON,
        ...(row ? { action: { name: "pane.focus", args: { terminal: row.terminal } } } : {}),
      });
    }
  }

  // Once per plan window that's on pace to run out before it resets.
  warnPace() {
    const { warn, warned } = toWarn(this.quota, shared(WARNED), Date.now() / 1000);
    if (!warn.length) return;
    setShared(WARNED, warned);
    for (const q of warn) this.notify({ ...warning(q), level: "warning", icon: ICON, timeout: 15000 });
  }

  // One look: the agents' rows and what changed since the last look, from `trailboss events`
  // or the server's stream.
  async look(live, events) {
    this.live = live;
    this.announce(events);
    this.shareNeeds(live);
    this.markSeen(live);
    await this.announceQueue(live);
  }

  // Follows the server's event stream for as long as the block lives (see serve.js); polls
  // stop running `trailboss events` while it's open.
  async follow(cx) {
    await follow({ ...serveIO, sleep: (ms) => cx.sleep(ms) }, serve, this.stream, {
      onLook: (live, events) => {
        const p = this.looked.then(() => this.look(live, events));
        this.looked = p.catch(() => {});
        cx.spawn(async (cx) => {
          try {
            await p;
            this.loaded = true;
            this.error = null;
          } catch (e) {
            this.error = String(e?.message ?? e);
          }
          cx.notify();
        });
      },
      stopped: () => false,
    });
  }

  async poll(cx) {
    if (!this.bin || this.busy) return;
    this.busy = true;
    try {
      if (this.polls % TODAY_EVERY === 0) this.details = detailsOn(await readConfig());
      if (this.stream.streaming) {
        closeIfStalled(this.stream, Date.now());
      } else {
        // `events` is `live` plus what changed since the last look.
        const { live, events } = await tb(["events"]);
        await this.look(live, events);
      }
      if (this.polls % TODAY_EVERY === 0) {
        const u = await tb(["usage", "--by", "all", "--since", ymd(new Date())]);
        this.today = u[0]?.cost_usd ?? 0;
      }
      // Shared with the quota strip: one refresh for both, at most every 5 minutes.
      if (this.polls % QUOTA_EVERY === 0) {
        this.quota = await quotaRows(5 * 60000).catch(() => this.quota);
        this.warnPace();
      }
      this.polls++;
      this.loaded = true;
      this.error = null;
    } catch (e) {
      this.error = String(e?.message ?? e);
    } finally {
      this.busy = false;
    }
    cx.notify();
  }

  // `auto` (at start): Trailboss itself only acts if the machine rebooted since it last saw
  // these terminals. By hand: everything lost.
  async resume(cx, auto) {
    if (!this.bin) return;
    while (this.busy) await exec("/bin/sleep", ["0.2"]);
    this.busy = true;
    let rows = [];
    try {
      rows = await tb(["resume", ...(auto ? ["--auto"] : [])]);
    } catch (e) {
      this.notify({ title: "Resume failed", body: String(e?.message ?? e), level: "error" });
    } finally {
      this.busy = false;
    }
    // At start, sessions it couldn't resume before aren't news: only a changed list is.
    const quiet = auto && sameSkips(rows, shared(SKIPS_KEY));
    if (auto) setShared(SKIPS_KEY, skipsKey(rows));
    const done = rows.filter((r) => r.action === "resumed");
    const skipped = rows.filter((r) => r.action === "skipped");
    const yours = rows.filter((r) => r.action === "run it yourself");
    if (!quiet && (done.length || skipped.length)) {
      this.notify({
        title: done.length
          ? `${auto ? "Auto-resumed" : "Resumed"} ${plural(done.length, "agent session")}` +
            (skipped.length ? `, ${skipped.length} not` : "")
          : `Couldn't resume ${plural(skipped.length, "agent session")}`,
        body: [...done.map((r) => r.where), ...skipped.map((r) => `${r.where}: ${r.detail}`)].join("\n"),
        level: skipped.length ? "warning" : "success",
      });
    } else if (!auto) {
      this.notify({
        title: yours.length ? `${plural(yours.length, "session")} outside Herdr to resume` : "No agent sessions to resume",
        body: yours.map((r) => r.detail).join("\n"),
        level: "info",
      });
    }
    await this.poll(cx);
  }

  openDashboard(tab = "Live") {
    // `max` tells the dashboard it opened at its remembered size (mod.open can't pass it).
    // The whole Herdr window, frameless: the dashboard draws its own box (see Grip in lib.js).
    openOverlay({ mod: MOD, props: { tab }, kind: "dialog", frame: "none", width: 1, height: 1 });
  }

  // ---------------------------------------------------------------- the dashboard

  render() {
    const t = theme();
    const live = this.live.filter((r) => r.agent);
    const working = live.filter((r) => r.status === "working" || r.status === "busy").length;
    const blocked = live.filter((r) => r.status === "blocked").length;
    const lost = this.live.filter((r) => (r.status ?? "").startsWith("lost")).length;
    const crowd = crowded(live);
    const stuck = live.filter((r) => r.stuck).length;
    const unread = unreadCount(live);
    const five = this.quota.find((q) => q.provider === "claude" && q.window === "5h");
    const hot = (five?.pace_percent ?? 0) > 100;
    const sep = () => div().text_color(t.border).child("·");
    return h_flex()
      .id("root")
      .size_full()
      .px(12)
      .gap(8)
      .items_center()
      .justify_end()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(11.8)
      .text_color(t.muted)
      .child(
        h_flex()
          .id("summary")
          .gap(8)
          .items_center()
          .cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click(() => this.openDashboard())
          .child(image(ICON).w(14).h(14))
          .when(Boolean(this.cli), (el) => el.child(div().text_color(t.blocked).child(short(this.setup ?? this.cli.text, 70))))
          .when(!this.cli && Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(short(`Trailboss: ${this.error}`, 70))))
          .when(!this.cli && !this.error && !this.loaded, (el) => el.child("Indexing…"))
          .when(!this.cli && !this.error && this.loaded, (el) =>
            el
              .child(plural(live.length, "agent"))
              .when(working > 0, (el) => el.child(div().text_color(t.working).child(`${working} working`)))
              .when(blocked > 0, (el) => el.child(div().text_color(t.blocked).child(`${blocked} waiting`)))
              .when(stuck > 0, (el) => el.child(div().text_color(t.blocked).child(`⚠ ${stuck} stuck`)))
              .when(unread > 0, (el) => el.child(div().text_color(t.accent).child(`${unread} unread`)))
              .when(crowd.length > 0, (el) =>
                el.child(div().text_color(t.blocked).child(`⚠ ${crowd.reduce((n, g) => n + g.length, 0)} in one folder`)),
              )
              .when(this.today != null, (el) => el.child(sep()).child(`${money(this.today)} today`))
              .when(Boolean(five), (el) =>
                el.child(sep()).child(
                  div()
                    .text_color(hot ? t.blocked : t.muted)
                    .child(`5h ${five.used}${five.pace ? ` → ${five.pace.replace(" ⚠", "")}` : ""}`),
                ),
              ),
          ),
      )
      .when(Boolean(this.cli) && this.cli.problem !== "newer-api" && this.setup !== "Installing…", (el) =>
        el.child(
          div()
            .id("install")
            .cursor_pointer()
            .px(8)
            .rounded(4)
            .bg(t.accent)
            .text_color(t.accent_foreground)
            .hover((s) => s.opacity(0.85))
            .on_click((_e, cx) => cx.spawn((cx) => this.install(cx)))
            .child(this.cli.problem === "missing" ? "Install" : "Update"),
        ),
      )
      .when(lost > 0, (el) =>
        el.child(
          div()
            .id("resume")
            .cursor_pointer()
            .px(8)
            .rounded(4)
            .bg(t.accent)
            .text_color(t.accent_foreground)
            .hover((s) => s.opacity(0.85))
            .on_click((_e, cx) => cx.spawn((cx) => this.resume(cx, false)))
            .child(`Resume ${lost}`),
        ),
      );
  }
}
