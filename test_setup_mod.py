"""Checks for mods/trailboss/setup_mod.py: python3 integrations/herdr/test_setup_mod.py"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "mods" / "trailboss"))
from setup_mod import add_block, add_bottom, asset, given_back, has_mod, hashes, place_block, restore_blocks, version_tuple  # noqa: E402

# Which release a machine gets.
assert asset("linux", "x86_64") == "trailboss-x86_64-unknown-linux-musl"
assert asset("linux", "AMD64") == "trailboss-x86_64-unknown-linux-musl"
assert asset("linux", "arm64") == "trailboss-aarch64-unknown-linux-musl"
assert asset("darwin", "arm64") is None
assert asset("win32", "AMD64") is None
assert asset("linux", "riscv64") is None

# Versions compare as numbers, not strings.
assert version_tuple("0.10.0") > version_tuple("0.9.9")
assert version_tuple("0.4.0-rc1") == version_tuple("0.4.0")

# The block goes beside the status block: wrapped in a row, or appended to its row.
status = {"id": "status", "type": "block", "content": {"mod": "workspace-status"}, "size": {"px": 28}}
col = {"type": "column", "children": [{"type": "block", "content": {"mod": "spaces"}}, dict(status)]}
assert add_block(col) and has_mod(col, "trailboss")
row = col["children"][1]
assert row["type"] == "row" and [c["content"]["mod"] for c in row["children"]] == ["workspace-status", "trailboss"]
already = {"type": "row", "children": [dict(status)]}
assert add_block(already) and len(already["children"]) == 2
assert not add_block({"type": "column", "children": []})

# Herdr's sheet layouts have no status block: the block fills their empty bottom row, which grows to a bar.
def sheet():
    return {"id": "root", "type": "row", "children": [
        {"id": "sidebar", "type": "column", "children": [{"id": "spaces", "type": "block", "content": {"mod": "sheet-side", "props": {"part": "spaces"}}}]},
        {"id": "work", "type": "column", "children": [
            {"id": "tabs", "type": "block", "content": {"mod": "sheet-tabs"}},
            {"id": "panel", "type": "column", "children": [
                {"id": "files", "type": "block", "content": {"mod": "trailboss", "props": {"view": "files", "was": "files"}}},
                {"id": "changes", "type": "block", "content": {"mod": "trailboss", "props": {"view": "changes", "was": "changes"}}}]},
            {"id": "work-bottom", "type": "row", "size": {"px": 8}, "children": []}]}]}
s = sheet()
assert not add_block(s) and place_block(s)
bottom = s["children"][1]["children"][2]
assert bottom["size"] == {"px": 28} and bottom["children"] == [
    {"id": "trailboss", "type": "block", "content": {"mod": "trailboss"}, "size": {"weight": 1}}], bottom
assert not add_bottom(s), "only an empty bottom row"

# The 0.1 Files and Changes views come back bare in a sheet layout (as Herdr's own are), plain elsewhere.
s = sheet()
assert restore_blocks(s) == 2
assert [b["content"] for b in s["children"][1]["children"][1]["children"]] == [
    {"mod": "files", "props": {"bare": True}}, {"mod": "changes", "props": {"bare": True}}]
plain = {"type": "column", "children": [{"type": "block", "content": {"mod": "trailboss", "props": {"view": "files", "was": "files-wrap"}}}]}
assert restore_blocks(plain) == 1 and plain["children"][0]["content"] == {"mod": "files-wrap"}

# The recorded mod while installed, with its props; else Herdr's own, named as the view, without them.
on = lambda mod: mod in ("files", "sheet-side")  # noqa: E731
assert given_back({"was": "sheet-side", "was_props": {"part": "spaces"}}, "spaces", on) == ("sheet-side", {"part": "spaces"})
assert given_back({"was": "files-wrap"}, "files", on) == ("files", None)
assert given_back({"was": "space-folders", "was_props": {"x": 1}}, "spaces", on) == ("spaces", None)
assert given_back({"was": "files-wrap"}, "files") == ("files-wrap", None), "nothing to check against: as recorded"
assert given_back({}, "changes", on) == ("changes", None)
s = sheet()
s["children"][1]["children"][1]["children"][0]["content"]["props"]["was"] = "files-wrap"
assert restore_blocks(s, installed=on) == 2
assert s["children"][1]["children"][1]["children"][0]["content"] == {"mod": "files", "props": {"bare": True}}

# add-block on Herdr's own layout clones it (dry run: nothing written).
with tempfile.TemporaryDirectory() as home:
    h = Path(home)
    (h / "layouts").mkdir()
    (h / "layouts" / "main.json").write_text(json.dumps(col | {"children": [dict(status)]}))
    (h / "installed.json").write_text(json.dumps(["layout:main"]))
    r = subprocess.run([sys.executable, str(HERE / "mods" / "trailboss" / "setup_mod.py"), "add-block", "--dry-run"],
                       capture_output=True, text=True, env={**os.environ, "HERDR_APP_HOME": home})
    assert r.returncode == 0 and "clone it as 'main-trailboss'" in r.stdout, r
    assert not has_mod(json.loads((h / "layouts" / "main.json").read_text()), "trailboss")



def step(home, *args):
    return subprocess.run([sys.executable, str(HERE / "mods" / "trailboss" / "setup_mod.py"), *args],
                          capture_output=True, text=True, env={**os.environ, "HERDR_APP_HOME": str(home)})


# record, as after a package-manager install: the mod's version and files, no keys; never over a
# record for the same version.
with tempfile.TemporaryDirectory() as home:
    h = Path(home)
    mod, record = h / "mods" / "trailboss", h / "data" / "trailboss" / "install.json"
    r = step(h, "record")
    assert r.returncode != 0 and not record.exists(), r  # no mod installed
    (mod / "fleet").mkdir(parents=True)
    (mod / "main.js").write_text("// main\n")
    (mod / "fleet" / "block.js").write_text("// block\n")
    (mod / "mod.json").write_text('{"title": "Trailboss", "version": "1.0.0"}\n')
    for g in ("gpui-kit.d.ts", "herdr.d.ts", "jsconfig.json", "__pycache__/setup_mod.cpython-313.pyc"):
        (mod / g).parent.mkdir(parents=True, exist_ok=True)
        (mod / g).write_text("generated by Herdr\n")
    r = step(h, "record", "--dry-run")
    assert r.returncode == 0 and "record 3 files" in r.stdout and not record.exists(), r
    r = step(h, "record")
    assert r.returncode == 0 and "Recorded 3 files" in r.stdout, r
    sha = lambda rel: hashlib.sha256((mod / rel).read_bytes()).hexdigest()  # noqa: E731
    want = {rel: sha(rel) for rel in ("main.js", "fleet/block.js", "mod.json")}
    assert json.loads(record.read_text()) == {"version": "1.0.0", "files": want, "keys": {}}, record.read_text()
    assert hashes(mod) == want
    # Run again after a change by hand: the record keeps the hashes it was written with.
    (mod / "main.js").write_text("// changed\n")
    r = step(h, "record")
    assert r.returncode == 0 and "already there" in r.stdout, r
    assert json.loads(record.read_text())["files"] == want
    # An installer's record for this version (with keys) is left as it is, byte for byte.
    keys = {"global": {"alt-shift-t": "x"}}
    theirs = json.dumps({"version": "1.0.0", "files": {"main.js": "0" * 64}, "keys": keys})
    record.write_text(theirs)
    assert step(h, "record").returncode == 0 and record.read_text() == theirs

    # The package manager updates the mod to a new version: the record is rewritten for its files,
    # keeping the keys install.py bound.
    (mod / "fleet" / "block.js").write_text("// block, updated\n")
    (mod / "mod.json").write_text('{"title": "Trailboss", "version": "1.1.0"}\n')
    r = step(h, "record", "--dry-run")
    assert r.returncode == 0 and "rewrite the record for 1.1.0" in r.stdout and record.read_text() == theirs, r
    r = step(h, "record")
    assert r.returncode == 0 and "Recorded 3 files of 1.1.0" in r.stdout, r
    want = {rel: sha(rel) for rel in ("main.js", "fleet/block.js", "mod.json")}
    assert json.loads(record.read_text()) == {"version": "1.1.0", "files": want, "keys": keys}, record.read_text()
    assert not record.with_name("install.json.tmp").exists()
    # A record from before versions were recorded is rewritten too.
    record.write_text(json.dumps({"files": {"main.js": "0" * 64}, "keys": {}}))
    assert step(h, "record").returncode == 0
    assert json.loads(record.read_text()) == {"version": "1.1.0", "files": want, "keys": {}}
    # A mod without a version can't say it was updated: the record stays.
    (mod / "mod.json").write_text('{"title": "Trailboss"}\n')
    before = record.read_text()
    r = step(h, "record")
    assert r.returncode == 0 and "already there" in r.stdout and record.read_text() == before, r

# The shipped mod has a version, so a package-manager update rewrites the record.
assert isinstance(json.loads((HERE / "mods" / "trailboss" / "mod.json").read_text()).get("version"), str)

print("setup_mod: ok")
