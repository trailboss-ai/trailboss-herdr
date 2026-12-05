import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { theme, closeOverlay } from "herdr";
import { setupStep } from "../lib.js";

// What a layout block or pane of a view this mod no longer has (files, changes, editor,
// files-menu) shows: where the feature went, and a button that gives the layout back the
// panel it replaced (setup_mod.py restore-panels; install.py --update does it too).
export class Moved {
  init(p, cx) {
    this.p = p;
    this.result = null;
  }

  async restore(cx) {
    this.result = "Restoring…";
    cx.notify();
    this.result = (await setupStep("restore-panels")).message;
    cx.notify();
  }

  render() {
    const t = theme();
    if (this.p.view === "files-menu") closeOverlay(this.p.overlay);
    const panel = this.p.view !== "editor";
    return v_flex()
      .id("moved")
      .size_full()
      .p(12)
      .gap(8)
      .bg(t.surface)
      .text_color(t.foreground)
      .text_size(12)
      .child(
        div().child(
          `Trailboss no longer has its own ${this.p.view === "changes" ? "Changes panel" : panel ? "Files panel" : "editor"}. ` +
            "What agents changed is in Agent changes (Alt+Shift+F, or Changes ↗ on a folder in the dashboard's Live tab).",
        ),
      )
      .when(panel, (el) =>
        el.child(
          div()
            .id("restore")
            .cursor_pointer()
            .px(8)
            .py(3)
            .rounded(4)
            .bg(t.raised)
            .hover((s) => s.opacity(0.85))
            .on_click((_e, cx) => cx.spawn((cx) => this.restore(cx)))
            .child("Restore the panel it replaced"),
        ),
      )
      .when(Boolean(this.result), (el) => el.child(div().text_color(t.dim).child(this.result)));
  }
}
