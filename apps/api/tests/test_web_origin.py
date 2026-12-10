import pytest
from fastapi.testclient import TestClient

from apps.api.config import Settings, parse_web_origins
from apps.api.main import create_app


ALLOWED_ORIGIN = "https://smartbilliard-manage.vercel.app"
EVIL_ORIGIN = "https://evil.example"


def _make_client(tmp_path, *, web_origins=(), camera_source="0"):
    settings = Settings(
        database_url=f"sqlite:///{tmp_path / 'web_origin.db'}",
        zones_config=str(tmp_path / "zones.json"),
        web_origins=web_origins,
        camera_source=camera_source,
    )
    return TestClient(create_app(settings), base_url="http://127.0.0.1")


def test_parse_web_origins_normalizes_and_rejects_wildcard(monkeypatch):
    assert parse_web_origins(" https://a.example/ , http://127.0.0.1:5174/ , ") == (
        "https://a.example",
        "http://127.0.0.1:5174",
    )
    with pytest.raises(ValueError):
        parse_web_origins("*")
    with pytest.raises(ValueError):
        parse_web_origins("https://a.example, *")
    with pytest.raises(ValueError):
        Settings(web_origins=("*",))

    monkeypatch.setenv("CAMERA_AI_WEB_ORIGINS", f" {ALLOWED_ORIGIN}/ , http://localhost:5174 ")
    loaded = Settings.from_env()
    assert loaded.web_origins == (ALLOWED_ORIGIN, "http://localhost:5174")


def test_configured_origin_allows_cors_and_writes(tmp_path, monkeypatch):
    with _make_client(tmp_path, web_origins=(ALLOWED_ORIGIN,)) as client:
        monkeypatch.setattr(client.app.state.runner, "switch_source", lambda src: True)

        preflight = client.options(
            "/api/camera/webcam",
            headers={
                "Origin": ALLOWED_ORIGIN,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        assert preflight.status_code == 200
        assert preflight.headers.get("access-control-allow-origin") == ALLOWED_ORIGIN
        assert preflight.headers.get("access-control-allow-credentials") != "true"

        post_res = client.post("/api/camera/webcam", headers={"Origin": ALLOWED_ORIGIN})
        assert post_res.status_code == 200
        assert post_res.headers.get("access-control-allow-origin") == ALLOWED_ORIGIN
        assert post_res.json()["success"] is True

        get_res = client.get("/api/dashboard", headers={"Origin": ALLOWED_ORIGIN})
        assert get_res.status_code == 200
        assert get_res.headers.get("access-control-allow-origin") == ALLOWED_ORIGIN


def test_untrusted_origin_is_rejected_for_writes_and_has_no_cors_header(tmp_path):
    with _make_client(tmp_path, web_origins=(ALLOWED_ORIGIN,)) as client:
        post_res = client.post("/api/camera/webcam", headers={"Origin": EVIL_ORIGIN})
        assert post_res.status_code == 403
        assert "access-control-allow-origin" not in post_res.headers

        get_res = client.get("/api/dashboard", headers={"Origin": EVIL_ORIGIN})
        assert get_res.status_code == 200
        assert "access-control-allow-origin" not in get_res.headers


def test_unconfigured_web_origins_rejects_vercel_post(tmp_path):
    with _make_client(tmp_path, web_origins=()) as client:
        post_res = client.post("/api/camera/webcam", headers={"Origin": ALLOWED_ORIGIN})
        assert post_res.status_code == 403

        get_res = client.get("/api/dashboard", headers={"Origin": ALLOWED_ORIGIN})
        assert get_res.status_code == 200
        assert "access-control-allow-origin" not in get_res.headers


def test_camera_webcam_selects_source_from_settings(tmp_path, monkeypatch):
    seen_file: list[str] = []
    with _make_client(tmp_path, camera_source="data/recordings/demo.mp4") as client:
        def fake_switch(src):
            seen_file.append(src)
            return True

        monkeypatch.setattr(client.app.state.runner, "switch_source", fake_switch)
        res = client.post("/api/camera/webcam")
        assert res.status_code == 200
        assert res.json() == {"success": True, "status": "STOPPED"}
        assert seen_file == ["0"]

    seen_index: list[str] = []
    with _make_client(tmp_path, camera_source="2") as client:
        def fake_switch_index(src):
            seen_index.append(src)
            return True

        monkeypatch.setattr(client.app.state.runner, "switch_source", fake_switch_index)
        res = client.post("/api/camera/webcam")
        assert res.status_code == 200
        assert res.json()["success"] is True
        assert seen_index == ["2"]

    seen_rtsp: list[str] = []
    with _make_client(tmp_path, camera_source="rtsp://127.0.0.1:554/stream") as client:
        def fake_switch_rtsp(src):
            seen_rtsp.append(src)
            return False

        monkeypatch.setattr(client.app.state.runner, "switch_source", fake_switch_rtsp)
        res = client.post("/api/camera/webcam")
        assert res.status_code == 200
        assert res.json()["success"] is False
        assert seen_rtsp == ["rtsp://127.0.0.1:554/stream"]
