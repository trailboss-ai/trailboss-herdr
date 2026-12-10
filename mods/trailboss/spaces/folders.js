// The spaces sidebar with folders (#46): Herdr's own spaces list (base.js, unchanged) plus
// folders up to four deep. Spaces go in a folder by hand (drag one onto it) or by its rules;
// `trailboss folders` keeps the tree and decides where each space goes, so every frontend
// agrees. Herdr's order follows the list, so its next / previous space keys go down it.
//
// Herdr's spaces mod is Apache-2.0 (LICENSE-APACHE here); `ordered`, `render`, `where`,
// `place`, `narrow`, `keepColors` and `spaceRow` below follow base.js. Everything else is Trailboss's.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, machines, run, theme, shared, setShared, openOverlay, closeOverlay, notify, focused, layout, home } from "herdr";
import Spaces from "./base.js";
import { tb, short, err } from "../lib.js";
import { layoutTree, spaceOrder, canMoveInto, reorder, needsTip, hasUnread, projectRule, withoutRule, fileProjectArgs } from "./tree.js";
import { NEEDS_KEY } from "../fleet/live.js";
import { UNREAD_KEY } from "../fleet/unread.js";

export const STATE = "trailboss.folders"; // the last `trailboss --json folders`, for every view
export const FOCUS = "trailboss.focus"; // a folder id shown alone, or null
const PENDING = "trailboss.folders.pending"; // {folder, before, at}: file the next new space there
const INDENT = 14;
const NEW_SPACE_WAIT = 15000; // how long a space made from a folder's + is waited for
// Herdr's avatar colors (base.js's MARK, which it doesn't export).
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const COLORS = ["ansi1", "ansi2", "ansi3", "ansi4", "ansi5", "ansi6"];

// From base.js: where a space is now (its first terminal's folder, else where it was made).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);

const statusMark = (st, t) =>
  st === "working" ? svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900)
  : st === "idle" ? div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim)
  : st ? div().size(7).mx(3).flex_none().rounded(4).bg(t[st] ?? t.dim)
  : div().size(7).mx(3).flex_none();

// An accent dot where an agent has a reply you haven't read (from the status-bar block's look).
const unreadDot = (id, t) => div().id(`unread-${id}`).size(6).flex_none().rounded(3).bg(t.accent).tooltip("Unread reply");

// The status mark, with why its agents need you on hover (from the status-bar block's look).
const markWithTip = (id, st, t, tip) =>
  tip ? div().id(`mark-${id}`).flex_none().tooltip(tip).child(statusMark(st, t)) : statusMark(st, t);

// Runs a `trailboss folders` action; every view sees the new tree through shared state.
export async function folders(args = []) {
  const state = await tb(["folders", ...args]);
  setShared(STATE, state);
  return state;
}

