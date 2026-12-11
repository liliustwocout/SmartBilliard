"""Chạy API phòng quản lý trên CSDL quay video (data/video_demo.db), không đụng data/manage.db.

Nếu seed_video_demo.py được chạy với --now, đồng hồ API bắt đầu từ mốc giả lập đó và chạy tiếp theo giờ thật,
để quay video lúc nào cũng thấy quán đang buổi tối. Cổng 8110 (web: vite.video.config.ts, cổng 5184).
"""
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.chdir(ROOT)
os.environ["MANAGE_DATABASE_URL"] = "sqlite:///./data/video_demo.db"

import uvicorn  # noqa: E402

from apps.manage_api.config import ManageSettings  # noqa: E402
from apps.manage_api.main import create_app  # noqa: E402


def make_clock():
    path = ROOT / "data" / "video_demo.clock.json"
    if not path.exists():
        return None
    data = json.loads(path.read_text(encoding="utf-8"))
    fake, real = datetime.fromisoformat(data["fake_now"]), datetime.fromisoformat(data["real_at"])
    offset = fake - real
    print(f"Đồng hồ giả lập: lệch {offset} so với giờ thật.")
    return lambda: datetime.now(timezone.utc) + offset


if __name__ == "__main__":
    app = create_app(ManageSettings.from_env(), make_clock())
    uvicorn.run(app, host="127.0.0.1", port=8110)
