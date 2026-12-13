from pathlib import Path

import cv2
import numpy as np

SAMPLE_POINTS = (0.12, 0.30, 0.48, 0.68, 0.88)
IMAGE_SIZE = (160, 160)


def extract_video_frames(video_path):
    video_path = Path(video_path)
    capture = cv2.VideoCapture(str(video_path))
    if not capture.isOpened():
        raise ValueError(f"could not open video: {video_path.name}")

    frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
    if frame_count < 2:
        capture.release()
        raise ValueError(f"video has too few frames: {video_path.name}")

    frames = []
    try:
        for point in SAMPLE_POINTS:
            frame_index = min(frame_count - 1, round((frame_count - 1) * point))
            capture.set(cv2.CAP_PROP_POS_FRAMES, frame_index)
            ok, frame = capture.read()
            if not ok:
                raise ValueError(f"could not read video frame: {video_path.name}")

            height, width = frame.shape[:2]
            crop = frame[
                int(height * 0.12):int(height * 0.65),
                int(width * 0.02):int(width * 0.98),
            ]
            if crop.size == 0:
                raise ValueError(f"empty hand-area crop: {video_path.name}")

            rgb = cv2.cvtColor(crop, cv2.COLOR_BGR2RGB)
            frames.append(cv2.resize(rgb, IMAGE_SIZE, interpolation=cv2.INTER_AREA))
    finally:
        capture.release()

    return np.stack(frames)
