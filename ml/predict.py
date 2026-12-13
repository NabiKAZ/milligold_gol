import json
import sys
from pathlib import Path

import torch

from vision_features import extract_video_frames
from vision_model import LABELS, PlayerHandModel

MODEL_FILE = Path(__file__).resolve().parent / "models" / "hand-side.pt"


def main():
    if len(sys.argv) != 2:
        raise SystemExit("usage: predict.py <video.mp4>")

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    checkpoint = torch.load(MODEL_FILE, map_location="cpu", weights_only=True)
    model = PlayerHandModel().to(device)
    model.load_state_dict(checkpoint["state_dict"])
    model.eval()

    frames = torch.from_numpy(extract_video_frames(sys.argv[1])).unsqueeze(0)
    videos = frames.permute(0, 1, 4, 2, 3).to(device)
    with torch.inference_mode():
        probabilities = model(videos).softmax(dim=1)[0]
    index = int(probabilities.argmax().item())
    print(json.dumps({
        "answer": LABELS[index],
        "confidence": float(probabilities[index].item()),
        "device": device.type,
    }))


if __name__ == "__main__":
    main()
