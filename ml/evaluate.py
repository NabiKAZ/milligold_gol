import json
from pathlib import Path

import cv2
import torch

from vision_features import extract_video_frames
from vision_model import LABELS, PlayerHandModel

ROOT = Path(__file__).resolve().parents[1]
VIDEO_DIR = ROOT / "videos"
ANSWERS_FILE = ROOT / "known-answers.json"
MODEL_FILE = Path(__file__).resolve().parent / "models" / "hand-side.pt"


def main():
    if not MODEL_FILE.is_file():
        raise SystemExit(f"Model not found: {MODEL_FILE}")

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if device.type == "cuda":
        torch.backends.cudnn.benchmark = True
        print(f"Using GPU: {torch.cuda.get_device_name(0)}", flush=True)
    else:
        print("CUDA GPU unavailable; using CPU.", flush=True)

    checkpoint = torch.load(MODEL_FILE, map_location="cpu", weights_only=True)
    if tuple(checkpoint.get("labels", ())) != LABELS:
        raise SystemExit(f"Model labels do not match expected labels: {checkpoint.get('labels')}")

    model = PlayerHandModel().to(device)
    model.load_state_dict(checkpoint["state_dict"])
    model.eval()

    answers = json.loads(ANSWERS_FILE.read_text(encoding="utf-8"))["answers"]
    video_paths = sorted(VIDEO_DIR.glob("*.mp4"))
    if not video_paths:
        raise SystemExit(f"No .mp4 videos found in {VIDEO_DIR}")

    correct = 0
    evaluated = 0
    skipped = 0
    class_totals = {label: {"correct": 0, "total": 0} for label in LABELS}

    print(
        "Evaluating the saved model only (no training). "
        "Since it was trained on the labeled videos, this score is not a held-out estimate.",
        flush=True,
    )
    for index, video_path in enumerate(video_paths, start=1):
        answer = answers.get(f"sha256:{video_path.stem}")
        if not answer or answer.get("answer") not in LABELS or answer.get("conflictCount", 0):
            skipped += 1
            print(f"[{index}/{len(video_paths)}] {video_path.name}: skipped (no clean label)", flush=True)
            continue

        try:
            frames = torch.from_numpy(extract_video_frames(video_path)).unsqueeze(0)
        except (ValueError, cv2.error) as error:
            skipped += 1
            print(f"[{index}/{len(video_paths)}] {video_path.name}: skipped ({error})", flush=True)
            continue

        videos = frames.permute(0, 1, 4, 2, 3).to(device)
        with torch.inference_mode():
            probabilities = model(videos).softmax(dim=1)[0]
        predicted_index = int(probabilities.argmax().item())
        predicted = LABELS[predicted_index]
        actual = answer["answer"]
        confidence = float(probabilities[predicted_index].item())
        is_correct = predicted == actual
        evaluated += 1
        correct += int(is_correct)
        class_totals[actual]["total"] += 1
        class_totals[actual]["correct"] += int(is_correct)

        result = "OK" if is_correct else "WRONG"
        print(
            f"[{index}/{len(video_paths)}] {video_path.name}: "
            f"predicted={predicted}, actual={actual}, confidence={confidence:.1%}, {result}",
            flush=True,
        )

    if not evaluated:
        raise SystemExit(f"No usable labeled videos found; skipped {skipped}.")

    print(f"\nAccuracy: {correct}/{evaluated} ({correct / evaluated:.1%}); skipped={skipped}")
    for label in LABELS:
        totals = class_totals[label]
        if totals["total"]:
            print(
                f"{label} recall: {totals['correct']}/{totals['total']} "
                f"({totals['correct'] / totals['total']:.1%})"
            )


if __name__ == "__main__":
    main()