export class FolderSpaces extends Spaces {
  init(props, cx) {
    super.init(props, cx);
    this.placed = {}; // space id -> folder id (null: top level), from `folders place`
    this.placeKey = null;
    this.placing = false;
    // A drag: {kind: "space" | "folder", id, moved}. Herdr's row keeps its own (pressed,
    // over) to reorder spaces; this one files them and moves folders.
    this.dnd = null;
    this.dndOver = null; // what the pointer is over while dragging: "folder:f1", "top", "space:…"
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        await folders();
      } catch (e) {
        this.error = err(e);
      }
      cx.notify();
    });
  }

  // Herdr's look for new spaces, plus: place spaces whenever where they are changes, and
  // file a space made from a folder's + in that folder.
  checkNew(cx) {
    super.checkNew(cx);
    const ps = panes();
    const sp = spaces();
    const input = sp.map((s) => ({ id: s.id, cwd: place(s, ps) || null, machine: s.machine ?? null }));
    const key = JSON.stringify([input, shared(STATE)]);
    if (key !== this.placeKey && !this.placing) {
      this.placing = true;
      cx.spawn(async (cx) => {
        try {
          const rows = await tb(["folders", "place", "--spaces", JSON.stringify(input)]);
          this.placed = Object.fromEntries(rows.map((r) => [r.id, r.folder]));
          this.placeKey = key;
        } catch (e) {
          this.error = err(e);
          this.placeKey = key; // don't retry every 250 ms; the next change does
        }
        this.placing = false;
        cx.notify();
      });
    }
    const pending = shared(PENDING);
    if (pending) {
      const before = new Set(pending.before);
      const made = sp.find((s) => !before.has(s.id));
      if (made || Date.now() - pending.at > NEW_SPACE_WAIT) setShared(PENDING, null);
      if (made) cx.spawn(async () => folders(["file", made.id, pending.folder]).catch(() => {}));
    }
  }

  // From base.js, with one change: the target order is the sidebar's, folders first.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placedRepos = new Set();
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placedRepos.has(r.g.repo)) continue;
      placedRepos.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    const sorted = spaceOrder(out, shared(STATE), this.placed);
    const order = sp.map((w) => w.id);
    const target = sorted.map((r) => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < sorted.length; i++) {
        const from = order.indexOf(sorted[i].w.id);
        if (from === i) continue;
        run("space.move", { id: sorted[i].w.id, index: i + 1 });
        moved.add(sorted[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    const shown = sorted.filter((r) => this.shown.has(r.w.id));
    return this.only ? shown.filter((r) => this.only.has(r.w.id)) : shown;
  }

  // Folders first, then Herdr's own grouping for the spaces in none.
  grouped(t, collapsed) {
    const state = shared(STATE);
    if (collapsed || !state?.folders?.length) return super.grouped(t, collapsed);
    const focus = shared(FOCUS) ?? null;
    const { items, rest } = layoutTree(this.ordered(), state, this.placed, focus);
    const out = items.map((x) => (x.kind === "folder" ? this.folderRow(x, t) : this.filedRow(x, t)));
    if (this.dnd?.moved) out.push(this.topDrop(t));
    if (focus) return out;
    this.only = new Set(rest.map((r) => r.w.id));
    try {
      return [...out, ...(rest.length ? super.grouped(t, collapsed) : [])];
    } finally {
      this.only = null;
    }
  }

  // Every space's row, in a folder or not: Herdr's, made draggable into folders. Dropped on
  // another space, it goes in that space's folder (and Herdr puts it beside that space).
  row(r, t) {
    const inner = this.spaceRow(r, t);
    if (!shared(STATE)?.folders?.length) return inner;
    const id = r.w.id;
    return div()
      .id(`dnd-${id}`)
      .on_mouse_down("left", () => (this.dnd = { kind: "space", id, moved: false }))
      .on_mouse_move((_e, cx) => this.dragOver(cx, `space:${id}`))
      .on_mouse_up("left", (_e, cx) => this.drop(cx, this.placed[id] ?? null))
      .child(inner);
  }

  // base.js's row, plus the space's agent status at the end, drawn as the agents list draws
  // it: working spins, blocked and done a dot in their color, idle a ring, none an empty slot
  // so the marks stay in one column.
  spaceRow({ w, i, g, tree }, t) {
    const on = w.active;
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex((s) => s.id === this.pressed);
    const color = (shared("space.colors") ?? {})[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(tree ? 28 : 30)
      .flex_none()
      .justify_center()
      .rounded(8)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, (line) => line.bottom(0))
          .when(fromIndex > i, (line) => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find((s) => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex((s) => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), (el) => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).text_color(t.dim)))
          .when(!tree, (el) => el.child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child([...w.name][0]?.toUpperCase() ?? "?")))
          .child(div().flex_shrink(0).max_w(150).truncate().text_color(t.foreground).child(w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())
          .when(this.unread([w]), (el) => el.child(unreadDot(w.id, t)))
          .child(markWithTip(w.id, w.status, t, this.needsTip([w]))),
      );
  }

  // Why these spaces' agents need you, for a tooltip; panes are read only when one does.
  needsTip(list, named = false) {
    const needs = shared(NEEDS_KEY);
    return needs && Object.keys(needs).length ? needsTip(list, this.framePanes(), needs, named) : null;
  }

  // Whether these spaces hold an agent with an unread reply.
  unread(list) {
    const u = shared(UNREAD_KEY);
    return Boolean(u?.length) && hasUnread(list, this.framePanes(), u);
  }

  // panes() copies every pane, so a draw reads it once, not once per row: with many spaces, a read
  // per row made the list too slow to draw.
  framePanes() {
    return (this.drawPanes ??= panes());
  }

  filedRow(x, t) {
    return div().id(`filed-${x.row.w.id}`).pl(x.depth * INDENT).child(this.row(x.row, t));
  }

  // The pointer moved over `key` while the button is down: once it leaves where the drag
  // started, it's a drag (not a click), and the targets show.
  dragOver(cx, key) {
    const d = this.dnd;
    if (!d) return;
    const changed = this.dndOver !== key || (!d.moved && key !== `${d.kind}:${d.id}`);
    if (key !== `${d.kind}:${d.id}`) d.moved = true;
    this.dndOver = key;
    if (changed) cx.notify();
  }

  // Released over a folder (`folder` its id), a space (that space's folder) or the top (null).
  drop(cx, folder) {
    const d = this.dnd;
    this.dnd = this.dndOver = null;
    if (!d?.moved) return cx.notify();
    if (d.kind === "space" && (this.placed[d.id] ?? null) !== folder) {
      cx.spawn(async (cx) => {
        await this.act(folder ? ["file", d.id, folder] : ["file", d.id, "--top"]);
        cx.notify();
      });
    } else if (d.kind === "folder" && d.id !== folder) {
      if (!canMoveInto(shared(STATE), d.id, folder)) {
        notify({ title: "Folders go at most 4 levels deep, and not inside themselves", level: "warning", timeout: 4000 });
      } else {
        cx.spawn(async (cx) => {
          await this.act(folder ? ["move", d.id, "--into", folder] : ["move", d.id, "--top"]);
          cx.notify();
        });
      }
    }
    cx.notify();
  }

  async act(args) {
    try {
      await folders(args);
      this.error = null;
    } catch (e) {
      this.error = err(e);
    }
  }

  // With folders, a space's right-click menu is the folder menu's space view: always file its
  // project in a folder, then Herdr's own menu one click on. Without, Herdr's.
  menu(w) {
    if (!shared(STATE)?.folders?.length) return super.menu(w);
    const ps = panes();
    const g = this.git[where(w, ps)];
    const rule = projectRule(place(w, ps), g ? JSON.parse(g.repo)[1] : null, w.machine ? null : home());
    openOverlay({ mod: "trailboss", kind: "popup", width: 230, height: 34 + ITEMS * 27, props: { view: "folder-menu", space: w.id, rule } });
  }

  // Can what's being dragged go into folder `id`?
  accepts(id) {
    const d = this.dnd;
    if (!d?.moved) return false;
    if (d.kind === "space") return (this.placed[d.id] ?? null) !== id;
    return d.id !== id && canMoveInto(shared(STATE), d.id, id);
  }

  folderRow({ folder: f, depth, count, working, needs, status, spaces: inside }, t) {
    const fill = MARK[f.color] ?? t.dim;
    let why;
    const tip = () => (why ??= this.needsTip(inside, true));
    const target = this.dndOver === `folder:${f.id}` && this.accepts(f.id);
    return h_flex()
      .id(`folder-${f.id}`)
      .h(26)
      .flex_none()
      .pl(8 + depth * INDENT)
      .pr(6)
      .gap(7)
      .items_center()
      .rounded(7)
      .text_size(12.5)
      .cursor_pointer()
      .border_1()
      .border_color(target ? t.accent : t.chrome)
      .when(target, (el) => el.bg(t.selected))
      .when(!target, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.dnd?.moved && this.dnd.kind === "folder" && this.dnd.id === f.id, (el) => el.opacity(0.5))
      .on_mouse_down("left", () => (this.dnd = { kind: "folder", id: f.id, moved: false }))
      .on_mouse_move((_e, cx) => this.dragOver(cx, `folder:${f.id}`))
      .on_mouse_up("left", (_e, cx) => {
        const d = this.dnd;
        if (d?.kind === "folder" && d.id === f.id && !d.moved) {
          // A click: fold or unfold.
          this.dnd = this.dndOver = null;
          cx.spawn(async (cx) => {
            await this.act(["edit", f.id, f.folded ? "--unfold" : "--fold"]);
            cx.notify();
          });
        } else this.drop(cx, f.id);
      })
      .on_mouse_down("right", () => openFolderMenu(f.id))
      .child(svg(`mods/workspace-chrome/chevron-${f.folded ? "right" : "down"}.svg`).size(11).flex_none().text_color(t.dim))
      .child(div().size(10).rounded(3).flex_none().bg(fill))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(f.name))
      .when(working > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.working).child(`${working} working`)))
      .when(f.folded && this.unread(inside), (el) => el.child(unreadDot(`f-${f.id}`, t)))
      // Folded, its spaces' most urgent status, marked as on their rows.
      .when(f.folded && Boolean(status), (el) => el.child(markWithTip(`f-${f.id}`, status, t, tip())))
      .when(!f.folded && needs, (el) =>
        el.child(div().id(`needs-${f.id}`).flex_none().text_color(t.blocked).when(Boolean(tip()), (d) => d.tooltip(tip())).child("●")),
      )
      .child(div().flex_none().text_size(11).text_color(t.dim).child(String(count)))
      .child(
        div()
          .id(`folder-new-${f.id}`)
          .flex_none()
          .px(4)
          .rounded(4)
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("New space here")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            newSpaceIn(f);
          })
          .child("+"),
      );
  }

  topDrop(t) {
    const over = this.dndOver === "top";
    return div()
      .id("folder-top")
      .h(26)
      .flex_none()
      .px(8)
      .rounded(7)
      .flex()
      .items_center()
      .text_size(11.5)
      .text_color(over ? t.foreground : t.dim)
      .border_1()
      .border_color(over ? t.accent : t.border)
      .when(over, (el) => el.bg(t.selected))
      .on_mouse_move((_e, cx) => this.dragOver(cx, "top"))
      .on_mouse_up("left", (_e, cx) => this.drop(cx, null))
      .child(this.dnd?.kind === "folder" ? "Drop here to move it to the top" : "Drop here to take it out of its folder");
  }

  // From base.js's render, with New folder beside New space, and the focused folder's name
  // (with a way back) in place of "Spaces".
  render() {
    this.drawPanes = null;
    const t = theme();
    const collapsed = narrow();
    keepColors();
    const focus = shared(FOCUS) ?? null;
    const focused = focus && shared(STATE)?.folders?.find((f) => f.id === focus);
    const button = (id, icon, tip, onClick) =>
      div()
        .id(id)
        .size(26)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(6)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(tip)
        .on_click(onClick)
        .child(svg(`mods/workspace-chrome/${icon}.svg`).size(14));
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .child(
        h_flex()
          .h(31)
          .pl(16)
          .pr(10)
          .gap(2)
          .items_center()
          .text_size(11.5)
          .text_color(t.dim)
          .when(!collapsed && !focused, (el) => el.child(div().flex_1().child("Spaces")))
          .when(!collapsed && Boolean(focused), (el) =>
            el.child(
              h_flex()
                .id("focus-back")
                .flex_1()
                .min_w(0)
                .gap(6)
                .cursor_pointer()
                .hover((s) => s.text_color(t.foreground))
                .tooltip("Show all spaces")
                .on_click(() => setShared(FOCUS, null))
                .child(div().flex_none().child("←"))
                .child(div().min_w(0).truncate().text_color(t.foreground).child(focused.name)),
            ),
          )
          .when(collapsed, (el) => el.child(div().flex_1()))
          .when(!collapsed, (el) => el.child(button("folder-add", "folder-plus", "New folder", () => openFolderMenu(null, "new"))))
          .child(button("space-new", "plus", "New space", () => run("space.new"))),
      )
      .when(Boolean(this.error), (el) => el.child(div().px(16).pb(4).text_size(11).text_color(t.blocked).child(short(this.error, 120))))
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .px(8)
          .pb(14)
          .overflow_y_scrollbar()
          .mode("always")
          .on_mouse_up("left", (_e, cx) => {
            this.pressed = null;
            cx.notify();
          })
          .children(this.grouped(t, collapsed)),
      )
      // Released anywhere else: no drop. Later than the rows' own handlers, which drop.
      .on_mouse_up("left", (_e, cx) =>
        cx.spawn(async (cx) => {
          if (!this.dnd) return;
          this.dnd = this.dndOver = null;
          cx.notify();
        }),
      );
  }
}

