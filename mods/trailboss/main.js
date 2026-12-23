import { View } from "gpui-kit";
import { props, nextCommand, shared } from "herdr";
import { Block } from "./fleet/block.js";
import { Dashboard } from "./fleet/dashboard.js";
import { QuotaStrip, QuotaDetail, QuotaPicker } from "./usage/quota.js";
import { Sessions, SessionAgents } from "./fleet/sessions.js";
import { Stats } from "./usage/stats.js";
import { Insights, openInsights } from "./usage/insights.js";
import { Review, openAsked } from "./fleet/review.js";
import { Moved } from "./fleet/moved.js";
import { FolderSpaces, FolderMenu, FolderEdit } from "./spaces/folders.js";
import { Thread, openThread } from "./fleet/thread.js";

// Trailboss in Herdr: a thin frontend over the `trailboss` CLI's --json output. One mod,
// several views, picked by the `view` prop a layout block or overlay passes:
//
//   (none)          the status-bar block: agents, today's cost, Claude's 5-hour pace;
//                   keeps sessions tracked and resumes them after a reboot
//   (none, overlay) the dashboard (mod.open:trailboss, Alt+Shift+T)
//   quota           the plan-quota strip for the status bar (replaces usage-bar)
//   sessions        the session list for the side panel (replaces session-history)
//   stats           delivery stats for the side panel (replaces stats)
//   insights        usage insights, as a window (replaces insights; Alt+Shift+I opens it)
//   review          agent changes: review and undo what each session changed in a
//                   repository (a window; Alt+Shift+F, or Changes ↗ on a Live folder)
//   files, changes, editor, files-menu: gone since 0.2.0; a notice, and a button that
//                   gives the layout back the panel they replaced
//   spaces          Herdr's spaces list with folders (replaces spaces)
//   thread          an agent terminal's conversation, beside it (Alt+Shift+C opens it)
//   quota-detail, quota-picker, session-agents, folder-menu, folder-edit: their popups

const VIEWS = {
  quota: QuotaStrip,
  "quota-detail": QuotaDetail,
  "quota-picker": QuotaPicker,
  sessions: Sessions,
  "session-agents": SessionAgents,
  stats: Stats,
  insights: Insights,
  files: Moved,
  "files-menu": Moved,
  editor: Moved,
  changes: Moved,
  review: Review,
  spaces: FolderSpaces,
  "folder-menu": FolderMenu,
  "folder-edit": FolderEdit,
  thread: Thread,
};

export default class Trailboss extends View {
  init(_props, cx) {
    const p = props() ?? {};
    const Kind = VIEWS[p.view] ?? (p.overlay ? Dashboard : Block);
    this.view = new Kind();
    this.view.init(p, cx);
    // mod.open can't pass props, so Alt+Shift+I sends "trailboss.insights" (Alt+Shift+C
    // "trailboss.thread", Alt+Shift+F "trailboss.review", Alt+Shift+N "trailboss.next",
    // Alt+Shift+U "trailboss.seen") instead. Every shown
    // copy gets it; only the status-bar block (always shown) acts, so it opens once.
    // ponytail: no block in the layout means no key; the dashboard button still works.
    if (Kind === Block) {
      cx.spawn(async (cx) => {
        for (;;) {
          const c = await nextCommand();
          if (c === "insights") openInsights();
          else if (c === "dashboard") this.view.openDashboard(shared("trailboss.dashboard.tab") ?? "Live");
          else if (c === "thread") openThread();
          else if (c === "review") openAsked();
          else if (c === "next") this.view.jumpNext();
          else if (c === "seen") cx.spawn((cx) => this.view.toggleSeen(cx));
        }
      });
    }
  }

  render(cx) {
    return this.view.render(cx);
  }
}
