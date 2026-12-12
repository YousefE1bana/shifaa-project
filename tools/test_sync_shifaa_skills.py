"""Exercise the Windows sync script only in a disposable copy."""
from pathlib import Path
import json
import os
import shutil
import subprocess
import tempfile
import unittest


@unittest.skipUnless(os.name == "nt", "Windows skill installer and junction fixtures")
class SkillSync(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        source = Path(__file__).resolve().parents[1]
        self.script = self.root / "tools/sync-shifaa-owned-skills.ps1"
        self.script.parent.mkdir()
        shutil.copyfile(source / "tools" / self.script.name, self.script)
        shutil.copytree(source / ".shifaa/skills", self.root / ".shifaa/skills")
        self.manifest = self.root / ".shifaa/skills.json"
        shutil.copyfile(source / ".shifaa/skills.json", self.manifest)
        self.names = json.loads(self.manifest.read_text())["skills"]
        self.runtime = self.root / ".agents/skills"
        self.first = self.runtime / self.names[0]

    def sync(self, *args, fail=False):
        result = subprocess.run(
            [os.getenv("SYNC_TEST_SHELL", "powershell.exe"), "-NoProfile",
             "-File", str(self.script), *args], capture_output=True, timeout=30)
        self.assertEqual(result.returncode != 0, fail, result.stderr)
        return result.stderr if fail else result.stdout

    def test_preview_apply_and_noop(self):
        self.sync("-Mode", "Check", fail=True)
        self.assertIn(b"DRIFT", self.sync("-Mode", "Preview"))
        self.assertFalse(self.runtime.exists())
        self.sync()
        self.sync("-Mode", "Check")
        before = self.first.stat().st_ino
        self.sync()
        self.assertEqual(self.first.stat().st_ino, before)
        (self.first / "SKILL.md").unlink()
        (self.first / "local").write_text("keep")
        (self.runtime / "unrelated").write_text("sentinel")
        self.sync()
        self.sync("-Mode", "Check")
        self.assertEqual((self.runtime / "unrelated").read_text(), "sentinel")
        saved = list((self.runtime.parent / ".shifaa-sync").glob("*/old-*/local"))
        self.assertEqual([f.read_text() for f in saved], ["keep"])

    def test_rollback(self):
        self.sync()
        for name in self.names:
            (self.runtime / name / "SKILL.md").write_text("old")
        # Inject a failure into the disposable script after its second rename.
        marker = "[IO.Directory]::Move($stage,$change.Dest)"
        self.script.write_text(self.script.read_text().replace(
            marker, marker + "\n      if ($started.Count -eq 2) { throw 'fixture' }"))
        self.assertIn(b"fixture", self.sync(fail=True))
        for name in self.names:
            self.assertEqual((self.runtime / name / "SKILL.md").read_text(), "old")

    @unittest.skipUnless(os.name == "nt", "Windows mutex")
    def test_concurrent_writer(self):
        import ctypes
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.CreateMutexW.restype = ctypes.c_void_p
        handle = kernel.CreateMutexW(None, True, r"Global\SHIFAA-Owned-Skills-v1")
        self.assertTrue(handle)
        try:
            self.assertIn(b"Another synchronization", self.sync(fail=True))
        finally:
            kernel.ReleaseMutex(ctypes.c_void_p(handle))
            kernel.CloseHandle(ctypes.c_void_p(handle))

    def test_boundaries(self):
        self.sync("-RuntimeRoot", str(self.root / "external"), fail=True)
        self.sync("-RepositoryRoot", str(self.root.parent), fail=True)
        external = self.root / "library"
        external.mkdir()
        self.runtime.mkdir(parents=True)
        subprocess.run(["powershell.exe", "-NoProfile", "-Command",
                        "New-Item -ItemType Junction -Path $env:LINK -Target $env:DEST | Out-Null"],
                       env=dict(os.environ, LINK=str(self.first), DEST=str(external)), check=True)
        self.assertTrue(self.first.samefile(external))
        self.sync(fail=True)
        self.assertFalse(list(external.iterdir()))
        self.first.rmdir()
        self.manifest.write_text(self.manifest.read_text().replace(self.names[0], "other"))
        self.sync(fail=True)


if __name__ == "__main__":
    unittest.main()
