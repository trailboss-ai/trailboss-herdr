#!/usr/bin/env python3
"""Setup steps the mod runs itself, so they work however it was installed (pkg installs only
this folder). install.py uses the same code.

  python3 setup_mod.py get-cli [--min 0.4.0] [--dry-run]
      download the latest Trailboss release for this machine to ~/.local/bin, after checking
      it against SHA256SUMS; refuse one older than --min
  python3 setup_mod.py add-block [--dry-run]
      add the Trailboss block to the current layout (cloning Herdr's own layout first)
  python3 setup_mod.py record [--dry-run]
      write data/trailboss/install.json (what `trailboss doctor` checks the mod's files against)
      when there's none yet, or rewrite it when the mod's version (mod.json) isn't the one
      recorded, as for a mod installed or updated by Herdr's package manager

Prints one line saying what happened; exits non-zero when it didn't.
"""
import argparse
import fnmatch
import hashlib
import io
import json
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.request
from pathlib import Path

MOD = "trailboss"
STATUS = "workspace-status"
RELEASES = "https://github.com/trailboss-ai/trailboss/releases/latest/download"
BLOCK = {"id": MOD, "type": "block", "content": {"mod": MOD}, "size": {"px": 320}}
# Herdr's sheet layouts (main since 0.1.20) have no status bar: the block takes the bottom row
# under the work area instead, at its full width, the row growing from a margin to a bar.
BOTTOM, BOTTOM_PX, MARGIN_PX = "work-bottom", 28, 8
DEST = Path.home() / ".local/bin/trailboss"
# Files Herdr writes into a mod's folder itself; not part of the mod.
GENERATED = ("gpui-kit.d.ts", "herdr.d.ts", "jsconfig.json", "__pycache__")
# What was installed, in Herdr's data/trailboss/: the mod's version, each file's SHA-256 (paths
# relative to the mod's folder) and the keys bound, so `trailboss doctor` can tell which files
# were changed since.
RECORD = Path("data") / MOD / "install.json"


def asset(system, machine):
    """The release archive's name for this OS and CPU, or None when there's no build for it."""
    arch = {"x86_64": "x86_64", "amd64": "x86_64", "aarch64": "aarch64", "arm64": "aarch64"}.get(machine.lower())
    if not system.startswith("linux") or not arch:
        return None
    return f"trailboss-{arch}-unknown-linux-musl"


def version_tuple(v):
    """'0.10.2' -> (0, 10, 2); anything after a '-' (pre-release) is ignored."""
    return tuple(int(p) if p.isdigit() else 0 for p in v.split("-")[0].split("."))


def get_cli(minimum=None, dry=False):
    name = asset(sys.platform, platform.machine())
    if not name:
        sys.exit(f"No Trailboss build for {sys.platform} {platform.machine()} yet.")
    if dry:
        print(f"(dry run) download {RELEASES}/{name}.tar.gz to {DEST}")
        return
    def fetch(f):
        try:
            return urllib.request.urlopen(f"{RELEASES}/{f}", timeout=60).read()
        except OSError as e:
            sys.exit(f"Couldn't download {RELEASES}/{f}: {getattr(e, 'reason', e)}. Nothing was installed.")
    data = fetch(f"{name}.tar.gz")
    sums = dict(line.split()[::-1] for line in fetch("SHA256SUMS").decode().splitlines() if line.strip())
    if sums.get(f"{name}.tar.gz") != hashlib.sha256(data).hexdigest():
        sys.exit("The download doesn't match its published checksum; nothing was installed.")
    with tarfile.open(fileobj=io.BytesIO(data)) as tar:
        binary = tar.extractfile(f"{name}/trailboss")
        if binary is None:
            sys.exit("The release archive has no trailboss binary; nothing was installed.")
        DEST.parent.mkdir(parents=True, exist_ok=True)
        tmp = DEST.with_suffix(".new")
        tmp.write_bytes(binary.read())
    tmp.chmod(0o755)
    got = subprocess.run([str(tmp), "--version"], capture_output=True, text=True).stdout.split()[-1:]
    got = got[0] if got else "?"
    # The mod checks a build with `trailboss --json version`: one without it is too old for it.
    knows = subprocess.run([str(tmp), "--json", "version"], capture_output=True, text=True).returncode == 0
    if not knows or (minimum and version_tuple(got) < version_tuple(minimum)):
        tmp.unlink()
        need = f"{minimum} or newer" if knows and minimum else "a newer one (with `trailboss version`)"
        sys.exit(f"The latest release is {got}; the mod needs {need}. Nothing was installed.")
    tmp.replace(DEST)
    on_path = str(DEST.parent) in os.environ.get("PATH", "").split(os.pathsep)
    print(f"Installed Trailboss {got} in {DEST.parent}"
          + ("" if on_path else f". Add {DEST.parent} to your PATH to run trailboss in a terminal."))


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def mod_files(root):
    """The mod's files under root, as relative paths with /, leaving out Herdr's generated ones."""
    out = []
    for f in sorted(root.rglob("*")):
        rel = f.relative_to(root)
        if f.is_file() and not any(fnmatch.fnmatch(part, g) for part in rel.parts for g in GENERATED):
            out.append(rel.as_posix())
    return out


