# Trailboss for Herdr

**Drive your coding-agent herd.** Watch, recover, run, from inside Herdr.

A [Herdr](https://herdr.dev) mod: Trailboss in the status bar and a dashboard on **Alt+Shift+T**. It's a thin frontend: everything it shows comes from the `trailboss` CLI's `--json` output.

## Install

It needs Herdr 0.1.20 or later: the installer refuses an older one. (Herdr's package manager can't check this, so an older Herdr installing it that way fails to load the mod.)

```sh
git clone https://github.com/trailboss-ai/trailboss-herdr && cd trailboss-herdr
python3 install.py --get-cli              # the Trailboss CLI the mod runs, into ~/.local/bin
python3 install.py                        # --dry-run first to see what it changes
```

The installer:
- runs `herdr-app check` and copies `mods/trailboss/` to `~/.config/herdr-app/mods/`;
- binds **Alt+Shift+T** to the dashboard, **Alt+Shift+I** to the Insights window, **Alt+Shift+C** to the thread pane, **Alt+Shift+F** to Agent changes, **Alt+Shift+N** to the next agent that needs you and **Alt+Shift+U** to mark an agent read or unread, unless a key is already taken (then it tells you; `--update` binds keys a newer mod added);
- adds a 320px block at the right of the current layout's status bar. Herdr's sheet layouts (`main` since Herdr 0.1.20) have no status bar: there the block takes the bottom row under the work area, at its full width, and the row grows from an 8px margin to a 28px bar. If that layout is one of Herdr's own (`main`, …), which Herdr replaces on every start, it's cloned first as `<name>-trailboss` and switched to. A layout of your own is edited in place, after a backup in `~/.config/herdr-app/data/trailboss/backups/`.

`--update` copies a newer mod over an install, keeping (and naming) any file you changed since, unless the new version can't run with it: then your copy goes to `data/trailboss/backups/`. If Herdr's package manager updated the mod since the installer last recorded it, the installer can't tell its changes from yours: it saves the installed mod in `data/trailboss/backups/` and installs over it. `--uninstall` takes the block and the keys out, gives back any panel Trailboss replaced, and removes the mod.

The installer records what it installed in `~/.config/herdr-app/data/trailboss/install.json`: the mod's version (from `mod.json`), a SHA-256 of each file and the keys it bound. `trailboss doctor` checks your files and keys against it. Installed through Herdr's package manager, the dashboard writes it (files only, no keys) the first time you open it, and again the first time you open it after the package manager updates the mod to a new version, from the files as they are then: a file you changed before that counts as installed that way.

**Installed through Herdr's package manager, or no CLI yet:** open the dashboard (`mod.open:trailboss`). It checks the CLI with `trailboss --json version` and, when it's missing or older than the mod needs, shows **Install** / **Update**: that downloads the release for your machine (Linux x86_64 or aarch64) to `~/.local/bin`, after checking its SHA-256. When the status-bar block isn't in the current layout, it offers **Add to layout**, which does what the installer does above. Both run `mods/trailboss/setup_mod.py`, which ships in the mod's folder (`install.py --get-cli` runs the same code), and only when you click.

**Offline:** download the release archive for your machine on another computer and put its `trailboss` binary in `~/.local/bin`.

**Replacing agent-resume-plus:** the installer refuses while it's installed, because both would resume the same terminals after a reboot. Uninstall it first (`python3 <herdr-agent-resume-plus>/scripts/install.py --uninstall`). Trailboss starts tracking from scratch; agent-resume-plus's tracked sessions aren't carried over.

## Replacing insights, session-history, stats and usage-bar

Trailboss does everything those four mods do. To swap them out:

```sh
python3 install.py --update                # the current mod first
python3 install.py --take-over --dry-run   # see what changes
python3 install.py --take-over
```

Their blocks in your layouts become Trailboss views, with the same ids and sizes, so panel buttons keep working: Sessions and Stats in the side panel, quotas in the status bar. Icons other mods borrowed from them (tabs-plus) now point at Trailboss's. The four mods are removed through Herdr's package manager, which keeps them in `data/pkg/removed/`. The layouts and edited mods are backed up in `data/trailboss/backups/`. Insights opens from the dashboard's **Insights ↗** button or **Alt+Shift+I** (which needs the status-bar block in the layout).

## Agent changes

Press **Alt+Shift+F** in a terminal (it needs the status-bar block in the layout), or click **Changes ↗** in the dashboard: on a folder's heading in Live (By folder), on an agent's row in Live (any view), or on a row in Sessions. A window opens on that repository (or folder), on that agent's or that session's own changes when you came from its row:
- **Left:** the agent sessions that changed files in it.
- **Right:** the chosen session's files. Each shows whether it was modified or created, whether it's back as it was, and who changed it since.
- **Click a file** for its before → now diff. **Open** opens it in your desktop's default app; **Copy path** copies its path.
- **Undo file…** or **Undo session…** (each asks first) puts files back as they were before the session, from Claude Code's own backups. It skips files another session changed later, never touches agents' own folders, and keeps what it replaces in Trailboss's undo folder.

Local folders only.

Trailboss doesn't browse or edit files, or stage and commit: Herdr's own Files and Changes panels do that, as do mods such as [herdr-powertools](https://github.com/stefanoginella/herdr-powertools). Up to 0.1, Trailboss had a Files panel, an editor and a Changes panel of its own. `install.py --update` gives your layouts back the panels they replaced. Installed through Herdr's package manager, those blocks show a **Restore the panel it replaced** button that does the same.

## Spaces with folders (opt-in)

```sh
python3 install.py --take-over-spaces    # --give-back-spaces undoes it
```

A layout that already shows another mod's spaces list ([herdr-powertools](https://github.com/stefanoginella/herdr-powertools)' `spaces-sidebar`) is skipped and named, so you never get two; take that block out of the layout first to use Trailboss's.

Your layout's spaces list (a `spaces` block, or in Herdr's sheet layouts the spaces part of the sidebar) becomes Trailboss's: Herdr's own list (worktrees under their repo, branch and ahead/behind, a group per machine, colors, the right-click menu), with folders up to four levels deep.

