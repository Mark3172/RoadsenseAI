# Models

| File | Purpose | Source / licence |
| --- | --- | --- |
| `yolo26s.pt` | Default road-user detector (COCO), `--quality balanced` | Ultralytics YOLO26, AGPL-3.0 |
| `yolo11n.pt`, `yolo26n.pt` | Small detectors, `--quality fast` / benchmarks | Ultralytics, AGPL-3.0 |
| `yolo26m.pt` | `--quality accurate` (downloaded on first use, not committed) | Ultralytics, AGPL-3.0 |
| `best.pt` | Custom road-damage detector (potholes, cracks) | This project |
| `yolopv2_seg_fp16.onnx` | Pixel-level drivable area + lane-line segmentation | [CAIC-AD/YOLOPv2](https://github.com/CAIC-AD/YOLOPv2), GPL-3.0 |

## yolopv2_seg_fp16.onnx

Converted from the authors' `yolopv2.pt` release (TorchScript, BDD100K-trained):

1. Loaded with `torch.jit.load` (torch 2.9; newer torch builds have removed TorchScript loading,
   which is why the repo ships ONNX instead).
2. Exported to ONNX opset 17 at a fixed 1×3×384×640 input.
3. Pruned to the two segmentation outputs (`drivable` 1×2×384×640 logits, `lane_lines`
   1×1×384×640 probabilities); the detection head is dropped because YOLO26 handles objects.
4. Weights converted to float16 with float32 inputs/outputs (49.6 MB). On test frames from
   `videos/` it agrees with the original TorchScript model on >99.99 % of pixels.

`road_segmentation.py` also accepts the original `models/yolopv2.pt` when the installed torch
still provides `torch.jit.load`. Any `.onnx` with the same inputs/outputs can be passed with
`--seg-model`.