// From base.js: the sidebar's rail goes by its width.
function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// From base.js: every space keeps a color, new ones get the least used.
function keepColors() {
  const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
  const sp = spaces();
  const ids = new Set(sp.map((p) => p.id));
  const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
  let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
  for (const p of sp) {
    if (kept[p.id] || p.name === "~") continue;
    const uses = (c) => Object.values(kept).filter((v) => v === c).length;
    kept[p.id] = palette.reduce((best, c) => (uses(c) < uses(best) ? c : best));
    changed = true;
  }
  if (changed) setShared("space.colors", kept);
}

// ---------------------------------------------------------------- the folder menu

const ITEMS = 10;
function openFolderMenu(id, mode = null) {
  const rules = shared(STATE)?.folders?.find((f) => f.id === id)?.rules?.length ?? 0;
  openOverlay({
    mod: "trailboss",
    props: { view: "folder-menu", id, mode },
    kind: "popup",
    width: 230,
    height: mode ? 110 : 34 + (ITEMS + (rules && rules + 1)) * 27,
  });
}

function openFolderEdit(id) {
  openOverlay({ mod: "trailboss", props: { view: "folder-edit", id }, kind: "dialog", width: 420, height: 330 });
}

export class FolderMenu {
  init(p) {
    this.p = p;
    this.overlay = p.overlay;
    this.error = null;
    this.confirm = false;
    this.input = null;
    this.pick = false; // a space's menu: choosing the folder for its project
    if (p.mode === "new") this.ask(null);
  }