- **New folder** at the top; right-click a folder for New space here, New folder inside, Edit… (name, color, start folder, rules), Show only this folder, Fold, Move the current space here, its rules (click one to remove it), and Remove folder (its spaces stay).
- **Right-click a space** for Rename, **Always file this project in…**, Close, and More… for Herdr's own menu (worktrees). Always file adds a rule for the project's folder (its repo's checkout, else where the space is) to the folder you pick, takes that rule off any other folder, and lets that space go if you had filed it by hand, so it moves there now. Other spaces you filed by hand stay put.
- **Drag** a space onto a folder to put it there, onto a space to put it beside that one, or onto **Drop here for the top level**. Drag a folder onto another to nest it.
- **Rules** file spaces by themselves: a folder name anywhere in the path (`billing`), a path (`~/code/client-*`, `*` is one folder name), or a machine (`machine:vm-*`). The most specific rule wins; a space you put somewhere by hand stays there.
- A space holding an agent with a reply you haven't seen shows a small accent dot before its status, and so does a folded folder with such a space inside (it needs a CLI that tracks unread replies).
- A folded folder still shows ● when something in it needs you, and how many agents are working. Hover a space's status, or that ●, for why its agents need you ("codex needs you: Run a command").
- Herdr's next / previous space keys follow the list as it shows.

The folders live in `trailboss folders` (`~/.local/share/trailboss/folders.json`), so other frontends see the same ones.

## Thread

Press **Alt+Shift+C** in an agent's terminal (it needs the status-bar block in the layout). A pane opens to its right with only the conversation: each prompt you sent and the reply that came back, newest first, a band per day, and the turn's cost. Press it again to move to the pane.

- **Search** narrows the list to turns with every word, in the prompt or the reply.
- **Click a turn** to read it: the prompt and the reply as formatted Markdown (select text to copy part of it), and the turn's model, tokens, cost, time and tool results.
- **Copy reply**, **Copy prompt**, and **Copy code** for each code block.
- **Quote into the prompt** pastes the reply into the agent's prompt as a `>` quote, with a blank line for your comment. It goes through the clipboard, which it replaces, and never presses Enter.
- **Agent messages:** reports the agent sent into the session itself, such as a background task finishing, are hidden; the button shows them.
- **Tree** in the header shows the session among the sessions forked from it, its subagents and the sessions it started: one line per turn, branches indented under the turn they come from, each session's state on its last turn. Click a turn of this session to open it, or another session's turn to focus its terminal. It needs a Trailboss with `thread --tree`; with an older one the button doesn't show.
- **⑂ Branch from here**, on a turn of this session (in the Tree view, or the opened turn), asks a side question in a fork of the session as of that turn, in a new terminal, leaving the session alone: type the question (two words at least), **Preview** shows what it would run, **Start** runs it. It needs Trailboss 0.7.1 or later, which the mod asks for.
- **↩ Report back**, on the first turn of a fork or a session this one started (in the Tree view), shows what `trailboss report` would queue for the session it came from: where it goes and the whole message. **Send** queues it, and it shows under that session's Live row like any queued message; a refusal (no recorded parent, nothing to report, the parent has ended, already queued) shows in the CLI's words. It needs Trailboss 0.7.2 or later.

It follows the session running in that terminal, including a new one after `/clear`, and reloads as the agent works. It reads `trailboss thread`, which works for every agent Trailboss indexes; thinking and tool output aren't shown.

## What it does

**The block** shows agents running, how many are working or waiting for you, how many have replies you haven't seen (**N unread**), today's cost at API prices, and the Claude 5-hour window with its pace (red when it's on track to run out). A **Resume N** button appears when a terminal has lost its agent. Click the block for the dashboard.

**Alt+Shift+N** goes to the next agent in a Herdr terminal that waits for you or has an unread reply, after the one you're in, round to the first; pressing it again goes on to the next. Going to an unread one marks it seen, as the dashboard does. With none, a toast says so. **Alt+Shift+U** in an agent's terminal marks its session read (`trailboss seen`), or, when it's read, unread again (`trailboss seen --unread`), and a toast says which. Both work from the block's last look (every 15 s, or as it happens with `trailboss serve`), need the status-bar block in the layout, and need a CLI that tracks unread replies for the unread part.

In the background it runs `trailboss events` every 15 s (or follows a running `trailboss serve`, below), and notifies when an agent outside Herdr's own terminals (VS Code, a plain terminal) needs you, and why ("needs you: Run a command"), or finishes a turn of 30 s or more. Like the CLI's own notifications, it says only the kind of request unless `notifications.details` is `true` in Trailboss's config, then the request itself ("Run: npm test"). Herdr notifies about its own terminals itself. It also warns, wherever the agents run, when two are working in the same folder (and shows **⚠ N in one folder** in the block), when an agent has stopped making progress (**⚠ N stuck**), when spending goes over a limit set in Trailboss's config (`alerts`: a session's, a folder's today or everyone's today, "Spending alert: $12.35 > $10 session"), and once per plan window when usage is on pace to run out before it resets ("Claude 5h limit in ~40m at this pace"). Each look also records which session runs in which terminal, and when an agent's terminal is in front and its reply is unread, marks it seen (its dot goes too). When Herdr starts it runs `trailboss resume --auto` (once: not again when you switch layouts), which brings back what a reboot lost (after a Herdr restart alone, use the button). A notification says what came back and what didn't, and why; sessions it couldn't bring back are said once, and again only when that list changes.

**The dashboard** (Alt+Shift+T, or click the block). The **□** button beside ↻ maximizes it to nearly the whole Herdr window, and Insights has a **Maximize** button too. Each window remembers its size. Both buttons need the status-bar block in the layout. Herdr windows can't be resized by dragging. Its tabs:

| Tab | Shows | Click a row to |
|---|---|---|
| Live | every running agent: terminal, status and for how long ("blocked 12m"), cost so far, session; under it why it needs you (else its turn), its model, effort and context ("Opus 5.5 · High · 38% context", the share standing out above 80%), its CPU and memory (dim unless above a full core or 2 GB), and the background shells or jobs it left running (hover for what they run). An agent whose finished turns you haven't seen has an **N unread** badge, and **⑂ N** when sessions started from it have unread replies; going to its terminal from the dashboard marks it seen (`trailboss seen`), and **Mark unread** counts its last reply as unread again. Back after 10 minutes or more, the second line says what it did while you were away ("api while you were away (42m): 3 turns, 6 files, 11 commands, cargo test passed, at prompt", from `trailboss recap`), with the last thing it said, its model, context and cost on hover. These need a CLI that tracks unread replies; with an older one they don't show. A session with a running `trailboss until` loop shows it on its row ("until: round 2 · failing · $0.84"; **paused**, **pausing** or **stopping** once asked, **waiting** for a quota reset), with the check, its folder and how long it has run on hover, and **Pause**, **Resume** or **Stop** (`trailboss until pause|resume|stop`); a loop leaves the row once it ends, and with a CLI without `until ls` nothing shows. A working agent with no progress for a while says **stuck**, or **busy** when its processes are (a long build or test run). Agents that need you (or look stuck) come first, then finished, working and idle ones, pinned agents above them all: a row's **Pin** / **Unpin** runs `trailboss live --pin` / `--unpin` with its terminal (else its session). **Quiet** / **Unquiet** (`live --quiet` / `--unquiet`) marks a background worker whose finished turns and questions don't count as needing you (approvals and errors still do), and **Settle** / **Unsettle** (`live --settle` / `--unsettle`) takes an agent off the Board until it needs you, finishes or starts a turn; the row says **pinned**, **quiet** or **settled**, and with a CLI that has neither, those buttons don't show. An agent over a spending limit from Trailboss's config (`alerts`) says so on its row ("$12.35 > $10 session", its cost in the warning color). **By folder** (default) puts each folder's agents under its heading (⚠ when more than one is working), folders with the most urgent agent first, and indents agents under the agent that started them; **List** shows one row each; **Board** groups them by state as `trailboss live --board` does (needs you, working, done, idle, failed, stopped), sub-agents at work under the agent that started them, then **+N at rest** (at rest for over an hour) and **N settled**, each opening its rows on a click. With a CLI without `live --board`, the Board choice goes away. Lost sessions and a Resume now button | go to its terminal |
| Sessions | recent sessions; type to full-text search every agent's sessions | reopen that session in a new tab, in its folder |
| Usage | cost per day for two weeks; cost per model for 30 days | |
| Quota | plan windows, % used, reset time, pace | |
| Stats | merged PRs, agent cost per PR, time to merge (from GitHub through `gh`) | |

**Sending from Live:** check agents' rows, type a message in the bar at the bottom and click **Send** (`trailboss send --yes`): it's typed only where the agent is idle and in front, and never over a draft in its input. Each row says "checking…" for a moment, then what happened: **sent** (it started a turn), **held** (it holds it until its turn ends), **no reaction**, or **skipped** and why. The results stay until the next send or **Clear**; the checks stay too. **Queue** (`send --queue --yes`) does the same, but an agent mid-turn gets the message once that turn ends. Queued messages show under their agent's row with **Take back** (`trailboss queue rm`). Once typed, what came of one stays under the row for 5 minutes: **sent** dimmed, or **held**, **no reaction** or **unknown** in the warning color, with what the look found on hover; for those three the block also sends one notification, even with the dashboard closed. They're typed only while something looks at the agents: the block does while it runs, as do `trailboss watch` and `trailboss events`. The bar says when nothing is looking.

**Sweep:** a Live row's **Sweep ▸** (on rows that started something, when the CLI says so) opens, under it, the agents and tasks started from that session (`trailboss sweep --parent`): your decisions first, then what's waiting, each with its state, PR and CI, and the first line of what it last said. Click one to go to its terminal. It asks GitHub through `gh`, so it can take a few seconds; Live keeps refreshing meanwhile, and **↻ Refresh** asks again. **↩ Report back** on an agent's row queues its last reply for the session it was started from, and on a task with review notes, those notes for the task's agent (`trailboss task report`): the message first, then **Send**. With a CLI whose sweep says whether a task's notes are for its branch's latest commit, it's offered only then, when the CLI would take it.

## Paid Trailboss features

The mod is free, and stays free. A few of its controls use commands from Trailboss's paid tiers:
- `until` loops on Live rows, with **Pause**, **Resume** and **Stop**;
- **Queue** and queued messages, with **Take back**;
- **⑂ Branch from here** and **↩ Report back**;
- task review notes in Sweep.

They show only when the CLI says it has a paid tier (`trailboss --json version`'s `tier`). With the free CLI they're left out, and everything else works the same.

## With `trailboss serve`

When `trailboss serve` is running (Trailboss 0.7.8 or later), the mod reads from it instead of starting the CLI for every refresh:

- The status-bar block follows the server's event stream instead of running `trailboss events` every 15 s, so a "needs you" shows the moment the server sees it. If the connection drops, the block reconnects and picks up the events it missed.
- The views' reads (Live, Sessions, Usage, Quota, Stats, Insights, Thread, recaps) ask the server. The answers are the same JSON the CLI prints, so nothing looks different.
- Everything else runs the CLI as before, including every action: pin, settle, quiet, send, queue, resume, `until` steering, branch and report.

The mod reads the server's token from `serve-token` in Trailboss's data folder (`~/.local/share/trailboss/`, `$XDG_DATA_HOME/trailboss/` or `~/Library/Application Support/trailboss/`). The token only goes in the `Authorization` header of its requests. It never appears in the mod's errors or anywhere on screen. The mod connects only to `127.0.0.1`, on port 7420. If you started the server with another `--port`, add `"trailboss.serve.port": <port>` to `~/.config/herdr-app/shared.json` while Herdr is closed, or `"trailboss.serve.port": false` to never use a server.

When no server answers, the token is wrong, the server is older than 0.7.8 or a request fails, the mod runs the CLI exactly as it does without a server, and tries the server again later. While the block follows it, the server does at each look what `trailboss events` does when the block runs it, such as typing messages queued with `send --queue`, so nothing changes there either.

## Notes

- The block has to stay in your layout: it's what keeps tracking sessions and resumes them after a reboot.
- `trailboss` is looked for on PATH, then in `~/.cargo/bin` and `~/.local/bin` (apps started from a desktop launcher often miss those on PATH).
- The mod states the oldest CLI it works with (`NEEDS` in `mods/trailboss/cli.js`); the status block says when the one it found is older, with an **Install** / **Update** button. Nothing is downloaded unless you click.
- Quota checks call Anthropic's and OpenAI's usage endpoints every 5 minutes; Stats asks GitHub only when you open that tab.

## Issues and contributing

Report problems with the mod (its views, the installer, keys, layouts) in [this repository's issues](https://github.com/trailboss-ai/trailboss-herdr/issues), and problems with the CLI or what it outputs in [trailboss-ai/trailboss](https://github.com/trailboss-ai/trailboss/issues). Not sure which? Open it here. Pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). The mod only uses the CLI's `--json` output, as described in [trailboss-specification](https://github.com/trailboss-ai/trailboss-specification).

## License

MIT ([LICENSE](LICENSE)). Parts come from other MIT-licensed mods: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
