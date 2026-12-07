"""Edge worker client chạy tại máy ở quán: poll job Highlight từ Cloud, cắt ở Local và upload MP4."""
from __future__ import annotations

from dataclasses import dataclass, field
import logging
import time
from typing import Any
from urllib.parse import urlencode

import httpx

logger = logging.getLogger("smartbilliard.edge_highlight")


@dataclass(frozen=True)
class EdgeWorkerConfig:
    cloud_url: str
    edge_key: str
    local_api_url: str = "http://127.0.0.1:8000"
    table_map: dict[int, int] = field(default_factory=dict)
    poll_interval_seconds: float = 2.0
    max_backoff_seconds: float = 30.0
    export_timeout_seconds: float = 45.0


def mask_edge_key(key: str) -> str:
    if len(key) <= 10:
        return "***"
    return f"{key[:8]}...{key[-4:]}"


class EdgeHighlightWorker:
    """Kết nối 1 chiều outbound từ Mini PC tại quán tới Cloud `manage_api`."""

    def __init__(
        self,
        config: EdgeWorkerConfig,
        *,
        cloud_client: httpx.Client | None = None,
        local_client: httpx.Client | None = None,
    ) -> None:
        self.config = config
        self._cloud_base = config.cloud_url.rstrip("/")
        self._local_base = config.local_api_url.rstrip("/")
        self._owns_clients = cloud_client is None and local_client is None
        self._cloud = cloud_client or httpx.Client(base_url=self._cloud_base, timeout=30.0)
        self._local = local_client or httpx.Client(base_url=self._local_base, timeout=30.0)
        self._headers = {"Authorization": f"Bearer {config.edge_key}"}

    def close(self) -> None:
        if self._owns_clients:
            self._cloud.close()
            self._local.close()

    def resolve_local_table_id(self, cloud_table_id: int) -> int:
        if self.config.table_map:
            if cloud_table_id not in self.config.table_map:
                raise ValueError(f"Bàn #{cloud_table_id} chưa được ánh xạ sang bàn camera cục bộ.")
            return int(self.config.table_map[cloud_table_id])
        return int(cloud_table_id)

    def poll_once(self) -> dict[str, Any] | None:
        resp = self._cloud.get("/api/edge/highlight-jobs", headers=self._headers)
        resp.raise_for_status()
        return resp.json().get("job")

    def process_job(self, job: dict[str, Any]) -> dict[str, Any]:
        job_id = str(job["id"])
        cloud_table_id = int(job["table_id"])
        try:
            local_table_id = self.resolve_local_table_id(cloud_table_id)
            cap = self._local.post(
                "/api/highlights/capture",
                json={
                    "table_id": local_table_id,
                    "pre_seconds": float(job.get("pre_seconds", 20)),
                    "post_seconds": float(job.get("post_seconds", 3)),
                },
            )
            if cap.status_code >= 400:
                detail = cap.json().get("detail", cap.text) if cap.headers.get("content-type", "").startswith("application/json") else cap.text
                raise RuntimeError(f"Local capture lỗi ({cap.status_code}): {detail}")

            local_clip = cap.json()
            local_clip_id = local_clip["id"]

            deadline = time.monotonic() + self.config.export_timeout_seconds
            ready_item: dict[str, Any] | None = None
            while time.monotonic() < deadline:
                items = self._local.get(f"/api/highlights?table_id={local_table_id}&limit=20").json().get("items", [])
                hit = next((x for x in items if x["id"] == local_clip_id), None)
                if hit:
                    if hit["status"] == "READY":
                        ready_item = hit
                        break
                    if hit["status"] == "FAILED":
                        raise RuntimeError(hit.get("error_message") or "Xuất MP4 cục bộ thất bại.")
                time.sleep(0.5)

            if ready_item is None:
                raise RuntimeError("Quá thời gian chờ máy cục bộ xuất video Highlight.")

            video_resp = self._local.get(f"/api/highlights/{local_clip_id}/video")
            video_resp.raise_for_status()

            qs = ""
            if ready_item.get("duration_seconds") is not None:
                qs = "?" + urlencode({"duration_seconds": ready_item["duration_seconds"]})
            up = self._cloud.post(
                f"/api/edge/highlight-jobs/{job_id}/upload{qs}",
                content=video_resp.content,
                headers={**self._headers, "Content-Type": "video/mp4"},
            )
            up.raise_for_status()
            return up.json()
        except Exception as err:
            msg = str(err)[:190]
            logger.warning("Job highlight %s thất bại (%s): %s", job_id, mask_edge_key(self.config.edge_key), msg)
            try:
                self._cloud.post(
                    f"/api/edge/highlight-jobs/{job_id}/fail",
                    json={"error_message": msg},
                    headers=self._headers,
                )
            except Exception:
                pass
            raise

    def run_forever(self, stop_event=None) -> None:
        backoff = self.config.poll_interval_seconds
        while not (stop_event and stop_event.is_set()):
            try:
                job = self.poll_once()
                backoff = self.config.poll_interval_seconds
                if job is not None:
                    self.process_job(job)
                    continue
            except Exception as err:
                logger.warning("Lỗi kết nối Edge worker (%s): %s", mask_edge_key(self.config.edge_key), err)
                backoff = min(self.config.max_backoff_seconds, max(self.config.poll_interval_seconds, backoff * 2))
            time.sleep(backoff)
