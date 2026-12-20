"""Upload/analyze helpers used by the dashboard's Analyze Video page."""
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from backend import jobs  # noqa: E402


class SafeNameTests(unittest.TestCase):
    def test_strips_paths_and_odd_characters(self):
        self.assertEqual(jobs.safe_filename("../../etc/passwd.mp4"), "passwd.mp4")
        self.assertEqual(jobs.safe_filename("my clip <1>.MOV"), "my clip _1.mov")

    def test_non_video_extension_becomes_mp4(self):
        self.assertEqual(jobs.safe_filename("evil.exe"), "evil.mp4")
        self.assertEqual(jobs.safe_filename(""), "upload.mp4")

    def test_unique_path_never_overwrites(self):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d)
            (folder / "clip.mp4").write_bytes(b"x")
            self.assertEqual(jobs.unique_path(folder, "clip.mp4").name, "clip (2).mp4")


class JobProgressTests(unittest.TestCase):
    def test_progress_and_view(self):
        job = jobs.Job(id="j1", video="clip.mp4", total=200, frame=50, status="running", started=1.0)
        self.assertAlmostEqual(job.progress, 0.25)
        self.assertIn("eta_s", job.view())
        job.status = "done"
        self.assertEqual(job.progress, 1.0)


if __name__ == "__main__":
    unittest.main()