  close() {
    closeOverlay(this.overlay);
  }

  ask(parent, cx) {
    const state = InputState.new({ placeholder: "folder name" });
    state.on("submit", (_e, cx) => cx.spawn((cx) => this.add(cx, parent, state.value().trim())));
    this.input = state;
    state.focus();
    cx?.notify();
  }

  // Runs `folders` actions in turn, then closes.
  async run(cx, ...actions) {
    try {
      for (const args of actions) await folders(args);
      this.close();
    } catch (e) {
      this.error = err(e);
      cx.notify();
    }
  }

  async add(cx, parent, name) {
    if (!name) return this.close();
    await this.run(cx, ["add", name, ...(parent ? ["--parent", parent] : [])]);
  }

  item(t, id, label, onClick, danger) {
    return div()
      .id(id)
      .px(10)
      .py(4)
      .rounded(4)
      .text_size(12.5)
      .cursor_pointer()
      .text_color(danger ? t.blocked : t.foreground)
      .hover((s) => s.bg(t.hover))
      .on_click(onClick)
      .child(label);
  }

  // A space's menu (props `space`, and `rule`: its project's folder as a rule, or null).
  // Filing the project there adds the rule and, if the space was filed by hand, lets it go,
  // since a hand-filing wins over rules; other spaces filed by hand stay put.
  spaceItems(t, state, space) {
    const rule = this.p.rule;
    if (this.pick) {
      return [
        div().px(10).pb(2).text_size(10.5).text_color(t.dim).truncate().child(`Spaces in ${rule} go to:`),
        v_flex()
          .id("pick")
          .max_h(ITEMS * 27)
          .overflow_y_scrollbar()
          .children(
            state.folders.map((f) =>
              this.item(t, `pick-${f.id}`, h_flex().pl((f.depth - 1) * INDENT).gap(6).child(div().flex_1().min_w(0).truncate().child(f.name)).when(f.rules.includes(rule), (el) => el.child(div().flex_none().text_color(t.dim).child("✓"))), (_e, cx) =>
                cx.spawn((cx) => this.run(cx, ...fileProjectArgs(state, f.id, rule, space.id))),
              ),
            ),
          ),
      ];
    }
    const herdrMenu = () => {
      this.close();
      openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: space.id } } });
    };
    return [
      this.item(t, "rename", "Rename", () => (this.close(), run("space.rename", { id: space.id }))),
      ...(rule
        ? [this.item(t, "always", "Always file this project in…", (_e, cx) => {
            this.pick = true;
            cx.notify();
          })]
        : []),
      this.item(t, "close", "Close", () => (this.close(), run("space.close", { id: space.id }))),
      this.item(t, "herdr", "More…", herdrMenu),
    ];
  }

  render() {
    const t = theme();
    const state = shared(STATE);
    const f = state?.folders?.find((x) => x.id === this.p.id);
    const space = this.p.space && spaces().find((s) => s.id === this.p.space);
    const items = [];
    if (this.input) {
      items.push(
        div().px(6).py(4).child(Input.new(this.input).h(26).px(6).rounded(4).border_1().border_color(t.accent).bg(t.background).text_size(12)),
        div().px(10).text_size(10.5).text_color(t.dim).child("Enter to make it, Esc to cancel"),
      );
    } else if (f) {
      const focused = shared(FOCUS) === f.id;
      const current = focusedSpace();
      items.push(
        this.item(t, "new-space", "New space here", () => (newSpaceIn(f), this.close())),
        this.item(t, "new-sub", "New folder inside…", (_e, cx) => {
          if (!canMoveInto({ folders: [...state.folders, { id: "_", parent: f.id }] }, "_", f.id)) {
            this.error = "Folders go at most 4 levels deep.";
            return cx.notify();
          }
          this.ask(f.id, cx);
        }),
        this.item(t, "edit", "Edit…", () => (openFolderEdit(f.id), this.close())),
        this.item(t, "focus", focused ? "Show all spaces" : "Show only this folder", () => (setShared(FOCUS, focused ? null : f.id), this.close())),
        this.item(t, "fold", f.folded ? "Unfold" : "Fold", (_e, cx) => cx.spawn((cx) => this.run(cx, ["edit", f.id, f.folded ? "--unfold" : "--fold"]))),
      );
      const up = reorder(state, f, -1);
      const down = reorder(state, f, 1);
      if (up) items.push(this.item(t, "move-up", "Move up", (_e, cx) => cx.spawn((cx) => this.run(cx, up))));
      if (down) items.push(this.item(t, "move-down", "Move down", (_e, cx) => cx.spawn((cx) => this.run(cx, down))));
      if (current) items.push(this.item(t, "file-current", `Move ${short(current.name, 16)} here`, (_e, cx) => cx.spawn((cx) => this.run(cx, ["file", current.id, f.id]))));
      // Its rules, each removable with a click (Edit… changes them all).
      if (f.rules.length) items.push(div().px(10).pt(3).text_size(10.5).text_color(t.dim).child("Rules: click one to remove it"));
      f.rules.forEach((r, i) =>
        items.push(this.item(t, `rule-${i}`, h_flex().gap(6).child(div().flex_1().min_w(0).truncate().child(r)).child(div().flex_none().text_color(t.dim).child("✕")), (_e, cx) => cx.spawn((cx) => this.run(cx, withoutRule(f, r))))),
      );
      items.push(
        this.confirm
          ? this.item(t, "remove-yes", `Remove ${short(f.name, 16)}? Spaces stay`, (_e, cx) => cx.spawn((cx) => this.run(cx, ["remove", f.id])), true)
          : this.item(t, "remove", "Remove folder", (_e, cx) => {
              this.confirm = true;
              cx.notify();
            }, true),
      );
    } else if (space) items.push(...this.spaceItems(t, state, space));
    const title = f ? f.name : space ? space.name : "New folder";
    return v_flex()
      .id("root")
      .size_full()
      .p(4)
      .gap(1)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(div().px(10).py(3).truncate().text_size(10.5).text_color(t.dim).child(title))
      .children(items)
      .when(Boolean(this.error), (el) => el.child(div().px(10).py(3).text_size(11).text_color(t.blocked).child(short(this.error, 120))));
  }
}