def hashes(root):
    """{relative path: SHA-256} for the mod's files under root."""
    return {rel: sha256(root / rel) for rel in mod_files(root)}


def mod_version(root):
    """The version in the mod's mod.json, or None when it has none."""
    try:
        v = json.loads((root / "mod.json").read_text()).get("version")
    except (OSError, ValueError, AttributeError):
        return None
    return v if isinstance(v, str) and v else None


def record_json(files, keys, version=None):
    record = {"version": version} if version else {}
    return json.dumps({**record, "files": files, "keys": keys}, indent=2) + "\n"


def read_record(home):
    try:
        record = json.loads((home / RECORD).read_text())
    except (OSError, ValueError):
        return {}
    return record if isinstance(record, dict) else {}


def write_record(home, files, keys, version=None):
    """Write the record, replacing any earlier one (install.py, which knows what it installed)."""
    (home / RECORD).parent.mkdir(parents=True, exist_ok=True)
    (home / RECORD).write_text(record_json(files, keys, version))


def record_once(dry=False):
    """Write the record for a mod installed without install.py (Herdr's package manager): when
    there's none, or when the installed mod's version isn't the one recorded (the package manager
    updated it). Never over a record for the same version, which would hide files changed by hand
    since. Keys come from the record it replaces: only install.py binds them.

    It can only hash the files as they are now, so a file changed by hand before this ran
    counts as installed that way: doctor can't tell."""
    home = app_home()
    mod = home / "mods" / MOD
    if not mod.is_dir():
        sys.exit(f"mods/{MOD} isn't installed in {home}.")
    version = mod_version(mod)
    path = home / RECORD
    old = read_record(home) if path.exists() else None
    # A mod without a version can't say it was updated: keep what's there.
    if old is not None and (version is None or old.get("version") == version):
        print("The install record is already there.")
        return
    files = hashes(mod)
    keys = old.get("keys") if old is not None and isinstance(old.get("keys"), dict) else {}
    if dry:
        verb = "record" if old is None else f"rewrite the record for {version} with"
        print(f"(dry run) {verb} {len(files)} files in {RECORD.as_posix()}")
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    if old is None:
        try:
            # "x": if install.py wrote one meanwhile, keep it.
            with open(path, "x") as f:
                f.write(record_json(files, {}, version))
        except FileExistsError:
            print("The install record is already there.")
            return
        print(f"Recorded {len(files)} files in {RECORD.as_posix()} for trailboss doctor")
        return
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(record_json(files, keys, version))
    os.replace(tmp, path)
    print(f"Recorded {len(files)} files of {version} in {RECORD.as_posix()} for trailboss doctor")


def app_home():
    return Path(os.environ.get("HERDR_APP_HOME") or Path.home() / ".config/herdr-app")


