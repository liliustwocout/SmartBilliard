"""Kiểm thử EdgeHighlightWorker: ánh xạ bàn, gọi capture cục bộ, upload MP4 và ẩn key."""
import secrets

import httpx

from services.highlight.edge_client import EdgeHighlightWorker, EdgeWorkerConfig, mask_edge_key


def test_mask_edge_key():
    assert mask_edge_key("sb_edge_1234567890abcdef") == "sb_edge_...cdef"
    assert mask_edge_key("short") == "***"


def test_edge_worker_polls_captures_and_uploads():
    uploaded: dict[str, bytes] = {}
    captured_payloads: list[dict] = []
    edge_key = f"sb_edge_{secrets.token_hex(8)}"

    def cloud_handler(request: httpx.Request) -> httpx.Response:
        assert request.headers.get("Authorization") == f"Bearer {edge_key}"
        if request.url.path == "/api/edge/highlight-jobs":
            return httpx.Response(
                200,
                json={"job": {"id": "job-1", "venue_id": 1, "table_id": 12, "pre_seconds": 20, "post_seconds": 0}},
            )
        if request.url.path == "/api/edge/highlight-jobs/job-1/upload":
            uploaded["bytes"] = request.content
            uploaded["query"] = str(request.url.query)
            return httpx.Response(200, json={"id": "job-1", "status": "READY", "size_bytes": len(request.content)})
        return httpx.Response(404)

    def local_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/highlights/capture":
            import json
            captured_payloads.append(json.loads(request.content.decode()))
            return httpx.Response(202, json={"id": "local-99", "table_id": 2, "status": "PROCESSING"})
        if request.url.path == "/api/highlights":
            return httpx.Response(
                200,
                json={"items": [{"id": "local-99", "status": "READY", "duration_seconds": 19.8}]},
            )
        if request.url.path == "/api/highlights/local-99/video":
            return httpx.Response(200, content=b"\x00\x00\x00\x18ftypmp42demo")
        return httpx.Response(404)

    worker = EdgeHighlightWorker(
        EdgeWorkerConfig(
            cloud_url="http://cloud.local",
            edge_key=edge_key,
            local_api_url="http://local.local",
            table_map={12: 2},
        ),
        cloud_client=httpx.Client(base_url="http://cloud.local", transport=httpx.MockTransport(cloud_handler)),
        local_client=httpx.Client(base_url="http://local.local", transport=httpx.MockTransport(local_handler)),
    )

    job = worker.poll_once()
    assert job is not None
    res = worker.process_job(job)
    assert res["status"] == "READY"
    assert captured_payloads == [{"table_id": 2, "pre_seconds": 20.0, "post_seconds": 0.0}]
    assert uploaded["bytes"][4:8] == b"ftyp"
    assert b"duration_seconds=19.8" in uploaded["query"]
