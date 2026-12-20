"""Faster inference on laptops without a GPU, using Intel OpenVINO.

On a CPU, OpenVINO runs the YOLO detectors about 2x faster and the YOLOPv2
road segmentation about 3x faster than PyTorch / onnxruntime, with the same
outputs. It works on Intel and AMD x86 CPUs.

YOLO weights are converted once and cached in models/openvino/; later runs
load the cached copy. If OpenVINO is not installed or a conversion fails,
everything falls back to the normal PyTorch / onnxruntime path.
"""
from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
CACHE_DIR = ROOT / "models" / "openvino"
DISABLED = False  # set by main.py --no-openvino


def available() -> bool:
    if DISABLED:
        return False
    try:
        import openvino  # noqa: F401
    except Exception:
        return False
    return True


def wanted(device: str | None) -> bool:
    """OpenVINO is used only when inference would run on the CPU."""
    return (not device or str(device).startswith("cpu")) and available()


def _cache_path(weights: Path, imgsz: int) -> Path:
    return CACHE_DIR / f"{weights.stem}_{imgsz}_openvino_model"


def yolo(weights: str | Path, imgsz: int) -> Any | None:
    """A YOLO model backed by OpenVINO, or None to keep the PyTorch one."""
    from ultralytics import YOLO

    weights = Path(weights)
    if not weights.is_file():
        return None
    target = _cache_path(weights, imgsz)
    fresh = target.is_dir() and (target / "metadata.yaml").exists() \
        and target.stat().st_mtime >= weights.stat().st_mtime
    if not fresh:
        print(f"Preparing a faster CPU copy of {weights.name} (one time, about 30 s)...")
        try:
            exported = Path(YOLO(str(weights)).export(format="openvino", imgsz=imgsz, half=False, verbose=False))
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            if target.exists():
                shutil.rmtree(target)
            shutil.move(str(exported), str(target))
        except Exception as exc:
            print(f"OpenVINO conversion of {weights.name} failed ({exc!r}); using PyTorch")
            return None
    try:
        return YOLO(str(target), task="detect")
    except Exception as exc:
        print(f"OpenVINO model {target.name} did not load ({exc!r}); using PyTorch")
        return None


class SegmentationModel:
    """Compiled OpenVINO model for the YOLOPv2 ONNX segmentation heads."""

    def __init__(self, onnx_path: str | Path) -> None:
        import openvino as ov

        core = ov.Core()
        self._model = core.compile_model(str(onnx_path), "CPU", {"PERFORMANCE_HINT": "LATENCY"})
        names = [o.any_name for o in self._model.outputs]
        # Output names gain suffixes in conversion; match on the base name and
        # fall back to the export order (drivable, lane_lines).
        def find(key: str, default: int) -> int:
            for i, n in enumerate(names):
                if key in n:
                    return i
            return default
        self._order = (find("drivable", 0), find("lane_lines", 1))

    def run(self, x):
        out = self._model(x)
        return [out[self._model.outputs[i]] for i in self._order]