def has_mod(node, name):
    if isinstance(node, dict):
        if node.get("type") == "block" and node.get("content", {}).get("mod") == name:
            return True
        return any(has_mod(v, name) for v in node.values())
    return isinstance(node, list) and any(has_mod(v, name) for v in node)


def add_block(node):
    """Put BLOCK next to the status bar: into its row if it already has one, else wrap the
    status block in a row. True when added."""
    if isinstance(node, dict):
        kids = node.get("children")
        if isinstance(kids, list):
            for i, c in enumerate(kids):
                if isinstance(c, dict) and c.get("type") == "block" and c.get("content", {}).get("mod") == STATUS:
                    if node.get("type") == "row":
                        kids.append(dict(BLOCK))
                    else:
                        kids[i] = {"id": c.get("id", "status"), "type": "row", "size": c.get("size", {"px": 28}),
                                   "children": [{**c, "id": f"{c.get('id', 'status')}-original", "size": {"weight": 1}}, dict(BLOCK)]}
                    return True
        return any(add_block(v) for v in node.values())
    return isinstance(node, list) and any(add_block(v) for v in node)


def add_bottom(node):
    """Put BLOCK in the sheet layouts' bottom row, at its full width. True when added."""
    if isinstance(node, dict):
        if node.get("id") == BOTTOM and node.get("type") == "row" and not node.get("children"):
            node["size"] = {"px": BOTTOM_PX}
            node["children"] = [{**BLOCK, "size": {"weight": 1}}]
            return True
        return any(add_bottom(v) for v in node.values())
    return isinstance(node, list) and any(add_bottom(v) for v in node)


def place_block(tree):
    """Beside the status block, else in the bottom row. True when added."""
    return add_block(tree) or add_bottom(tree)


def shipped(home):
    """What Herdr ships and replaces on every start ("layout:main", ...), from installed.json."""
    try:
        return set(json.loads((home / "installed.json").read_text()))
    except (OSError, ValueError):
        return set()


def add_to_layout(dry=False):
    """Add the block to the current layout. Herdr's own layouts are cloned as <name>-trailboss
    (and switched to); a layout of your own is edited in place, after a backup."""
    home = app_home()
    pre = "(dry run) " if dry else ""
    try:
        layout = json.loads((home / "shared.json").read_text()).get("layout") or "main"
    except (OSError, ValueError):
        layout = "main"
    path = home / "layouts" / f"{layout}.json"
    if not path.exists():
        sys.exit(f"Can't find the current layout ({path}). Add a block with \"mod\": \"{MOD}\" to it by hand.")
    tree = json.loads(path.read_text())
    if has_mod(tree, MOD):
        print(f"Layout '{layout}' already has the {MOD} block.")
        return
    if not place_block(json.loads(path.read_text())):
        sys.exit(f"Layout '{layout}' has no {STATUS} block and no empty '{BOTTOM}' row. "
                 f"Add a block with \"mod\": \"{MOD}\" (about 28px tall) by hand.")
    if f"layout:{layout}" in shipped(home):
        clone = f"{layout}-{MOD}"
        if (home / "layouts" / f"{clone}.json").exists():
            sys.exit(f"layouts/{clone}.json already exists. Switch to it, or delete it and try again.")
        print(f"{pre}'{layout}' is Herdr's own: clone it as '{clone}' and switch to it")
        if dry:
            return
        r = subprocess.run(["herdr-app", "do", "layout.clone", json.dumps({"name": layout, "as": clone})],
                           capture_output=True, text=True, timeout=30)
        if r.returncode:
            sys.exit(f"Couldn't clone layout '{layout}': {(r.stderr or r.stdout).strip()}")
        path = home / "layouts" / f"{clone}.json"
        tree = json.loads(path.read_text())
    elif not dry:
        backup = home / "data" / MOD / "backups" / f"{layout}.{time.strftime('%Y%m%d-%H%M%S')}.json"
        backup.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, backup)
        print(f"backed up {path.name} to {backup}")
    where = "at the right of the status bar" if add_block(tree) else "as a bar under the work area" if add_bottom(tree) else None
    if not where:
        sys.exit(f"{path.name} has no place for the {MOD} block. Add a block with \"mod\": \"{MOD}\" by hand.")
    print(f"{pre}{path.name}: {MOD} block added {where}")
    if not dry:
        path.write_text(json.dumps(tree, indent=2) + "\n")