// The space in front, if any.
function focusedSpace() {
  const id = focused()?.space;
  return id ? spaces().find((s) => s.id === id) ?? null : null;
}

// A new space, started in the folder's start folder; the sidebar files it there when it appears.
function newSpaceIn(f) {
  setShared(PENDING, { folder: f.id, before: spaces().map((s) => s.id), at: Date.now() });
  run("space.new", f.start ? { folder: f.start } : {});
}

// ---------------------------------------------------------------- editing a folder

export class FolderEdit {
  init(p) {
    this.p = p;
    this.overlay = p.overlay;
    this.error = null;
    const f = shared(STATE)?.folders?.find((x) => x.id === p.id);
    this.color = f?.color ?? null;
    this.name = InputState.new({ placeholder: "Name", value: f?.name ?? "" });
    this.start = InputState.new({ placeholder: "~/code/acme (where new spaces start)", value: f?.start ?? "" });
    this.rules = InputState.new({ placeholder: "billing, ~/code/client-*, machine:vm-*", value: (f?.rules ?? []).join(", ") });
    for (const s of [this.name, this.start, this.rules]) s.on("submit", (_e, cx) => cx.spawn((cx) => this.save(cx)));
    this.name.focus();
  }

  async save(cx) {
    const rules = this.rules.value().split(",").map((r) => r.trim()).filter(Boolean);
    const args = ["edit", this.p.id, "--name", this.name.value(), "--start", this.start.value().trim(), "--color", this.color ?? "", "--no-rules"];
    for (const r of rules) args.push("--rule", r);
    try {
      await folders(args);
      closeOverlay(this.overlay);
    } catch (e) {
      this.error = err(e);
      cx.notify();
    }
  }

