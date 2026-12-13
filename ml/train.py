import json
from pathlib import Path

import cv2
import numpy as np
import torch
from sklearn.metrics import accuracy_score
from sklearn.model_selection import train_test_split
from torch import nn
from torch.utils.data import DataLoader, TensorDataset

from vision_features import extract_video_frames
from vision_model import LABELS, PlayerHandModel

ROOT = Path(__file__).resolve().parents[1]
VIDEO_DIR = ROOT / "videos"
ANSWERS_FILE = ROOT / "known-answers.json"
MODEL_FILE = Path(__file__).resolve().parent / "models" / "hand-side.pt"
BATCH_SIZE = 20
EPOCHS = 10
FINAL_EPOCHS = 32


def make_loader(frames, labels, device, shuffle):
    dataset = TensorDataset(
        torch.from_numpy(frames),
        torch.from_numpy(labels.astype(np.int64)),
    )
    return DataLoader(
        dataset,
        batch_size=BATCH_SIZE,
        shuffle=shuffle,
        pin_memory=device.type == "cuda",
    )


def to_device(batch, device):
    return batch.permute(0, 1, 4, 2, 3).to(device, non_blocking=device.type == "cuda")


def fit(model, frames, labels, device, epochs, label):
    loader = make_loader(frames, labels, device, shuffle=True)
    optimizer = torch.optim.AdamW(model.head.parameters(), lr=0.001, weight_decay=0.01)
    loss_fn = nn.CrossEntropyLoss()
    model.train()

    for epoch in range(1, epochs + 1):
        total_loss = 0.0
        for videos, targets in loader:
            videos = to_device(videos, device)
            targets = targets.to(device, non_blocking=device.type == "cuda")
            optimizer.zero_grad(set_to_none=True)
            loss = loss_fn(model(videos), targets)
            loss.backward()
            optimizer.step()
            total_loss += loss.item() * len(targets)
        average_loss = total_loss / len(loader.dataset)
        print(
            f"[{label}] epoch {epoch}/{epochs}, loss={average_loss:.4f}",
            flush=True,
        )


def predict(model, frames, device):
    loader = make_loader(frames, np.zeros(len(frames), dtype=np.int64), device, shuffle=False)
    predictions = []
    confidences = []
    model.eval()
    with torch.inference_mode():
        for videos, _ in loader:
            probabilities = model(to_device(videos, device)).softmax(dim=1)
            confidence, indices = probabilities.max(dim=1)
            predictions.extend(indices.cpu().numpy())
            confidences.extend(confidence.cpu().numpy())
    return np.asarray(predictions), np.asarray(confidences)


def main():
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if device.type == "cuda":
        torch.backends.cudnn.benchmark = True
        print(f"Using GPU: {torch.cuda.get_device_name(0)}", flush=True)
    else:
        print("CUDA GPU unavailable; using CPU.", flush=True)

    answers = json.loads(ANSWERS_FILE.read_text(encoding="utf-8"))["answers"]
    video_paths = sorted(VIDEO_DIR.glob("*.mp4"))
    samples = []

    for index, video_path in enumerate(video_paths, start=1):
        answer = answers.get(f"sha256:{video_path.stem}")
        if not answer or answer.get("answer") not in LABELS or answer.get("conflictCount", 0):
            print(f"[video {index}/{len(video_paths)}] {video_path.name}: skipped (no clean label)", flush=True)
            continue
        try:
            frames = extract_video_frames(video_path)
        except (ValueError, cv2.error) as error:
            print(f"[video {index}/{len(video_paths)}] {video_path.name}: skipped ({error})", flush=True)
            continue
        samples.append((frames, answer["answer"], video_path))
        print(
            f"[video {index}/{len(video_paths)}] {video_path.name}: loaded label={answer['answer']}",
            flush=True,
        )

    if len(samples) < 20:
        raise SystemExit(f"Need at least 20 usable labeled videos; found {len(samples)}.")

    frames = np.stack([sample[0] for sample in samples])
    labels = np.asarray([LABELS.index(sample[1]) for sample in samples], dtype=np.int64)
    train_indices, test_indices = train_test_split(
        np.arange(len(samples)),
        test_size=0.2,
        random_state=42,
        stratify=labels,
    )

    model = PlayerHandModel(pretrained=True).to(device)
    fit(model, frames[train_indices], labels[train_indices], device, EPOCHS, "holdout")
    predictions, confidence = predict(model, frames[test_indices], device)
    expected = labels[test_indices]
    score = accuracy_score(expected, predictions)

    print("\nHeld-out predictions (not used during the first training pass):", flush=True)
    for index, actual, predicted, certainty in zip(test_indices, expected, predictions, confidence):
        result = "OK" if actual == predicted else "WRONG"
        print(
            f"{samples[index][2].name}: predicted={LABELS[predicted]}, "
            f"actual={LABELS[actual]}, confidence={certainty:.1%}, {result}",
            flush=True,
        )
    print(f"\nFinal result: {int(np.count_nonzero(expected == predictions))}/{len(expected)} ({score:.1%})", flush=True)

    fit(model, frames, labels, device, FINAL_EPOCHS, "all videos")
    MODEL_FILE.parent.mkdir(parents=True, exist_ok=True)
    torch.save(
        {
            "state_dict": {key: value.cpu() for key, value in model.state_dict().items()},
            "labels": LABELS,
            "image_size": 160,
        },
        MODEL_FILE,
    )
    print(f"Saved active vision model: {MODEL_FILE.relative_to(ROOT)}", flush=True)


if __name__ == "__main__":
    main()
