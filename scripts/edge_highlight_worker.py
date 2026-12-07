"""Chạy Edge Highlight Worker tại máy của quán để phục vụ cắt Highlight từ QR Matching Cloud."""
import argparse
import logging
import os
import signal
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from services.highlight.edge_client import EdgeHighlightWorker, EdgeWorkerConfig  # noqa: E402


def parse_table_map(raw: str) -> dict[int, int]:
    mapping: dict[int, int] = {}
    for pair in raw.split(","):
        pair = pair.strip()
        if not pair:
            continue
        left, right = pair.split(":", 1)
        mapping[int(left.strip())] = int(right.strip())
    return mapping


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cloud-url", default=os.environ.get("EDGE_CLOUD_URL", "http://127.0.0.1:8100"))
    parser.add_argument("--edge-key", default=os.environ.get("EDGE_KEY", ""))
    parser.add_argument("--local-api-url", default=os.environ.get("EDGE_LOCAL_API_URL", "http://127.0.0.1:8000"))
    parser.add_argument("--table-map", default=os.environ.get("EDGE_TABLE_MAP", ""),
                        help="Ánh xạ cloud_table_id:local_table_id, ví dụ '12:1,13:2'")
    args = parser.parse_args()

    if not args.edge_key:
        print("Thiếu --edge-key hoặc biến môi trường EDGE_KEY.", file=sys.stderr)
        return 1

    cfg = EdgeWorkerConfig(
        cloud_url=args.cloud_url,
        edge_key=args.edge_key,
        local_api_url=args.local_api_url,
        table_map=parse_table_map(args.table_map),
    )
    worker = EdgeHighlightWorker(cfg)
    stop_event = threading.Event()
    signal.signal(signal.SIGINT, lambda *_: stop_event.set())
    try:
        worker.run_forever(stop_event=stop_event)
    finally:
        worker.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
