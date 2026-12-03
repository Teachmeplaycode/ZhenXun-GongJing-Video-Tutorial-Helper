"""Cached, size-limited JPEG previews for video evidence sent to visual models."""
import base64
from functools import lru_cache
from pathlib import Path

PICTURE_WIDTH = 640


@lru_cache(maxsize=128)
def picture_data(path: Path, size: int, modified: int) -> tuple[str, int, int] | None:
    """Bounded encoded-preview cache; size/mtime invalidate it without decoding on each UI poll."""
    import cv2
    import numpy as np

    try:
        data = path.read_bytes()
        frame = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        if frame is None:
            return None
        height, width = frame.shape[:2]
        if width > PICTURE_WIDTH:
            height, width = max(1, round(height * PICTURE_WIDTH / width)), PICTURE_WIDTH
            frame = cv2.resize(frame, (width, height), interpolation=cv2.INTER_AREA)
            ok, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 85])
            if not ok:
                return None
            data = encoded.tobytes()
        return "data:image/jpeg;base64," + base64.b64encode(data).decode("ascii"), width, height
    except (OSError, ValueError, cv2.error):
        return None
