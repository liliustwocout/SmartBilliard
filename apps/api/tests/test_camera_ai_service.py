from scripts.camera_ai_service import DEFAULT_WEB_ORIGINS, ROOT, alert_env, service_env


def test_service_env_defaults_and_safety_flags():
    base: dict[str, str] = {}
    env = service_env(base)

    assert base == {}
    assert env["DATABASE_URL"] == f"sqlite:///{(ROOT / 'data' / 'camera_ai.db').as_posix()}"
    assert "\\" not in env["DATABASE_URL"]
    assert env["CAMERA_SOURCE"] == "0"
    assert env["TABLE_COUNT"] == "8"
    assert env["CAMERA_AI_WEB_ORIGINS"] == DEFAULT_WEB_ORIGINS
    assert env["AUTO_OPEN_ENABLED"] == "false"
    assert env["CAMERA_ENABLED"] == "false"


def test_service_env_forces_auto_open_and_camera_off_and_preserves_existing_values():
    base = {
        "AUTO_OPEN_ENABLED": "true",
        "CAMERA_ENABLED": "true",
        "CAMERA_SOURCE": "2",
        "TABLE_COUNT": "6",
        "DATABASE_URL": "sqlite:///custom/camera.db",
        "CAMERA_AI_WEB_ORIGINS": "https://custom.example",
    }
    env = service_env(base)

    assert env["AUTO_OPEN_ENABLED"] == "false"
    assert env["CAMERA_ENABLED"] == "false"
    assert env["CAMERA_SOURCE"] == "2"
    assert env["TABLE_COUNT"] == "6"
    assert env["DATABASE_URL"] == "sqlite:///custom/camera.db"
    assert env["CAMERA_AI_WEB_ORIGINS"] == "https://custom.example"


def test_alert_env_filters_only_non_empty_alert_keys_and_auto_enables(tmp_path):
    env_file = tmp_path / ".env"
    env_file.write_text(
        "\n".join(
            [
                "DATABASE_URL=sqlite:///other.db",
                "AUTO_OPEN_ENABLED=true",
                "CAMERA_SOURCE=rtsp://user:pass@127.0.0.1/stream",
                "SECRET_KEY=do-not-read",
                "ALERT_TELEGRAM_BOT_TOKEN=fake-bot-token",
                "ALERT_TELEGRAM_CHAT_ID=123456789",
                "ALERT_EMPTY=",
                "ALERT_SPACES=   ",
                "ALERT_INCLUDE_SNAPSHOT=true",
            ]
        ),
        encoding="utf-8",
    )

    result = alert_env(env_file)

    assert result == {
        "ALERT_TELEGRAM_BOT_TOKEN": "fake-bot-token",
        "ALERT_TELEGRAM_CHAT_ID": "123456789",
        "ALERT_INCLUDE_SNAPSHOT": "true",
        "ALERT_ENABLED": "true",
    }
    assert "DATABASE_URL" not in result
    assert "AUTO_OPEN_ENABLED" not in result
    assert "SECRET_KEY" not in result
    assert "ALERT_EMPTY" not in result
    assert "ALERT_SPACES" not in result


def test_alert_env_respects_explicit_disabled_and_partial_telegram_config(tmp_path):
    disabled_file = tmp_path / "disabled.env"
    disabled_file.write_text(
        "ALERT_TELEGRAM_BOT_TOKEN=tok\nALERT_TELEGRAM_CHAT_ID=999\nALERT_ENABLED=false\n",
        encoding="utf-8",
    )
    assert alert_env(disabled_file) == {
        "ALERT_TELEGRAM_BOT_TOKEN": "tok",
        "ALERT_TELEGRAM_CHAT_ID": "999",
        "ALERT_ENABLED": "false",
    }

    partial_file = tmp_path / "partial.env"
    partial_file.write_text("ALERT_TELEGRAM_BOT_TOKEN=tok\nALERT_TELEGRAM_CHAT_ID=\n", encoding="utf-8")
    assert alert_env(partial_file) == {"ALERT_TELEGRAM_BOT_TOKEN": "tok"}

    assert alert_env(tmp_path / "missing.env") == {}
