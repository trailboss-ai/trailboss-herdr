import { div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { theme, props, closeOverlay, notify, run, shared, setShared } from "herdr";
import { liveTree, liveList } from "./tree.js";
import { openReview, reviewFromBlock } from "./review.js";
import { statusFor, modelParts, contextText, turnText, loadParts, backgroundText, backgroundTip, quietText, rowToggles, markers, alertText, alertTip, CONTEXT_WARN } from "./live.js";
import { isBoard, boardRows, boardLines, moreText, moreTip, groupTone } from "./board.js";
import {
  target,
  sendArgs,
  tone,
  CHECKING,
  byWhere,
  queuedFor,
  queuedElsewhere,
  queuedText,
  nothingLooking,
  NOTHING_LOOKING,
  summary,
  removedText,
  finishedFor,
  finishedLine,
} from "./send.js";
import { sweepParent, hasSweep, sweepGroups, sweepCounts, heading, stateTone, nextTone, prBadge, firstLine, terminalFor } from "./sweep.js";
import { sweepReport, notedTasks, needsTaskLs, sameTarget } from "./report.js";
import { newReport, reportStep, reportCard } from "./reportcard.js";
import { unreadBadge, branchBadge, branchTip, seenOnFocus, markUnreadArgs, wantsRecap, recapKey, recapArgs, readRecap, recapTip } from "./unread.js";
import { LS_ARGS, loopsByRow, untilChip, untilTip, untilActions, untilDone } from "./until.js";
import { openInsights } from "../usage/insights.js";
import { BY, byCost, quotaBar } from "../usage/breakdown.js";
import { ICON, cliStatus, setupStep, recordInstall, blockInLayout, tb, plural, money, daysAgo, short, statusColor, isMaximized, toggleMaximized, Grip } from "../lib.js";

// The dashboard (Alt+Shift+T, or click the status block): Live, Sessions, Usage, Quota and
// Stats, each one Trailboss command, plus a button for the Insights window.

const TABS = ["Live", "Sessions", "Usage", "Quota", "Stats"];
// A Live row's background-jobs tooltip, made once per `live` result (rows are new objects
// each refresh) rather than at every draw.
const bgTips = new WeakMap();
const bgTip = (r) => {
  if (!bgTips.has(r)) bgTips.set(r, backgroundTip(r));
  return bgTips.get(r);
};
// Away recaps (`trailboss recap`), { line, tip } or null, by recapKey: one call per session
// each time its unread turns change, kept across dashboard openings, never asked at a draw.
const recaps = new Map();
// The last `trailboss stats` result, shared with the Stats side panel (same shape there).
const STATS_KEY = "trailboss.stats";

export class Dashboard {
  init(p, cx) {
    this.overlay = p.overlay;
    this.grip = new Grip("dashboard", 860, 580, 2);
    this.grip.maxed = () => isMaximized("dashboard");
    this.initOverlay(cx);
  }

  initOverlay(cx) {
    this.tab = props()?.tab ?? "Live";
    this.rows = {};
    this.loading = {};
    this.errors = {};
    this.input = InputState.new({ placeholder: "Search every agent's sessions…" });
    this.typed = 0;
    this.input.on("submit", (_e, cx) => this.load(cx, "Sessions"));
    // Search as you type, once typing pauses.
    this.input.on("change", (_e, cx) => {
      const n = ++this.typed;
      cx.spawn(async (cx) => {
        await new Promise((r) => cx.timer.after(300, () => r()));
        if (n === this.typed) await this.load(cx, "Sessions");
      });
    });
    // Live's send bar: the checked rows' `send --to` targets, the message, and what came of it.
    this.picked = new Set();
    this.message = InputState.new({ placeholder: "Message the checked agents…" });
    this.message.on("submit", (_e, cx) => cx.spawn((cx) => this.send(cx, false)));
    this.sending = null; // the targets while `send --yes` is out (it checks before answering)
    this.sent = null; // its rows
    this.sentMap = null; // those rows by `where`, for the Live rows that show them
    this.sendError = null;
    // Live's Sweep panel: { parent, where, data, loading, error, noted, report } for one row's
    // session, or null. `noted`: the tasks with review notes; `report`: an open Report back card.
    this.sweep = null;
    this.sweepN = 0; // which `sweep` call is the latest, so an older one's answer is dropped
    this.toggling = null; // the `where` of the row being pinned, settled or quieted, or undone
    this.boardless = false; // `live --board` failed where `live` worked: an older CLI, no Board view
    this.opened = new Set(); // the Board's "+N at rest" and "N settled" lines that are open
    this.marking = null; // the `where` of the row being marked unread
    this.looping = null; // the id of the `until` loop being paused, resumed or stopped
    this.loops = new Map(); // each Live row's running `until` loop, matched once per refresh
    this.recapping = false; // a round of recap calls is out
    this.cli = null; // cliStatus() while the CLI is missing or too old
    this.inLayout = true; // whether the status-bar block is in the current layout
    this.setup = null; // a setup step's progress or failure
    cx.spawn((cx) => this.start(cx));
    cx.spawn(() => recordInstall());
    // The Live tab stays live while open.
    cx.timer.every(5000, (cx) => {
      if (this.tab === "Live") cx.spawn((cx) => this.load(cx, "Live"));
    });
  }

  async start(cx) {
    const s = await cliStatus();
    this.cli = s.problem ? s : null;
    this.bin = s.problem ? null : s.bin;
    this.paid = s.paid; // the paid commands (queue, until, report, task) work
    this.inLayout = (await blockInLayout()) !== false;
    cx.notify();
    if (this.bin) await this.load(cx, this.tab);
  }

  // A setup step from setup_mod.py, only ever on a click: "get-cli" or "add-block".
  async runSetup(cx, step) {
    this.setup = step === "get-cli" ? "Installing…" : "Adding the block…";
    cx.notify();
    const r = await setupStep(step);
    this.setup = r.ok ? null : r.message;
    if (r.ok) notify({ title: r.message, level: "success", icon: ICON });
    await this.start(cx);
  }

  // What's missing for Trailboss to work, with the button that fixes it.
  setupBanner(t) {
    const cli = this.cli;
    const text = cli ? cli.text : !this.inLayout ? "Trailboss's status-bar block isn't in this layout: tracking and resume need it." : null;
    if (!text) return [];
    const label = cli ? (cli.problem === "missing" ? "Install" : cli.problem === "old" ? "Update" : null) : "Add to layout";
    const step = cli ? "get-cli" : "add-block";
    return [
      h_flex()
        .px(10)
        .py(6)
        .gap(10)
        .items_center()
        .text_size(12)
        .child(div().flex_1().text_color(t.blocked).child(this.setup ?? text))
        .when(Boolean(label) && !this.setup?.endsWith("…"), (el) =>
          el.child(
            div()
              .id("setup")
              .cursor_pointer()
              .px(8)
              .py(2)
              .rounded(4)
              .bg(t.accent)
              .text_color(t.accent_foreground)
              .hover((s) => s.opacity(0.85))
              .on_click((_e, cx) => cx.spawn((cx) => this.runSetup(cx, step)))
              .child(label),
          ),
        ),
    ];
  }

  async load(cx, tab) {
    if (!this.bin || this.loading[tab]) return;
    this.loading[tab] = true;
    cx.notify();
    try {
      if (tab === "Live") {
        // The Board view reads `live --board`; its rows are the same rows `live` gives.
        const wantBoard = this.liveView === "board" && !this.boardless;
        let board = wantBoard ? await tb(["live", "--board"]).catch(() => null) : null;
        if (!isBoard(board)) board = null;
        this.rows.Live = board ? boardRows(board) : await tb(["live"]);
        // Only reached when `live` worked: the CLI has no board, so the view goes.
        if (wantBoard && !board) {
          this.boardless = true;
          this.liveView = null;
        }
        this.rows.Board = board;
        cx.spawn((cx) => this.loadRecaps(cx));
        this.rows.Lost = await tb(["resume", "--dry-run"]);
        // Queued messages and `until` loops are paid extras: Live still shows without them.
        if (this.paid) {
          this.rows.Queue = await tb(["queue"]).catch(() => this.rows.Queue ?? []);
          // One `until ls` for every row; a CLI without it shows none.
          this.loops = loopsByRow(this.rows.Live, await tb(LS_ARGS).catch(() => []));
        }
      } else if (tab === "Sessions") {
        // An empty box lists recent sessions; words search them, best hit per session.
        const q = this.input.value().trim();
        const words = q.split(/\s+/).filter(Boolean);
        this.query = q;
        if (!words.length) {
          this.rows.Sessions = await tb(["sessions", "-n", "40"]);
        } else {
          const seen = new Set();
          this.rows.Sessions = (await tb(["search", "-n", "200", ...words]))
            .filter((h) => !seen.has(`${h.agent}/${h.session_id}`) && seen.add(`${h.agent}/${h.session_id}`))
            .slice(0, 40);
        }
      } else if (tab === "Usage") {
        const by = (this.usageLoaded = this.usageBy ?? "day");
        this.rows.Usage = byCost(await tb(["usage", "--by", by, "--since", daysAgo(13)]), by);
        this.rows.Models = await tb(["usage", "--by", "model", "--since", daysAgo(29)]);
        this.rows.Plans = await tb(["plans"]);
      } else if (tab === "Quota") {
        this.rows.Quota = await tb(["quota"]);
      } else if (tab === "Stats") {
        // GitHub takes seconds: show the last result now, marked stale, while it answers.
        const last = shared(STATS_KEY);
        if (!this.rows.Stats && last?.s) {
          this.rows.Stats = [last.s];
          this.rows.Prs = last.s.prs ?? [];
          this.statsAt = last.at;
          cx.notify();
        }
        // One GitHub round: the summary carries the per-PR rows under `prs`.
        const rows = await tb(["stats"]);
        this.rows.Stats = rows;
        this.rows.Prs = rows[0]?.prs ?? [];
        this.statsAt = Date.now();
        if (rows[0]) setShared(STATS_KEY, { at: this.statsAt, s: rows[0] });
      }
      this.errors[tab] = null;
    } catch (e) {
      this.errors[tab] = String(e?.message ?? e);
    } finally {
      this.loading[tab] = false;
    }
    cx.notify();
    // Typing during a search is dropped by the loading guard above; catch up now.
    if (tab === "Sessions" && !this.errors.Sessions && this.input.value().trim() !== this.query)
      cx.spawn((cx) => this.load(cx, "Sessions"));
    // Likewise a Usage breakdown picked while the last one was loading.
    if (tab === "Usage" && !this.errors.Usage && (this.usageBy ?? "day") !== this.usageLoaded)
      cx.spawn((cx) => this.load(cx, "Usage"));
  }

  show(tab, cx) {
    this.tab = tab;
    if (tab === "Sessions") this.input.focus();
    if (!this.rows[tab]) cx.spawn((cx) => this.load(cx, tab));
    cx.notify();
  }

  // One table row: [text, width or null for the rest, color?], then `extra` (an element) if any.
  line(t, id, cells, onClick, extra) {
    return h_flex()
      .id(id)
      .px(10)
      .py(4)
      .gap(12)
      .rounded(5)
      .text_size(12)
      .when(Boolean(onClick), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(onClick))
      .children(
        cells.map(([text, w, color], i) =>
          div()
            .id(`${id}-${i}`)
            .when(w != null, (el) => el.w(w).flex_none())
            .when(w == null, (el) => el.flex_1().min_w(0))
            .truncate()
            .text_color(color ?? t.foreground)
            .child(String(text ?? "")),
        ),
      )
      .when(Boolean(extra), (el) => el.child(extra));
  }

  head(t, cells) {
    return h_flex()
      .px(10)
      .pb(4)
      .gap(12)
      .text_size(11)
      .text_color(t.dim)
      .children(
        cells.map(([text, w], i) =>
          div()
            .id(`h-${text}-${i}`)
            .when(w != null, (el) => el.w(w).flex_none())
            .when(w == null, (el) => el.flex_1())
            .child(text),
        ),
      );
  }

  note(t, text, color) {
    return div().px(10).py(6).text_size(12).text_color(color ?? t.dim).child(text);
  }

  // One agent in the Live tab: where, status and since when, cost and session; under it why
  // it needs you (else its turn), what it runs as and its processes' load. Click to focus
  // its terminal.
  liveRow(t, r, depth, tree, i) {
    const sharing = r.shares_with?.length ?? 0;
    const parent = r.parent ? `↳ from ${r.parent.split(" ")[0]} · ` : "";
    const now = Date.now();
    const indent = `${"   ".repeat(depth)}${depth ? "   " : ""}`;
    // The context's share stays quiet until it's nearly full.
    const ctx = contextText(r);
    const full = (r.context_pct ?? 0) > CONTEXT_WARN;
    const runs = modelParts(r);
    const load = loadParts(r);
    const quiet = quietText(r);
    const jobs = backgroundText(r);
    const unread = unreadBadge(r);
    const branches = branchBadge(r);
    const recap = wantsRecap(r, now) ? recaps.get(recapKey(r)) : null;
    const loop = this.loops.get(r);
    const alert = alertText(r.alert);
    // Only Herdr's own terminals can be focused from here.
    const focus = r.terminal && (r.host ?? "herdr") === "herdr" ? (_e, cx) => cx.spawn(() => this.focus(r.terminal, r)) : null;
    return v_flex()
      .id(`live-${i}`)
      .rounded(5)
      .when(Boolean(focus), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(focus))
      .child(
        this.line(t, `live-${i}-top`, [
          [`${"   ".repeat(depth)}${depth ? "└ " : ""}${r.where}`, 260],
          quiet ? [quiet[0], 96, t[quiet[1]]] : [statusFor(r, now), 96, statusColor(t, r.status)],
          [money(r.cost_usd), 70, alert ? t.blocked : t.muted],
          !tree && sharing
            ? [`${parent}⇄ ${sharing + 1} in folder · ${r.title ?? r.cwd}`, null, t.working]
            : [`${tree ? "" : parent}${r.title ?? r.cwd ?? ""}`, null, t.muted],
        ]),
      )
      .child(
        h_flex()
          .id(`live-${i}-under`)
          .px(10)
          .pb(4)
          .gap(12)
          .text_size(11)
          .text_color(t.dim)
          .child(
            div()
              .id(`live-${i}-why`)
              .flex_1()
              .min_w(0)
              .truncate()
              .when(Boolean(r.needs), (el) => el.text_color(t.blocked))
              .when(!r.needs && Boolean(recap), (el) => el.text_color(t.muted).when(Boolean(recap?.tip), (el) => el.tooltip(recap.tip)))
              .child(`${indent}${markers(r)}${r.needs ?? recap?.line ?? turnText(r, now)}`),
          )
          .when(Boolean(alert), (el) => el.child(div().id(`alert-${i}`).flex_none().text_color(t.blocked).tooltip(alertTip(r.alert)).child(alert)))
          .when(Boolean(unread), (el) => el.child(this.badge(t, `unread-${i}`, unread, "Finished turns you haven't seen")))
          .when(Boolean(branches), (el) => el.child(this.badge(t, `branches-${i}`, branches, branchTip(r))))
          .when(Boolean(loop), (el) => el.children(this.untilLoop(t, loop, i, now)))
          .when(runs.length > 0, (el) =>
            el.child(
              h_flex()
                .flex_none()
                .gap(4)
                .child(div().text_color(t.muted).child(runs.filter((p) => p !== ctx).join(" · ")))
                .when(Boolean(ctx), (el) =>
                  el.child(div().text_color(full ? t.blocked : t.dim).child(`${runs.length > 1 ? "· " : ""}${ctx}`)),
                ),
            ),
          )
          .when(Boolean(jobs), (el) =>
            el.child(div().id(`live-${i}-bg`).flex_none().text_color(t.muted).tooltip(bgTip(r)).child(jobs)),
          )
          // Dim unless high.
          .when(load.length > 0, (el) =>
            el.child(
              h_flex()
                .flex_none()
                .w(110)
                .gap(4)
                .children(load.map(([text, high], j) => div().text_color(high ? t.blocked : t.dim).child(`${j ? "· " : ""}${text}`))),
            ),
          )
          // Every view (By folder, List, Board): this agent's own session in Agent changes.
          .when(Boolean(r.agent && r.session && (r.workspace ?? r.cwd)), (el) =>
            el.child(this.changesLink(t, `live-${i}-changes`, r.workspace ?? r.cwd, `${r.agent}:${r.session}`, "What this session changed, with undo")),
          )
          .when(hasSweep(r), (el) => el.child(this.sweepToggle(t, r, i)))
          .when(Boolean(markUnreadArgs(r)), (el) => el.child(this.markUnread(t, r, i)))
          .children(rowToggles(r).map((tg) => this.rowToggle(t, r, i, tg))),
      );
  }

  // Goes to an agent's terminal and closes the dashboard; when the CLI tracks unread replies,
  // marks its session seen first (`trailboss seen`). An older CLI's refusal is ignored.
  async focus(terminal, row) {
    run("pane.focus", { terminal });
    const seen = seenOnFocus(row);
    try {
      if (seen) await tb(seen);
    } catch {}
    closeOverlay(this.overlay);
  }

  // A small accent badge on a Live row's second line: "3 unread", "⑂ 2".
  badge(t, id, text, tip) {
    return div().id(id).flex_none().px(5).rounded(4).bg(t.accent).text_color(t.accent_foreground).text_size(10.5).tooltip(tip).child(text);
  }

  // "Mark unread" on a Live row whose replies you've seen: `trailboss seen --unread`.
  markUnread(t, r, i) {
    const busy = this.marking === r.where;
    return div()
      .id(`unread-mark-${i}`)
      .flex_none()
      .cursor_pointer()
      .text_color(t.dim)
      .hover((s) => s.text_color(t.foreground))
      .tooltip("Count its last reply as unread again (trailboss seen --unread)")
      .on_click((_e, cx) => {
        cx.stop_propagation(); // not the row's click, which focuses its terminal
        if (!busy) cx.spawn((cx) => this.mark(cx, r.where, markUnreadArgs(r)));
      })
      .child(busy ? "…" : "Mark unread");
  }

  async mark(cx, where, args) {
    this.marking = where;
    cx.notify();
    try {
      await tb(args);
    } catch (e) {
      notify({ title: `Couldn't mark ${where} unread`, body: String(e?.message ?? e), level: "error" });
    }
    while (this.loading.Live) await new Promise((r) => cx.timer.after(100, () => r()));
    await this.load(cx, "Live");
    this.marking = null;
    cx.notify();
  }

  // The away recap for each unread row whose oldest unread turn ended 10+ minutes ago, asked
  // once per session and unread count (a failed or unknown `recap` isn't asked again).
  async loadRecaps(cx) {
    if (this.recapping) return;
    this.recapping = true;
    try {
      const now = Date.now();
      const want = (this.rows.Live ?? []).filter((r) => wantsRecap(r, now));
      const keys = new Set(want.map(recapKey));
      for (const k of recaps.keys()) if (!keys.has(k)) recaps.delete(k);
      for (const r of want) {
        const key = recapKey(r);
        if (recaps.has(key)) continue;
        recaps.set(key, null);
        try {
          const rc = readRecap(await tb(recapArgs(r)), r);
          if (rc) recaps.set(key, { line: rc.line, tip: recapTip(rc) });
        } catch {}
        cx.notify();
      }
    } finally {
      this.recapping = false;
    }
  }

  // A running `until` loop on its row: "until: round 2 · failing · $0.84" (the check and its
  // minutes on hover), then Pause, Resume or Stop, each only on a click.
  untilLoop(t, l, i, now) {
    const [text, tone] = untilChip(l);
    const busy = this.looping === l.id;
    return [
      div().id(`until-${i}`).flex_none().text_color(t[tone] ?? t.muted).tooltip(untilTip(l, now)).child(text),
      ...untilActions(l).map(([label, args, tip]) =>
        div()
          .id(`until-${i}-${label}`)
          .flex_none()
          .cursor_pointer()
          .text_color(t.dim)
          .hover((s) => s.text_color(t.foreground))
          .tooltip(tip)
          .on_click((_e, cx) => {
            cx.stop_propagation(); // not the row's click, which focuses its terminal
            if (this.looping == null) cx.spawn((cx) => this.untilDo(cx, l, label, args));
          })
          .child(busy ? "…" : label),
      ),
    ];
  }

  // Runs `until pause|resume|stop <id>`, then reloads Live to show what the loop says now.
  async untilDo(cx, l, label, args) {
    this.looping = l.id;
    cx.notify();
    try {
      await tb(args);
      notify({ title: untilDone(l, label), level: "success", icon: ICON });
    } catch (e) {
      notify({ title: `Couldn't ${label.toLowerCase()} the until loop`, body: String(e?.message ?? e), level: "error" });
    }
    while (this.loading.Live) await new Promise((r) => cx.timer.after(100, () => r()));
    await this.load(cx, "Live");
    this.looping = null;
    cx.notify();
  }

  // "Changes ↗": Agent changes for a folder, on one session when given ("agent:id"). As
  // Insights ↗: through the block, which outlives the dashboard; without one, open it here
  // and stay open.
  changesLink(t, id, folder, session, tip) {
    return div()
      .id(id)
      .flex_none()
      .cursor_pointer()
      .text_color(t.dim)
      .hover((s) => s.text_color(t.foreground))
      .tooltip(tip)
      .on_click((_e, cx) => {
        cx.stop_propagation(); // not the row's click, which focuses its terminal
        if (this.inLayout) {
          reviewFromBlock(folder, session);
          closeOverlay(this.overlay);
        } else openReview(folder, session);
      })
      .child("Changes ↗");
  }

  // Pin / Unpin, Settle / Unsettle or Quiet / Unquiet on a Live row (rowToggles): pinned
  // agents come first, settled ones leave the Board, quiet ones stop counting as needing you.
  rowToggle(t, r, i, [label, calls, tip]) {
    const busy = this.toggling === r.where;
    return div()
      .id(`toggle-${i}-${label}`)
      .flex_none()
      .cursor_pointer()
      .text_color(t.dim)
      .hover((s) => s.text_color(t.foreground))
      .tooltip(tip)
      .on_click((_e, cx) => {
        cx.stop_propagation(); // not the row's click, which focuses its terminal
        if (this.toggling == null) cx.spawn((cx) => this.toggle(cx, r.where, label, calls));
      })
      .child(busy ? "…" : label);
  }

  // Runs each `live --pin|--settle|--quiet…` call, then reloads Live to show the change.
  async toggle(cx, where, label, calls) {
    this.toggling = where;
    cx.notify();
    try {
      for (const args of calls) await tb(args);
    } catch (e) {
      notify({ title: `Couldn't ${label.toLowerCase()} ${where}`, body: String(e?.message ?? e), level: "error" });
    }
    // Says "…" until the reload shows it.
    await this.reloadLive(cx);
    this.toggling = null;
    cx.notify();
  }

  // Loads Live again once a load already out is done (its answer may predate a change).
  async reloadLive(cx) {
    while (this.loading.Live) await new Promise((r) => cx.timer.after(100, () => r()));
    await this.load(cx, "Live");
  }

  // ---------------------------------------------------------------- Live's Sweep panel

  // "Sweep ▸" on a Live row: opens, under it, what was started from its session.
  sweepToggle(t, r, i) {
    const open = this.sweep?.parent === sweepParent(r);
    return div()
      .id(`sweep-toggle-${i}`)
      .flex_none()
      .cursor_pointer()
      .text_color(open ? t.foreground : t.dim)
      .hover((s) => s.text_color(t.foreground))
      .tooltip("What was started from this session, and what's next (trailboss sweep)")
      .on_click((_e, cx) => {
        cx.stop_propagation(); // not the row's click, which focuses its terminal
        if (open) this.sweep = null;
        else {
          this.sweep = { parent: sweepParent(r), where: r.where, data: null, loading: false, error: null };
          cx.spawn((cx) => this.loadSweep(cx));
        }
        cx.notify();
      })
      .child(open ? "Sweep ▾" : "Sweep ▸");
  }

  // `sweep --parent` asks GitHub for PRs and CI and can take seconds: it runs on its own, so
  // Live keeps refreshing meanwhile, and the last result stays up until the new one is in.
  async loadSweep(cx) {
    const sw = this.sweep;
    if (!sw || !this.bin) return;
    const n = ++this.sweepN;
    sw.loading = true;
    cx.notify();
    try {
      const data = await tb(["sweep", "--parent", sw.parent]);
      // Which of its tasks have review notes to report back: sweep's rows say so themselves,
      // else (an older CLI) `task ls` does, asked only when there are tasks.
      const tasks = this.paid && needsTaskLs(data?.rows) ? await tb(["task", "ls"]).catch(() => null) : null;
      if (n !== this.sweepN) return;
      sw.data = data;
      sw.noted = notedTasks(tasks);
      sw.error = null;
    } catch (e) {
      if (n !== this.sweepN) return;
      sw.error = String(e?.message ?? e);
    } finally {
      if (n === this.sweepN) sw.loading = false;
    }
    cx.notify();
  }

  // The panel: grouped by what's next (your decisions first), each row's state, PR and CI,
  // and the first line of what it last said; click one to go to its terminal.
  sweepPanel(t, live) {
    const sw = this.sweep;
    const groups = sweepGroups(sw.data);
    const counts = sweepCounts(groups);
    const small = (id) => h_flex().id(id).px(10).text_size(11.5);
    const link = (id, label, tip, click) =>
      div()
        .id(id)
        .flex_none()
        .cursor_pointer()
        .text_color(t.dim)
        .hover((s) => s.text_color(t.foreground))
        .tooltip(tip)
        .on_click(click)
        .child(label);
    const out = [
      small("sweep-head")
        .pt(4)
        .pb(4)
        .gap(10)
        .items_center()
        .child(div().flex_none().font_semibold().child("Started from here"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(counts))
        .child(
          sw.loading
            ? div().flex_none().text_color(t.dim).child("Sweeping…")
            : link("sweep-refresh", "↻ Refresh", `trailboss sweep --parent ${sw.parent}`, (_e, cx) => cx.spawn((cx) => this.loadSweep(cx))),
        )
        .child(
          link("sweep-close", "✕", "Close the sweep", (_e, cx) => {
            this.sweep = null;
            this.sweepN++;
            cx.notify();
          }),
        ),
    ];
    if (sw.error) out.push(small("sweep-err").pb(4).text_color(t.blocked).child(sw.error));
    if (sw.loading && !sw.data) out.push(small("sweep-wait").pb(4).text_color(t.dim).child("Asking GitHub for PRs and CI… this can take a few seconds."));
    if (sw.data && !sw.data.rows?.length) out.push(small("sweep-none").pb(4).text_color(t.dim).child("Nothing was started from this session."));
    groups.forEach((g, gi) => {
      out.push(small(`sweep-g-${gi}`).pt(4).text_size(11).text_color(t.dim).child(`${heading(g.kind)} (${g.rows.length})`));
      g.rows.forEach(({ row, next }, j) => {
        const id = `sweep-${gi}-${j}`;
        const badge = prBadge(row.pr);
        const term = terminalFor(row, live);
        const termRow = term ? (live ?? []).find((x) => x.terminal === term && (x.host ?? "herdr") === "herdr") : null;
        const indent = row.depth ? `${"   ".repeat(row.depth - 1)}└ ` : "";
        const report = sweepReport(row, sw.noted);
        out.push(
          v_flex()
            .id(id)
            .rounded(5)
            .when(Boolean(term), (el) =>
              el
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => cx.spawn(() => this.focus(term, termRow))),
            )
            .child(
              this.line(t, `${id}-top`, [
                [`${indent}${row.name ?? row.where ?? row.session ?? "?"}`, 236],
                [row.state, 80, t[stateTone(row.state)] ?? t.muted],
                [badge?.text ?? "", 150, badge ? (t[badge.tone] ?? t.muted) : t.dim],
                [firstLine(row.said), null, t.muted],
              ]),
            )
            .child(
              h_flex()
                .px(10)
                .pb(4)
                .text_size(11)
                .text_color(next ? (t[nextTone(next.kind)] ?? t.dim) : t.dim)
                .child(div().flex_1().min_w(0).truncate().child(`${"   ".repeat(row.depth ?? 0)}${next?.text ?? row.detail ?? ""}`))
                .when(Boolean(report) && this.paid, (el) =>
                  el.child(
                    link(`${id}-report`, "↩ Report back", report?.kind === "task" ? "Queue the task's latest review notes for its agent" : "Queue its last reply for the session it was started from", (_e, cx) => {
                      cx.stop_propagation();
                      this.openReport(cx, sw, report);
                    }),
                  ),
                ),
            ),
        );
        if (report && sameTarget(sw.report?.target, report)) out.push(this.sweepReportCard(t, sw));
      });
    });
    (sw.data?.notes ?? []).forEach((text, i) => out.push(small(`sweep-note-${i}`).pt(2).text_color(t.dim).child(text)));
    return v_flex().id("sweep").ml(30).mr(10).mt(2).mb(8).py(4).rounded(6).border_1().border_color(t.border).bg(t.background).children(out);
  }

  // Report back from a Sweep row: the plan first, in a card under the row.
  openReport(cx, sw, target) {
    const card = newReport(target);
    sw.report = card;
    cx.spawn((cx) => reportStep(card, false, () => cx.notify()));
  }

  // Send queues it; Live then shows it under the target's row, as other queued messages.
  sweepReportCard(t, sw) {
    const card = sw.report;
    return reportCard(t, card, {
      id: "sweep-report",
      send: (_e, cx) =>
        cx.spawn(async (cx) => {
          const r = await reportStep(card, true, () => cx.notify());
          if (r.row) await this.load(cx, "Live");
        }),
      close: (_e, cx) => {
        if (sw.report === card) sw.report = null;
        cx.notify();
      },
    });
  }

  // ---------------------------------------------------------------- Live's send bar

  // A Live row with its checkbox in front: checked rows get the send bar's message. Rows
  // with no terminal to type into get a blank instead.
  pickable(t, r, i, row) {
    const to = target(r);
    const on = to != null && this.picked.has(to);
    return h_flex()
      .items_center()
      .child(
        div()
          .id(`pick-${i}`)
          .w(22)
          .flex_none()
          .pl(8)
          .text_size(12)
          .text_color(on ? t.accent : t.dim)
          .when(to != null, (el) =>
            el
              .cursor_pointer()
              .hover((s) => s.text_color(t.foreground))
              .on_click((_e, cx) => {
                if (!this.picked.delete(to)) this.picked.add(to);
                cx.notify();
              }),
          )
          .child(to == null ? "" : on ? "☑" : "☐"),
      )
      .child(div().flex_1().min_w(0).child(row));
  }

  // Under a Live row: what `send` did there ("checking…" while it looks), and the messages
  // queued for it, each with Take back.
  sendNotes(t, r, i) {
    const out = [];
    const small = (id, text, color) => h_flex().id(id).pl(44).pr(10).pb(2).gap(8).text_size(11.5).text_color(color).child(text);
    const to = target(r);
    const res = this.sending ? (this.sending.has(to) ? { action: null } : null) : this.sentMap?.[r.where];
    if (res) {
      const [label, c] = res.action == null ? CHECKING : tone(res.action);
      out.push(small(`sent-${i}`, div().truncate().child(res.detail ? `${label} · ${res.detail}` : label), t[c] ?? t.muted));
    }
    queuedFor(this.rows.Queue, r).forEach((q, j) => out.push(this.queuedLine(t, q, `q-${i}-${j}`, small)));
    // What came of its queued messages in the last 5 minutes; hover for what the look found.
    const now = Date.now();
    finishedFor(this.rows.Queue, r, now).forEach((q, j) => {
      const [text, c] = finishedLine(q, now);
      out.push(small(`qd-${i}-${j}`, div().truncate().child(text), t[c] ?? t.muted).when(Boolean(q.detail), (el) => el.tooltip(q.detail)));
    });
    return out;
  }

  // One queued message, with Take back while it can still be taken back. `prefix` names the
  // place when it isn't under its row.
  queuedLine(t, q, id, small, prefix = "") {
    const [label, c] = tone(q.state);
    return small(id, div().flex_1().min_w(0).truncate().child(`${prefix}${label} ${queuedText(q)}`), t[c] ?? t.muted).when(
      q.state !== "typing",
      (el) =>
        el.child(
          div()
            .id(`${id}-rm`)
            .flex_none()
            .cursor_pointer()
            .text_color(t.dim)
            .hover((s) => s.text_color(t.foreground))
            .tooltip(`trailboss queue rm ${q.id}`)
            .on_click((_e, cx) => cx.spawn((cx) => this.takeBack(cx, q.id)))
            .child("Take back"),
        ),
    );
  }

  // Types the message into the checked agents (`send --yes`), or with `queue`, keeps it for
  // any that are mid-turn and types it when that turn ends (`send --queue --yes`).
  async send(cx, queue) {
    const message = this.message.value().trim();
    if (this.sending || !message) return;
    const live = new Set((this.rows.Live ?? []).map(target).filter(Boolean));
    const targets = [...this.picked].filter((x) => live.has(x));
    this.sendError = targets.length ? null : "Check the agents to send it to.";
    if (!targets.length) return cx.notify();
    this.sending = new Set(targets);
    this.sent = null;
    this.sentMap = null;
    cx.notify();
    try {
      this.sent = await tb(sendArgs(message, targets, queue));
      this.sentMap = byWhere(this.sent, this.rows.Live).map;
      this.message.set_value("");
    } catch (e) {
      this.sendError = String(e?.message ?? e);
    } finally {
      this.sending = null;
    }
    cx.notify();
    await this.load(cx, "Live");
  }

  async takeBack(cx, id) {
    try {
      const r = removedText(await tb(["queue", "rm", id]), id);
      notify({ ...r, icon: ICON });
    } catch (e) {
      notify({ title: `Couldn't take back ${id}`, body: String(e?.message ?? e), level: "error" });
    }
    await this.load(cx, "Live");
  }

  sendBar(t) {
    const rows = this.rows.Live ?? [];
    const notes = [];
    if (this.sendError) notes.push([this.sendError, t.blocked]);
    if (this.sending) notes.push([`Sending to ${plural(this.sending.size, "agent")}… checking each.`, t.dim]);
    if (this.sent) {
      notes.push([summary(this.sent), t.muted, true]); // with Clear
      // Rows no Live row shows: a target that found no agent, or one that has since gone.
      byWhere(this.sent, rows).rest.forEach((r) => notes.push([`${r.where}: ${tone(r.action)[0]} · ${r.detail}`, t.dim]));
    }
    if (nothingLooking(this.rows.Queue, this.sent)) notes.push([NOTHING_LOOKING, t.blocked]);

    const targets = rows.map(target).filter(Boolean);
    const all = targets.length > 0 && targets.every((x) => this.picked.has(x));
    const n = targets.filter((x) => this.picked.has(x)).length;
    const busy = Boolean(this.sending);
    const note = (id, text, color) => h_flex().id(id).gap(8).text_size(11.5).text_color(color).child(text);
    const button = (id, label, tip, queue, solid) =>
      div()
        .id(id)
        .flex_none()
        .px(10)
        .py(5)
        .rounded(6)
        .text_size(12)
        .bg(solid ? t.solid : t.surface)
        .border_1()
        .border_color(solid ? t.solid : t.border)
        .text_color(solid ? t.solid_foreground : t.foreground)
        .tooltip(tip)
        .when(busy, (el) => el.opacity(0.5))
        .when(!busy, (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.opacity(0.85))
            .on_click((_e, cx) => cx.spawn((cx) => this.send(cx, queue))),
        )
        .child(label);
    return v_flex()
      .id("send-bar")
      .px(12)
      .py(8)
      .gap(6)
      .border_t(1)
      .border_color(t.border)
      .children(
        notes.map(([text, color, clear], i) =>
          note(`send-note-${i}`, div().flex_1().min_w(0).truncate().child(text), color).when(clear && !busy, (el) =>
            el.child(
              div()
                .id("send-clear")
                .flex_none()
                .cursor_pointer()
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .tooltip("Hide these results (the checks stay)")
                .on_click((_e, cx) => {
                  this.sent = null;
                  this.sentMap = null;
                  cx.notify();
                })
                .child("Clear"),
            ),
          ),
        ),
      )
      // Queued for an agent Live doesn't show (gone, or its session changed): typed only into that session.
      .children(
        queuedElsewhere(this.rows.Queue, rows).map((q, i) => this.queuedLine(t, q, `send-q-${i}`, note, `${q.where ?? "?"}: `)),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            div()
              .id("pick-all")
              .flex_none()
              .cursor_pointer()
              .text_size(12)
              .text_color(n ? t.accent : t.dim)
              .hover((s) => s.text_color(t.foreground))
              .tooltip(all ? "Uncheck all" : "Check every agent")
              .on_click((_e, cx) => {
                if (all) this.picked.clear();
                else targets.forEach((x) => this.picked.add(x));
                cx.notify();
              })
              .child(`${all ? "☑" : "☐"} ${n} checked`),
          )
          .child(Input.new(this.message).flex_1().h(28).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12))
          .child(button("send", "Send", "Type it now where the agent is idle; the rest are skipped", false, true))
          .when(this.paid, (el) => el.child(button("queue", "Queue", "Like Send, but an agent mid-turn gets it when its turn ends", true, false))),
      );
  }

  body(t) {
    const tab = this.tab;
    const err = this.errors[tab] ?? this.error;
    const out = [...this.setupBanner(t)];
    if (this.cli) return out;
    if (err) out.push(this.note(t, err, t.blocked));
    if (this.loading[tab] && !this.rows[tab]) out.push(this.note(t, tab === "Stats" ? "Asking GitHub…" : "Loading…"));

    if (tab === "Live") {
      const rows = this.rows.Live ?? [];
      const view = this.liveView === "board" && !this.boardless ? "board" : this.liveView === "list" ? "list" : "tree";
      const tree = view === "tree";
      const views = [["tree", "By folder"], ["list", "List"], ...(this.boardless ? [] : [["board", "Board"]])];
      out.push(
        h_flex()
          .px(10)
          .pb(6)
          .gap(10)
          .text_size(11.5)
          .children(
            views.map(([v, label]) =>
              div()
                .id(`view-${v}`)
                .cursor_pointer()
                .text_color(v === view ? t.foreground : t.dim)
                .hover((s) => s.text_color(t.foreground))
                .when(v === "board", (el) => el.tooltip("Grouped by state, as trailboss live --board"))
                .on_click((_e, cx) => {
                  if (v === view) return;
                  // The Board reads another command: load it (or `live` again) now.
                  const reload = v === "board" || view === "board";
                  this.liveView = v;
                  if (reload) cx.spawn((cx) => this.reloadLive(cx));
                  cx.notify();
                })
                .child(label),
            ),
          ),
      );
      out.push(this.pickable(t, null, "head", this.head(t, [["Where", 260], ["Status", 96], ["Cost", 70], ["Session", null]])));
      // By folder: agents sharing a folder under one heading, sub-agents indented under the
      // agent that started them. List: one row each, as `live` returns them. Board: `live
      // --board`'s groups, until it has loaded (switching to it) the rows as a list.
      const board = view === "board" && isBoard(this.rows.Board) ? this.rows.Board : null;
      const lines = board ? boardLines(board, this.opened) : tree ? liveTree(rows) : liveList(rows);
      lines.forEach(({ group: g, row: r, depth, more, count, open }, i) => {
        if (more) {
          out.push(
            div()
              .id(`more-${more}`)
              .px(10)
              .pt(8)
              .pb(2)
              .text_size(11.5)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.text_color(t.foreground))
              .tooltip(moreTip(more))
              .on_click((_e, cx) => {
                if (open) this.opened.delete(more);
                else this.opened.add(more);
                cx.notify();
              })
              .child(`${open ? "▾" : "▸"} ${moreText(more, count)}`),
          );
          return;
        }
        if (g && board) {
          out.push(
            div()
              .px(10)
              .pt(8)
              .pb(2)
              .text_size(11.5)
              .text_color(t[groupTone(g.state)] ?? t.dim)
              .child(`${g.name} · ${g.count}`),
          );
          return;
        }
        if (g) {
          // More than one agent working in one folder can overwrite each other's changes.
          const busy = g.working > 1;
          out.push(
            h_flex()
              .px(10)
              .pt(8)
              .pb(2)
              .gap(8)
              .text_size(11.5)
              .text_color(busy ? t.working : t.dim)
              .child(
                div().child(
                  `${busy ? "⚠ " : ""}${g.name} · ${g.count} ${g.count === 1 ? "agent" : "agents"}` +
                    `${g.needs ? ` · ${g.needs} ${g.needs === 1 ? "needs" : "need"} you` : ""}${g.working ? ` · ${g.working} working` : ""}`,
                ),
              )
              .child(this.changesLink(t, `changes-${i}`, g.folder, null, `What each agent session changed in ${g.folder}, with undo`)),
          );
          return;
        }
        // On the Board, a sub-agent sits under its parent, which names it already.
        out.push(this.pickable(t, r, i, this.liveRow(t, r, depth, board ? depth > 0 : tree, i)), ...this.sendNotes(t, r, i));
        if (this.sweep && sweepParent(r) === this.sweep.parent) out.push(this.sweepPanel(t, rows));
      });
      // Its agent has left Live since: the panel stays, after the list.
      if (this.sweep && !rows.some((r) => sweepParent(r) === this.sweep.parent)) {
        out.push(this.note(t, `Sweep of ${this.sweep.where ?? this.sweep.parent}, no longer running:`), this.sweepPanel(t, rows));
      }
      if (!rows.length && this.rows.Live) out.push(this.note(t, "No agents running."));
      else if (board && !lines.some((l) => l.row)) out.push(this.note(t, "Nothing on the board."));
      const lost = this.rows.Lost ?? [];
      if (lost.length) {
        out.push(
          h_flex()
            .px(10)
            .pt(14)
            .pb(4)
            .gap(10)
            .items_center()
            .child(div().text_size(12).font_semibold().child(`Lost (${lost.length})`))
            .child(
              div()
                .id("resume-now")
                .cursor_pointer()
                .px(8)
                .rounded(4)
                .text_size(11.5)
                .bg(t.solid)
                .text_color(t.solid_foreground)
                .hover((s) => s.opacity(0.85))
                .on_click((_e, cx) =>
                  cx.spawn(async (cx) => {
                    const rows = await tb(["resume"]).catch((e) => {
                      notify({ title: "Resume failed", body: String(e?.message ?? e), level: "error" });
                      return [];
                    });
                    const done = rows.filter((r) => r.action === "resumed").length;
                    notify({ title: `Resumed ${plural(done, "agent session")}`, level: done ? "success" : "info" });
                    await this.load(cx, "Live");
                  }),
                )
                .child("Resume now"),
            ),
        );
        lost.forEach((r, i) =>
          out.push(this.line(t, `lost-${i}`, [[r.where, 260], [r.action, 110, t.muted], [r.detail, null, t.dim]])),
        );
      }
    }

    if (tab === "Sessions") {
      out.push(
        div()
          .px(10)
          .pb(8)
          .child(
            Input.new(this.input)
              .h(30)
              .px(10)
              .rounded(7)
              .border_1()
              .border_color(t.input)
              .bg(t.background)
              .text_size(12.5)
              .text_color(t.foreground),
          ),
      );
      // Rows are search hits when there's a query, else recent sessions from `trailboss sessions`.
      const rows = this.rows.Sessions;
      if (rows && !rows.length) out.push(this.note(t, this.query ? "No matches." : "No sessions indexed yet."));
      if (rows?.length && !this.query)
        out.push(this.note(t, "Recent sessions. Type to search them all; click one to reopen it in a new tab."));
      (rows ?? []).forEach((r, i) =>
        out.push(
          this.line(
            t,
            `hit-${i}`,
            [
              [(r.ts ?? r.ended ?? r.started ?? "").slice(0, 10), 80, t.dim],
              [r.agent, 60, t.muted],
              [short(r.title ?? r.first_prompt, 40), 230],
              [r.snippet ?? r.cwd, null, t.muted],
            ],
            r.resume_argv
              ? () => {
                  run("tab.new", { name: short(r.title ?? r.agent, 30), folder: r.cwd ?? undefined, argv: r.resume_argv });
                  closeOverlay(this.overlay);
                }
              : null,
            // A recent session's or a search hit's id: what it changed in its folder.
            r.cwd && (r.id ?? r.session_id)
              ? this.changesLink(t, `hit-${i}-changes`, r.cwd, `${r.agent}:${r.id ?? r.session_id}`, "What this session changed, with undo")
              : null,
          ),
        ),
      );
    }

    if (tab === "Usage") {
      const days = this.rows.Usage ?? [];
      const by = this.usageBy ?? "day";
      const keyW = by === "day" ? 90 : 300;
      const max = Math.max(1, ...days.map((d) => d.cost_usd ?? 0));
      // Last 14 days by day, project or session (`usage --by`); a project or session is its key.
      out.push(
        h_flex()
          .px(10)
          .pb(6)
          .gap(4)
          .items_center()
          .text_size(12)
          .child(div().pr(6).text_color(t.dim).child("Last 14 days by"))
          .children(
            BY.map(([key, label]) =>
              div()
                .id(`usage-by-${key}`)
                .cursor_pointer()
                .px(8)
                .py(2)
                .rounded(5)
                .bg(by === key ? t.selected : t.surface)
                .text_color(by === key ? t.foreground : t.muted)
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => {
                  if (by === key) return;
                  this.usageBy = key;
                  this.rows.Usage = null;
                  cx.spawn((cx) => this.load(cx, "Usage"));
                })
                .child(label),
            ),
          ),
      );
      out.push(this.head(t, [[BY.find(([k]) => k === by)[1], keyW], ["API-equivalent cost", null], ["", 80], ["Tokens", 110]]));
      days.forEach((d, i) =>
        out.push(
          h_flex()
            .id(`day-${i}`)
            .px(10)
            .py(3)
            .gap(12)
            .items_center()
            .text_size(12)
            .child(div().id(`day-${i}-key`).w(keyW).flex_none().truncate().text_color(t.muted).child(d.key))
            .child(
              div()
                .flex_1()
                .h(10)
                .child(div().h_full().rounded(3).bg(t.accent).w(Math.max(2, Math.round((400 * (d.cost_usd ?? 0)) / max)))),
            )
            .child(div().w(80).flex_none().child(money(d.cost_usd)))
            .child(div().w(110).flex_none().text_color(t.dim).child(`${((d.total ?? 0) / 1e6).toFixed(1)}M`)),
        ),
      );
      out.push(div().px(10).pt(14).pb(4).text_size(12).font_semibold().child("Last 30 days by model"));
      out.push(this.head(t, [["Model", null], ["Cost", 90], ["Responses", 90], ["Unpriced", 80]]));
      (this.rows.Models ?? []).forEach((m, i) =>
        out.push(
          this.line(t, `model-${i}`, [
            [m.key, null],
            [money(m.cost_usd), 90],
            [m.responses, 90, t.muted],
            [m.unpriced || "", 80, m.unpriced ? t.blocked : t.dim],
          ]),
        ),
      );
      out.push(div().px(10).pt(14).pb(4).text_size(12).font_semibold().child("Plans: this billing cycle at API prices"));
      const plans = this.rows.Plans ?? [];
      if (plans.length) {
        out.push(this.head(t, [["Plan", null], ["Price", 70], ["So far", 90], ["×", 50], ["Projected", 110], ["Last cycle", 110]]));
        const x = (m) => (m == null ? "—" : `${m}×`);
        plans.forEach((p, i) =>
          out.push(
            this.line(t, `plan-${i}`, [
              [`${p.plan} (${p.agents})`, null],
              [money(p.price_usd), 70, t.muted],
              [money(p.cost_usd), 90],
              [x(p.multiple), 50, (p.multiple ?? 0) >= 1 ? t.done : t.muted],
              [`${money(p.projected_usd)} · ${x(p.projected_multiple)}`, 110, t.muted],
              [`${money(p.last_cycle_usd)} · ${x(p.last_multiple)}`, 110, t.muted],
            ]),
          ),
        );
      } else {
        out.push(this.note(t, "No plans set. Add yours: trailboss plans --add \"Claude Max\" --price 200 --agents claude [--renews 15]"));
      }
      out.push(this.note(t, "At API list prices: what this usage would cost per token, not what your plan charges."));
    }

    if (tab === "Quota") {
      out.push(this.head(t, [["Provider", 90], ["Plan", 80], ["Window", 80], ["Used", 60], ["", 160], ["Resets in", 90], ["Pace", 80], ["", null]]));
      (this.rows.Quota ?? []).forEach((q, i) => {
        // A window's bar: filled to what's used, the mark where it's on pace to end up.
        const b = quotaBar(q);
        const bar = div()
          .id(`quota-${i}-bar`)
          .w(160)
          .flex_none()
          .h(8)
          .relative()
          .rounded(3)
          .when(Boolean(q.window), (el) =>
            el
              .bg(t.border)
              .child(div().h_full().rounded(3).bg(b.ahead ? t.blocked : t.accent).w(`${b.used}%`))
              .when(b.pace != null, (el) => el.child(div().absolute().top(-2).h(12).w(2).bg(t.foreground).left(`${b.pace}%`))),
          );
        const rest = this.line(t, `quota-${i}-rest`, [
          [q.resets_in, 90, t.muted],
          [q.pace, 80, b.ahead ? t.blocked : t.muted],
          [q.note, null, t.dim],
        ]).flex_1().min_w(0).px(0).py(0);
        out.push(
          this.line(t, `quota-${i}`, [
            [q.provider, 90],
            [q.plan, 80, t.muted],
            [q.window, 80],
            [q.used, 60],
          ], null, h_flex().flex_1().min_w(0).gap(12).items_center().child(bar).child(rest)),
        );
      });
      out.push(this.note(t, "Pace: where usage ends up by the reset at the rate so far (shown after a quarter of the window)."));
    }

    if (tab === "Stats") {
      const s = (this.rows.Stats ?? [])[0];
      if (s && this.loading.Stats && this.statsAt) {
        const m = Math.round((Date.now() - this.statsAt) / 60000);
        out.push(this.note(t, `Asking GitHub… showing the result from ${m < 1 ? "just now" : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`}`));
      }
      if (s) {
        const ai = Object.entries(s.ai_marked ?? {})
          .map(([k, v]) => `${k} ${v}`)
          .join(", ");
        [
          ["Merged (30 days)", s.merged],
          ["With agent sessions", s.with_agent_sessions],
          ["Agent cost matched to PRs", money(s.cost_usd)],
          ["Per PR with agent work", money(s.cost_per_pr_usd)],
          ["Incl. work on main (est.)", `${money(s.estimated_cost_usd)} · ${money(s.estimated_cost_per_pr_usd)} per PR`],
          ["Median time to merge", s.median_hours_to_merge == null ? "—" : `${s.median_hours_to_merge}h`],
          ["Marked as AI-made", ai],
          ["Open", `${s.open}${s.oldest_open_days != null ? `, oldest ${s.oldest_open_days} days` : ""}`],
        ].forEach(([k, v], i) => out.push(this.line(t, `stat-${i}`, [[k, 200, t.muted], [v, null]])));
        out.push(div().px(10).pt(14).pb(4).text_size(12).font_semibold().child("Pull requests"));
        out.push(this.head(t, [["Merged", 80], ["Cost", 70], ["Est.", 70], ["Sessions", 64], ["PR", 230], ["Title", null]]));
        (this.rows.Prs ?? []).slice(0, 60).forEach((p, i) =>
          out.push(
            this.line(t, `pr-${i}`, [
              [p.merged, 80, t.dim],
              [money(p.cost_usd), 70, p.cost_usd ? t.foreground : t.dim],
              [p.estimated_cost_usd != null && p.estimated_cost_usd !== p.cost_usd ? `est. ${money(p.estimated_cost_usd)}` : "", 70, t.muted],
              [p.agent_sessions || "", 64, t.muted],
              [p.pr, 230, t.muted],
              [p.title, null],
            ]),
          ),
        );
      }
    }
    return out;
  }

  renderOverlay(t) {
    return v_flex()
      .id("root")
      .size_full()
      .bg(t.surface)
      .text_color(t.foreground)
      .child(
        h_flex()
          .px(12)
          .pt(10)
          .pb(8)
          .gap(4)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(image(ICON).w(18).h(18).mr(4))
          .child(div().pr(10).text_size(13).font_semibold().child("Trailboss"))
          .children(
            TABS.map((name) =>
              div()
                .id(`tab-${name}`)
                .cursor_pointer()
                .px(10)
                .py(3)
                .rounded(5)
                .text_size(12)
                .bg(this.tab === name ? t.selected : t.surface)
                .text_color(this.tab === name ? t.foreground : t.muted)
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => this.show(name, cx))
                .child(name),
            ),
          )
          .child(div().flex_1())
          .child(
            div()
              .id("open-insights")
              .cursor_pointer()
              .px(8)
              .py(3)
              .rounded(5)
              .text_size(12)
              .text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => {
                // Closing the dashboard right after it opens Insights strands Insights' first
                // CLI call (it never returns). The status-bar block outlives us, so ask it to open
                // the window, as Alt+Shift+I does; without one, open it here and stay open.
                if (this.inLayout) {
                  run("trailboss.insights");
                  closeOverlay(this.overlay);
                } else openInsights();
              })
              .child("Insights ↗"),
          )
          .child(
              div()
                .id("maximize")
                .cursor_pointer()
                .px(8)
                .text_size(12)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .tooltip(isMaximized("dashboard") ? "Restore" : "Maximize")
                .on_click((_e, cx) => {
                  toggleMaximized("dashboard");
                  cx.notify();
                })
                .child(isMaximized("dashboard") ? "❐" : "□"),
          )
          .child(
            div()
              .id("refresh")
              .cursor_pointer()
              .px(8)
              .text_size(12)
              .text_color(t.dim)
              .hover((s) => s.text_color(t.foreground))
              .on_click((_e, cx) => cx.spawn((cx) => this.load(cx, this.tab)))
              .child(this.loading[this.tab] ? "…" : "↻"),
          )
          .child(
            div()
              .id("close")
              .cursor_pointer()
              .px(8)
              .text_size(12)
              .text_color(t.dim)
              .hover((s) => s.text_color(t.foreground))
              .tooltip("Close (Esc)")
              .on_click(() => closeOverlay(this.overlay))
              .child("✕"),
          ),
      )
      .child(v_flex().id("tb-body").flex_1().min_h(0).p(8).gap(1).overflow_y_scrollbar().children(this.body(t)))
      .when(this.tab === "Live" && Boolean(this.bin) && !this.cli, (el) => el.child(this.sendBar(t)));
  }

  // ---------------------------------------------------------------- the status-bar block

  // The dialog covers the whole Herdr window with no frame; a press beside the box closes it,
  // as one beside a framed dialog does.
  render() {
    const t = theme();
    return div()
      .id("tb-backdrop")
      .size_full()
      .flex()
      .items_center()
      .justify_center()
      .on_mouse_down("left", () => closeOverlay(this.overlay))
      .child(
        this.grip
          .wrap(this.renderOverlay(t), t)
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .overflow_hidden()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()),
      );
  }
}