  field(t, label, state, hint) {
    return v_flex()
      .gap(3)
      .child(div().text_size(11.5).text_color(t.dim).child(label))
      .child(Input.new(state).h(28).px(8).rounded(5).border_1().border_color(t.border).bg(t.background).text_size(12.5))
      .when(Boolean(hint), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(hint)));
  }

  render() {
    const t = theme();
    return v_flex()
      .id("root")
      .size_full()
      .p(14)
      .gap(10)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(div().text_size(13).font_semibold().child("Edit folder"))
      .child(this.field(t, "Name", this.name))
      .child(
        v_flex()
          .gap(3)
          .child(div().text_size(11.5).text_color(t.dim).child("Color"))
          .child(
            h_flex()
              .gap(6)
              .children(
                [null, ...COLORS].map((c) =>
                  div()
                    .id(`color-${c ?? "none"}`)
                    .size(18)
                    .rounded(5)
                    .cursor_pointer()
                    .bg(c ? MARK[c] : t.surface)
                    .border_2()
                    .border_color(this.color === c ? t.foreground : t.border)
                    .on_click((_e, cx) => {
                      this.color = c;
                      cx.notify();
                    }),
                ),
              ),
          ),
      )
      .child(this.field(t, "Start folder", this.start))
      .child(this.field(t, "Rules", this.rules, "A folder name anywhere in the path, a path (* is one folder name), or machine:name. Spaces you file by hand stay put."))
      .when(Boolean(this.error), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(short(this.error, 160))))
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(div().id("cancel").px(10).py(4).rounded(5).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => closeOverlay(this.overlay)).child("Cancel"))
          .child(
            div()
              .id("save")
              .px(10)
              .py(4)
              .rounded(5)
              .cursor_pointer()
              .bg(t.accent)
              .text_color(t.accent_foreground)
              .on_click((_e, cx) => cx.spawn((cx) => this.save(cx)))
              .child("Save"),
          ),
      );
  }
}
