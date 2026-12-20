"""Download the YOLO object-detection weights into models/.

models/yolo26s.pt (default) ships with the repo; this fetches the others so
every --quality preset works offline.
"""
from pathlib import Path
import shutil

from ultralytics import YOLO

MODELS = Path(__file__).resolve().parent / "models"
MODELS.mkdir(exist_ok=True)

for name in ("yolo11n.pt", "yolo26s.pt", "yolo26m.pt"):
    target = MODELS / name
    if target.exists():
        print(f"{name}: already in models/")
        continue
    model = YOLO(name)  # Ultralytics downloads into the working directory
    src = Path(getattr(model, "ckpt_path", name))
    if src.exists() and src.resolve() != target.resolve():
        shutil.move(str(src), target)
    print(f"{name}: downloaded to {target}")