# Views this mod no longer has: their layout blocks go back to the panel they replaced.
GONE = ("files", "changes")


def installed_in(home):
    """Whether a mod is installed in Herdr's home (Herdr's own included: they live there too)."""
    return lambda mod: (home / "mods" / mod).is_dir()


def given_back(props, view, installed=None):
    """(mod, props) a Trailboss block of `view` goes back to: the mod recorded in `was` with
    the props recorded for it, else, when that mod is no longer installed (a wrapper since
    removed), Herdr's own panel, which is named as the view is."""
    was = props.get("was") or view
    if installed is not None and was != view and not installed(was):
        return view, None  # the recorded props were the removed mod's
    return was, props.get("was_props")


def restore_blocks(node, sheet=None, installed=None):
    """Point blocks of a GONE view back at the panel they replaced (given_back). Count them.

    The 0.1 views kept only the mod's name, not its props. In Herdr's sheet layouts its own
    Files and Changes are bare (no header of their own), so they come back bare there."""
    if sheet is None:
        sheet = has_mod(node, "sheet-tabs")  # ponytail: a sheet layout by its tab bar; other props aren't recoverable
    n = 0
    if isinstance(node, dict):
        c = node.get("content")
        props = (c.get("props") or {}) if isinstance(c, dict) else {}
        if node.get("type") == "block" and isinstance(c, dict) and c.get("mod") == MOD and props.get("view") in GONE:
            was, back = given_back(props, props["view"], installed)
            back = back or ({"bare": True} if sheet and was in ("files", "changes") else None)
            node["content"] = {"mod": was, **({"props": back} if back else {})}
            n += 1
        n += sum(restore_blocks(v, sheet, installed) for v in node.values())
    elif isinstance(node, list):
        n += sum(restore_blocks(v, sheet, installed) for v in node)
    return n


def restore_panels(dry=False):
    """Give layouts back the Files and Changes panels this mod's old views replaced, after a backup."""
    home = app_home()
    pre = "(dry run) " if dry else ""
    stamp = time.strftime("%Y%m%d-%H%M%S")
    done = 0
    for f in sorted((home / "layouts").glob("*.json")):
        if f"layout:{f.stem}" in shipped(home):
            continue
        try:
            tree = json.loads(f.read_text())
        except ValueError:  # one broken layout mustn't keep the others from being restored
            print(f"{f.name}: not valid JSON, skipped")
            continue
        if n := restore_blocks(tree, installed=installed_in(home)):
            done += n
            print(f"{pre}{f.name}: {n} panel(s) back to what they were before Trailboss")
            if not dry:
                backup = home / "data" / MOD / "backups" / f"{f.stem}.{stamp}.json"
                backup.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(f, backup)
                f.write_text(json.dumps(tree, indent=2) + "\n")
    if not done:
        print("No panels to restore.")
    return done


def main():
    ap = argparse.ArgumentParser(description="Trailboss mod setup")
    ap.add_argument("step", choices=["get-cli", "add-block", "record", "restore-panels"])
    ap.add_argument("--min", help="refuse a release older than this version")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    try:
        if a.step == "get-cli":
            get_cli(a.min, a.dry_run)
        elif a.step == "record":
            record_once(a.dry_run)
        elif a.step == "restore-panels":
            restore_panels(a.dry_run)
        else:
            add_to_layout(a.dry_run)
    except OSError as e:  # network and file errors: one readable line for the mod to show
        sys.exit(f"{a.step} failed: {e}")


if __name__ == "__main__":
    main()
