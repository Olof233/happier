import os
from pathlib import Path
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch
import zipfile

import cleanupDesktopBuild as cleanup


class CleanupTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.now = time.time()

    def test_threshold_lock_age_and_scope(self):
        debug = self.root
        lock = debug / '.cargo-lock'
        lock.touch()
        old = debug / 'incremental/app_lib-33bbwijtdp5rf'
        recent = old.with_name('app_lib-1ogyzfjacw915')
        deps = debug / 'deps'
        for path in [old, recent, deps]:
            path.mkdir(parents=True)
            (path / 's-test').write_text('data')
        (old.parent / 'app_lib-1abc123456789').symlink_to(deps)
        for p in [old, old / 's-test', recent]:
            os.utime(p, (1, 1))
        cleanup.prune_incremental(debug, self.now)
        self.assertTrue(old.exists())
        with lock.open('r+') as handle:
            cleanup.fcntl.flock(handle, cleanup.fcntl.LOCK_EX)
            cleanup.prune_incremental(debug, self.now, 0)
            self.assertTrue(old.exists())
        cleanup.prune_incremental(debug, self.now, 0)
        self.assertFalse(old.exists())
        self.assertTrue((recent / 's-test').exists())
        self.assertTrue((deps / 's-test').exists())

    def test_trials_keep_two_open_and_custom(self):
        folders = []
        for i in range(5):
            folder = self.root / f'{i:09x}'
            folders.append(folder)
            exe = 'Happier Local.app/Contents/MacOS/happier-desktop-local'
            (folder / exe).parent.mkdir(parents=True)
            (folder / exe).write_text('test')
            archive = folder / f'Happier-Local-macOS-arm64-{folder.name}.zip'
            with zipfile.ZipFile(archive, 'w') as z:
                z.write(folder / exe, exe)
            if i == 0:
                (folder / 'notes').touch()
            for p in [folder, archive]:
                os.utime(p, (10+i, 10+i))
        with patch.object(cleanup.subprocess, 'run', side_effect=[
                cleanup.subprocess.CompletedProcess([], 0, b'open', b''),
                cleanup.subprocess.CompletedProcess([], 1, b'', b'')]):
            cleanup.prune_trials(self.root, self.now)
        self.assertEqual([p.exists() for p in folders], [True, True, False, True, True])

    def test_daily_limit(self):
        (self.root / 'apps/cli/dist-bin').mkdir(parents=True)
        with patch.object(cleanup, 'prune_incremental') as prune:
            cleanup.maintain(self.root)
            cleanup.maintain(self.root)
            prune.assert_called_once()


if __name__ == '__main__':
    unittest.main()
