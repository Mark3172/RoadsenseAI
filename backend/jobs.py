"""Analyze new videos from the dashboard.

Uploaded (or already-present) clips in videos/ are run through the *same*
pipeline as the CLI -- ``python main.py --source <clip>`` -- in a background
subprocess, one at a time. When a run finishes, the annotated clip is
transcoded for the browser, a thumbnail is written, and the data store is
reloaded so the clip appears in Live Detection, Replay, Videos and Analytics
without restarting the server.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Callable

import cv2

ROOT = Path(__file__).resolve().parent.parent
VIDEOS = ROOT / "videos"
OUTPUT = ROOT / "output"
JOBS_DIR = OUTPUT / "jobs"
PUBLIC_VIDEOS = ROOT / "frontend" / "public" / "videos"

VIDEO_EXTENSIONS = {".mp4", ".mov", ".avi", ".mkv", ".m4v", ".wmv"}
MAX_UPLOAD_BYTES = 2 * 1024 ** 3  # 2 GB
QUALITIES = {"fast", "balanced", "accurate"}


def safe_filename(name: str) -> str:
    """Keep a readable, filesystem-safe name with a video extension."""
    base = Path(name or "upload.mp4").name
    stem, ext = Path(base).stem, Path(base).suffix.lower()
    if ext not in VIDEO_EXTENSIONS:
        ext = ".mp4"
    stem = re.sub(r"[^A-Za-z0-9 ._()-]+", "_", stem).strip(" ._") or "upload"
    return f"{stem[:80]}{ext}"


def unique_path(folder: Path, filename: str) -> Path:
    """Avoid overwriting an existing clip (and therefore its results)."""
    path = folder / filename
    stem, ext = path.stem, path.suffix
    n = 2
    while path.exists():
        path = folder / f"{stem} ({n}){ext}"
        n += 1
    return path


def processed_stems() -> set[str]:
    return {p.name.replace("_summary.json", "") for p in OUTPUT.glob("*_summary.json")}


def list_library() -> list[dict]:
    """Clips in videos/ and whether the pipeline has analysed them yet."""
    done = processed_stems()
    items = []
    for p in sorted(VIDEOS.iterdir() if VIDEOS.exists() else []):
        if p.suffix.lower() not in VIDEO_EXTENSIONS or not p.is_file():
            continue
        items.append({
            "name": p.name,
            "size_mb": round(p.stat().st_size / 1024 ** 2, 1),
            "processed": p.stem in done,
        })
    return items


def probe(path: Path) -> dict:
    cap = cv2.VideoCapture(str(path))
    try:
        ok = cap.isOpened()
        frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    finally:
        cap.release()
    return {"ok": bool(ok and frames > 0), "frames": frames, "fps": round(fps, 3),
            "width": w, "height": h, "duration_s": round(frames / fps, 1) if fps else None}


@dataclass
class Job:
    id: str
    video: str
    quality: str = "balanced"
    status: str = "queued"          # queued | running | finishing | done | failed | cancelled
    stage: str = "waiting"
    frame: int = 0
    total: int = 0
    created: float = field(default_factory=time.time)
    started: float | None = None
    finished: float | None = None
    error: str | None = None
    video_id: str | None = None     # dashboard id once loaded

    @property
    def progress(self) -> float:
        if self.status == "done":
            return 1.0
        return min(0.99, self.frame / self.total) if self.total else 0.0

    def view(self) -> dict:
        d = asdict(self)
        d["progress"] = round(self.progress, 4)
        if self.started:
            elapsed = (self.finished or time.time()) - self.started
            d["elapsed_s"] = round(elapsed, 1)
            if self.status == "running" and self.frame > 0 and self.total:
                d["eta_s"] = round(elapsed / self.frame * (self.total - self.frame), 0)
        return d


class JobManager:
    def __init__(self, on_complete: Callable[[Job], None] | None = None) -> None:
        self.jobs: dict[str, Job] = {}
        self._queue: list[str] = []
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._proc: subprocess.Popen | None = None
        self._current: str | None = None
        self.on_complete = on_complete
        self._thread = threading.Thread(target=self._loop, name="analysis-jobs", daemon=True)
        self._thread.start()

    # -- public API ----------------------------------------------------------
    def submit(self, video_name: str, quality: str = "balanced") -> Job:
        path = VIDEOS / Path(video_name).name
        if not path.exists():
            raise FileNotFoundError(video_name)
        if quality not in QUALITIES:
            quality = "balanced"
        with self._lock:
            for job in self.jobs.values():
                if job.video == path.name and job.status in {"queued", "running", "finishing"}:
                    return job
            job = Job(id=uuid.uuid4().hex[:10], video=path.name, quality=quality,
                      total=probe(path).get("frames", 0))
            self.jobs[job.id] = job
            self._queue.append(job.id)
        self._wake.set()
        return job

    def cancel(self, job_id: str) -> Job | None:
        with self._lock:
            job = self.jobs.get(job_id)
            if job is None:
                return None
            if job.status == "queued":
                self._queue.remove(job_id)
                job.status, job.stage = "cancelled", "cancelled"
            elif job.status == "running" and self._current == job_id and self._proc:
                job.status, job.stage = "cancelled", "cancelled"
                self._proc.terminate()
        return job

    def list(self) -> list[dict]:
        with self._lock:
            return [j.view() for j in sorted(self.jobs.values(), key=lambda j: j.created, reverse=True)]

    def get(self, job_id: str) -> dict | None:
        job = self.jobs.get(job_id)
        return job.view() if job else None

    # -- worker --------------------------------------------------------------
    def _loop(self) -> None:
        while True:
            self._wake.wait(1.0)
            self._wake.clear()
            with self._lock:
                job_id = self._queue.pop(0) if self._queue else None
            if job_id:
                self._run(self.jobs[job_id])

    def _run(self, job: Job) -> None:
        JOBS_DIR.mkdir(parents=True, exist_ok=True)
        progress = JOBS_DIR / f"{job.id}.json"
        log_path = JOBS_DIR / f"{job.id}.log"
        cmd = [sys.executable, str(ROOT / "main.py"), "--source", str(VIDEOS / job.video),
               "--no-display", "--no-voice", "--quality", job.quality,
               "--progress-file", str(progress)]
        job.status, job.stage, job.started = "running", "loading models", time.time()
        self._current = job.id
        try:
            with log_path.open("w", encoding="utf-8") as log:
                self._proc = subprocess.Popen(cmd, cwd=str(ROOT), stdout=log, stderr=subprocess.STDOUT)
                while self._proc.poll() is None:
                    self._read_progress(job, progress)
                    time.sleep(0.5)
            self._read_progress(job, progress)
            code = self._proc.returncode
            if job.status == "cancelled":
                return
            summary = OUTPUT / f"{Path(job.video).stem}_summary.json"
            if code != 0 or not summary.exists():
                job.status, job.stage = "failed", "failed"
                job.error = self._tail(log_path) or f"main.py exited with code {code}"
                return
            job.status, job.stage = "finishing", "preparing playback"
            self._publish(job)
            job.status, job.stage = "done", "done"
            if self.on_complete:
                self.on_complete(job)
        except Exception as exc:  # never kill the worker thread
            job.status, job.stage, job.error = "failed", "failed", repr(exc)
        finally:
            job.finished = time.time()
            self._proc = None
            self._current = None

    @staticmethod
    def _read_progress(job: Job, progress: Path) -> None:
        try:
            data = json.loads(progress.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        job.frame = int(data.get("frame", job.frame))
        job.total = int(data.get("total", job.total)) or job.total
        job.stage = str(data.get("stage", job.stage))

    @staticmethod
    def _tail(path: Path, lines: int = 8) -> str:
        try:
            text = path.read_text(encoding="utf-8", errors="replace").strip().splitlines()
        except OSError:
            return ""
        return "\n".join(text[-lines:])

    @staticmethod
    def _publish(job: Job) -> None:
        """Browser-playable annotated clip + thumbnail + lane geometry."""
        stem = Path(job.video).stem
        src = OUTPUT / f"{stem}_advanced.mp4"
        PUBLIC_VIDEOS.mkdir(parents=True, exist_ok=True)
        try:
            sys.path.insert(0, str(ROOT))
            from generate_frontend_data import to_browser_playable  # noqa: WPS433
            to_browser_playable(src, PUBLIC_VIDEOS / f"{stem}_processed.mp4")
        except Exception:
            import shutil
            shutil.copy2(src, PUBLIC_VIDEOS / f"{stem}_processed.mp4")
        cap = cv2.VideoCapture(str(src))
        n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, n // 3))
        ok, frame = cap.read()
        cap.release()
        if ok and frame is not None:
            h, w = frame.shape[:2]
            if w > 640:
                frame = cv2.resize(frame, (640, int(h * 640 / w)), interpolation=cv2.INTER_AREA)
            cv2.imwrite(str(PUBLIC_VIDEOS / f"{stem}_thumb.jpg"), frame, [cv2.IMWRITE_JPEG_QUALITY, 82])
        lanes = OUTPUT / f"{stem}_lanes.json"
        if lanes.exists():
            (PUBLIC_VIDEOS / lanes.name).write_bytes(lanes.read_bytes())
