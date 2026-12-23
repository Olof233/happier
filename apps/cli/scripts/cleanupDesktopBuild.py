"""Best-effort macOS maintenance after a local desktop helper build."""
import fcntl
import os
from pathlib import Path
import re
import shutil
import subprocess
import time
import zipfile

DAY = 86400
LIMIT_KIB = 5 * 1024 * 1024


def plain_dir(path):
    return path.is_dir() and path.resolve() == path


def prune_incremental(debug, now, limit=LIMIT_KIB):
    cache = debug / 'incremental'
    lock = debug / '.cargo-lock'
    if not plain_dir(cache) or not lock.is_file() or lock.is_symlink():
        return
    with lock.open('r+b') as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        size = int(subprocess.check_output(['/usr/bin/du', '-sk', str(cache)]).split()[0])
        if size <= limit:
            return
        cutoff = now - 7 * DAY
        for crate in cache.iterdir():
            if not re.fullmatch(r'[\w]+-[a-z0-9]{10,16}', crate.name) or not plain_dir(crate):
                continue
            # A rustc session updates entries inside the crate directory.
            if crate.stat().st_mtime >= cutoff:
                continue
            entries = list(crate.iterdir())
            if not entries or any(not p.name.startswith('s-') or p.is_symlink()
                                  or p.stat().st_mtime >= cutoff for p in entries):
                continue
            if any(p.lstat().st_mtime >= cutoff for p in crate.rglob('*')):
                continue
            shutil.rmtree(crate)
            print('[desktop cleanup] removed stale incremental cache', crate.name)


def trial_time(folder):
    if not re.fullmatch('[0-9a-f]{9}', folder.name) or not plain_dir(folder):
        return None
    app = folder / 'Happier Local.app'
    archive = folder / f'Happier-Local-macOS-arm64-{folder.name}.zip'
    binary = Path('Happier Local.app/Contents/MacOS/happier-desktop-local')
    if not plain_dir(app) or not (folder / binary).is_file() or archive.is_symlink():
        return None
    if {p.name for p in folder.iterdir()} - {app.name, archive.name, '.DS_Store'}:
        return None
    try:
        with zipfile.ZipFile(archive) as z:
            if not z.getinfo(str(binary)).file_size:
                return None
    except (OSError, zipfile.BadZipFile, KeyError):
        return None
    return archive.stat().st_mtime


def prune_trials(trials, now):
    if not plain_dir(trials):
        return
    builds = [(trial_time(p), p) for p in trials.iterdir()]
    versions = sorted((t, p) for t, p in builds if t is not None)
    for timestamp, folder in versions[:-2]:
        if max(timestamp, folder.stat().st_mtime) > now - DAY:
            continue
        # lsof returns 1 with no output when no open files match.
        check = subprocess.run(['/usr/sbin/lsof', '-nP', '+D', str(folder)],
                               capture_output=True, timeout=5)
        if check.returncode != 1 or check.stderr or check.stdout:
            continue
        if trial_time(folder) == timestamp:
            shutil.rmtree(folder)
            print('[desktop cleanup] removed old local trial', folder.name)


def maintain(root):
    output = root / 'apps/cli/dist-bin'
    if not plain_dir(output):
        return
    stamp = output / '.desktop-maintenance'
    with os.fdopen(os.open(stamp, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600), 'r+') as state:
        try:
            fcntl.flock(state, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        now = time.time()
        last = state.read().strip()
        if last.isdigit() and 0 <= now - int(last) < DAY:
            return
        for action, path in [(prune_incremental, 'apps/ui/src-tauri/target/debug'),
                             (prune_trials, 'local-trial')]:
            try:
                action(root / path, now)
            except (OSError, subprocess.SubprocessError, ValueError) as error:
                print('[desktop cleanup] skipped', path, error)
        state.seek(0)
        state.write(str(int(now)))
        state.truncate()


if __name__ == '__main__':
    maintain(Path(__file__).resolve().parents[3])
