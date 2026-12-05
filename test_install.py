"""Checks for install.py's record of what it installed: python3 test_install.py

Runs the installer against a temporary HERDR_APP_HOME, with stand-ins for herdr-app and the
trailboss CLI on PATH.
"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SRC = HERE / "mods" / "trailboss"


def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


with tempfile.TemporaryDirectory() as tmp:
    tmp = Path(tmp)
    home, bin_ = tmp / "herdr-app", tmp / "bin"
    bin_.mkdir()
    for name in ("herdr-app", "trailboss"):
        (bin_ / name).write_text("#!/bin/sh\nexit 0\n")
        (bin_ / name).chmod(0o755)
    (home / "layouts").mkdir(parents=True)
    # Herdr's own mods and a wrapper, installed: panels given back go to them.
    for m in ("files", "changes", "spaces", "sheet-side", "files-wrap"):
        (home / "mods" / m).mkdir(parents=True)
    status = {"id": "status", "type": "block", "content": {"mod": "workspace-status"}, "size": {"px": 28}}
    (home / "layouts" / "mine.json").write_text(json.dumps({"type": "column", "children": [status]}))
    (home / "shared.json").write_text(json.dumps({"layout": "mine"}))
    # alt-shift-i is taken: not bound, so not recorded.
    (home / "keys.json").write_text(json.dumps({"global": {"alt-shift-i": "something.else"}}))
    env = {**os.environ, "HERDR_APP_HOME": str(home), "PATH": f"{bin_}{os.pathsep}{os.environ['PATH']}"}
    record_path = home / "data" / "trailboss" / "install.json"
    dest = home / "mods" / "trailboss"

    def install(*args):
        r = subprocess.run([sys.executable, str(HERE / "install.py"), *args], capture_output=True, text=True, env=env)
        assert r.returncode == 0, r
        return r.stdout

    # A dry run writes no record.
    install("--dry-run")
    assert not record_path.exists()

    install()
    record = json.loads(record_path.read_text())
    files = record["files"]
    # The mod's version, so the mod's own record step leaves this record alone.
    assert record["version"] == json.loads((SRC / "mod.json").read_text())["version"], record.get("version")
    before = record_path.read_text()
    r = subprocess.run([sys.executable, str(dest / "setup_mod.py"), "record"], capture_output=True, text=True, env=env)
    assert r.returncode == 0 and "already there" in r.stdout and record_path.read_text() == before, r
    # Every installed file, relative to the mod's folder, with the SHA-256 of its bytes.
    assert "cli.js" in files and "icons/stats.svg" in files, sorted(files)
    for rel, want in files.items():
        assert not rel.startswith("/") and ".." not in Path(rel).parts, rel
        assert sha(dest / rel) == want == sha(SRC / rel), rel
    installed = {p.relative_to(dest).as_posix() for p in dest.rglob("*") if p.is_file()}
    assert set(files) == installed, set(files) ^ installed
    # Herdr's generated files are left out.
    assert not any(Path(rel).name in ("gpui-kit.d.ts", "herdr.d.ts", "jsconfig.json") or "__pycache__" in rel
                   for rel in files)
    # Only the keys it bound.
    ours = json.loads((HERE / "keys.json").read_text())["global"]
    assert record["keys"] == {"global": {k: v for k, v in ours.items() if k != "alt-shift-i"}}, record["keys"]

    # The dashboard's record step leaves the installer's record alone.
    before = record_path.read_text()
    r = subprocess.run([sys.executable, str(dest / "setup_mod.py"), "record"], capture_output=True, text=True, env=env)
    assert r.returncode == 0 and record_path.read_text() == before, r

    # --update keeps a file changed by hand, says so, and keeps its installed hash in the record.
    (dest / "cli.js").write_text("// changed by hand\n")
    out = install("--update", "--dry-run")
    assert "keep, changed since install: cli.js" in out, out
    assert (dest / "cli.js").read_text() == "// changed by hand\n"
    out = install("--update")
    assert "keep, changed since install: cli.js" in out, out
    assert (dest / "cli.js").read_text() == "// changed by hand\n"
    after = json.loads(record_path.read_text())
    assert after["files"]["cli.js"] == files["cli.js"], "the kept file keeps the hash it was installed with"
    assert {k: v for k, v in after["files"].items() if k != "cli.js"} == \
           {k: v for k, v in files.items() if k != "cli.js"}

    # A changed file the new version can't run with isn't kept: one it no longer has, and a
    # main.js importing a file it no longer has. Both go to the backups; cli.js is still kept.
    (dest / "files").mkdir(exist_ok=True)
    (dest / "files" / "old.js").write_text("// changed by hand\n")
    rec = json.loads(record_path.read_text())
    rec["files"]["files/old.js"] = "0" * 64
    record_path.write_text(json.dumps(rec))
    (dest / "main.js").write_text('import { Files } from "./files/old.js";\n')
    out = install("--update")
    assert "not kept" in out and "files/old.js" in out and "main.js" in out, out
    assert "keep, changed since install: cli.js" in out, out
    assert sha(dest / "main.js") == sha(SRC / "main.js") and not (dest / "files" / "old.js").exists()
    assert "files/old.js" not in json.loads(record_path.read_text())["files"]
    saved = {b.name.split(".")[0] for b in (home / "data" / "trailboss" / "backups").iterdir()}
    assert {"files-old", "main"} <= saved, saved

    # Herdr's package manager updated the mod since the record (another version, other files):
    # nothing counts as changed by hand, and --update installs this version over it.
    (dest / "mod.json").write_text(json.dumps({**json.loads((SRC / "mod.json").read_text()), "version": "9.9.9"}))
    (dest / "lib.js").write_text("// from the package manager\n")
    out = install("--update")
    assert "install record is for" in out and "keep, changed since install" not in out, out
    assert sha(dest / "lib.js") == sha(SRC / "lib.js") and sha(dest / "mod.json") == sha(SRC / "mod.json")
    assert json.loads(record_path.read_text())["version"] == json.loads((SRC / "mod.json").read_text())["version"]
    # It can't tell those from changes by hand (cli.js, changed above), so the folder was saved first.
    saved = [b for b in (home / "data" / "trailboss" / "backups").iterdir() if b.name.startswith("mod-trailboss-9.9.9.")]
    assert len(saved) == 1 and (saved[0] / "cli.js").read_text() == "// changed by hand\n", saved
    # A record with no version can't tell: a changed file is kept, as before.
    rec = json.loads(record_path.read_text())
    del rec["version"]
    record_path.write_text(json.dumps(rec))
    (dest / "lib.js").write_text("// changed by hand\n")
    out = install("--update")
    assert "keep, changed since install: lib.js" in out and "install record is for" not in out, out
    assert (dest / "lib.js").read_text() == "// changed by hand\n"

    # A file removed by hand comes back.
    (dest / "lib.js").unlink()
    install("--update")
    assert sha(dest / "lib.js") == files["lib.js"]

    # Once the key is free, --update binds it and records it.
    keys = json.loads((home / "keys.json").read_text())
    del keys["global"]["alt-shift-i"]
    (home / "keys.json").write_text(json.dumps(keys))
    install("--update")
    assert json.loads(record_path.read_text())["keys"] == {"global": ours}

    # --take-over-spaces skips a layout that already shows powertools' spaces-sidebar, and swaps the rest.
    spaces_block = {"type": "block", "content": {"mod": "spaces"}}
    both = {"type": "row", "children": [spaces_block, {"type": "block", "content": {"mod": "spaces-sidebar"}}]}
    (home / "layouts" / "pt.json").write_text(json.dumps(both))
    (home / "layouts" / "plain.json").write_text(json.dumps({"type": "row", "children": [spaces_block]}))
    # Only powertools' list, nothing to swap: not reported as skipped.
    (home / "layouts" / "only.json").write_text(json.dumps({"type": "block", "content": {"mod": "spaces-sidebar"}}))
    out = install("--take-over-spaces")
    assert "pt.json: skipped" in out and "spaces-sidebar" in out, out
    assert "only.json" not in out, out
    (home / "layouts" / "only.json").unlink()
    assert json.loads((home / "layouts" / "pt.json").read_text()) == both
    assert json.loads((home / "layouts" / "plain.json").read_text())["children"][0]["content"]["mod"] == "trailboss"
    # Giving back isn't blocked.
    assert "plain.json" in install("--give-back-spaces")
    for name in ("pt", "plain"):
        (home / "layouts" / f"{name}.json").unlink()

    # In a sheet layout the spaces list is a part of sheet-side: taken over with its props kept,
    # and given back with them.
    sheet_spaces = {"type": "block", "content": {"mod": "sheet-side", "props": {"part": "spaces"}}}
    agents = {"type": "block", "content": {"mod": "sheet-side", "props": {"part": "agents"}}}
    (home / "layouts" / "sheety.json").write_text(json.dumps({"type": "column", "children": [sheet_spaces, agents]}))
    assert "sheety.json: 1 block(s)" in install("--take-over-spaces")
    kids = json.loads((home / "layouts" / "sheety.json").read_text())["children"]
    assert kids[0]["content"] == {"mod": "trailboss", "props": {"view": "spaces", "was": "sheet-side", "was_props": {"part": "spaces"}}}, kids
    assert kids[1] == agents, "only the spaces part"
    install("--give-back-spaces")
    assert json.loads((home / "layouts" / "sheety.json").read_text())["children"] == [sheet_spaces, agents]
    (home / "layouts" / "sheety.json").unlink()

    # --update gives back the Files and Changes panels 0.1's views had taken over, and nothing else.
    old = {"type": "row", "children": [
        {"type": "block", "content": {"mod": "trailboss", "props": {"view": "files", "was": "files-wrap"}}},
        {"type": "block", "content": {"mod": "trailboss", "props": {"view": "changes"}}},
        {"type": "block", "content": {"mod": "trailboss", "props": {"view": "spaces", "was": "spaces"}}},
    ]}
    (home / "layouts" / "old.json").write_text(json.dumps(old))
    # A broken layout sorted before it is skipped and named, and doesn't stop the rest.
    (home / "layouts" / "a-broken.json").write_text("{")
    assert "old.json: 2 panel(s)" in install("--update", "--dry-run")
    assert json.loads((home / "layouts" / "old.json").read_text()) == old
    out = install("--update")
    assert "a-broken.json: not valid JSON, skipped" in out and "old.json: 2 panel(s)" in out and "Updated." in out, out
    (home / "layouts" / "a-broken.json").unlink()
    kids = json.loads((home / "layouts" / "old.json").read_text())["children"]
    assert [k["content"] for k in kids[:2]] == [{"mod": "files-wrap"}, {"mod": "changes"}], kids
    assert kids[2] == old["children"][2]
    assert any(b.name.startswith("old.") for b in (home / "data" / "trailboss" / "backups").iterdir())
    assert "No panels to restore." in install("--update")
    # A recorded panel no longer installed (a wrapper since removed) gives way to Herdr's own.
    gone = {"type": "row", "children": [
        {"type": "block", "content": {"mod": "trailboss", "props": {"view": "files", "was": "files-wrap"}}},
        {"type": "block", "content": {"mod": "trailboss", "props": {"view": "changes", "was": "changes-wrap"}}},
        {"type": "block", "content": {"mod": "trailboss", "props": {"view": "spaces", "was": "space-folders"}}},
    ]}
    (home / "layouts" / "gone.json").write_text(json.dumps(gone))
    (home / "mods" / "files-wrap").rmdir()
    install("--update")
    install("--give-back-spaces")
    kids = json.loads((home / "layouts" / "gone.json").read_text())["children"]
    assert [k["content"] for k in kids] == [{"mod": "files"}, {"mod": "changes"}, {"mod": "spaces"}], kids
    (home / "layouts" / "gone.json").unlink()
    (home / "mods" / "files-wrap").mkdir()

    # The 0.1 flag still gives them back.
    (home / "layouts" / "old.json").write_text(json.dumps(old))
    assert "old.json: 2 panel(s)" in install("--give-back-files")

    # --uninstall gives back every panel Trailboss replaced, spaces too, and removes the record
    # (not on a dry run).
    (home / "layouts" / "old.json").write_text(json.dumps(old))
    # A sheet layout's bottom row the block grew into a bar goes back to a margin.
    bar = {"id": "work-bottom", "type": "row", "size": {"px": 28},
           "children": [{"id": "trailboss", "type": "block", "content": {"mod": "trailboss"}, "size": {"weight": 1}}]}
    (home / "layouts" / "bar.json").write_text(json.dumps({"type": "column", "children": [bar]}))
    install("--uninstall", "--dry-run")
    assert record_path.exists() and json.loads((home / "layouts" / "old.json").read_text()) == old
    out = install("--uninstall")
    assert "remove data/trailboss/install.json" in out, out
    assert not record_path.exists() and not dest.exists()
    kids = json.loads((home / "layouts" / "old.json").read_text())["children"]
    assert [k["content"] for k in kids] == [{"mod": "files-wrap"}, {"mod": "changes"}, {"mod": "spaces"}], kids
    assert json.loads((home / "layouts" / "bar.json").read_text())["children"] == [
        {"id": "work-bottom", "type": "row", "size": {"px": 8}, "children": []}]

    # A Herdr older than the mod needs is refused before anything is copied; one that doesn't
    # say its version (the stand-in above) isn't.
    old_bin = tmp / "old-bin"
    old_bin.mkdir()
    (old_bin / "herdr-app").write_text('#!/bin/sh\n[ "$1" = --version ] && echo "herdr-app 0.1.19"\nexit 0\n')
    (old_bin / "herdr-app").chmod(0o755)
    r = subprocess.run([sys.executable, str(HERE / "install.py")], capture_output=True, text=True,
                       env={**env, "PATH": f"{old_bin}{os.pathsep}{env['PATH']}"})
    assert r.returncode != 0 and "Herdr 0.1.19 is too old" in r.stderr and "0.1.20" in r.stderr, r
    assert not dest.exists()

print("install record: ok")
