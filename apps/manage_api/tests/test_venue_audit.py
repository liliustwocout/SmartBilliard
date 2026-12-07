from fastapi.testclient import TestClient

from apps.manage_api.tests.test_match import FakeClock, csrf, setup_venue_and_players


def test_owner_reads_only_own_venue_log_without_guest_rows(tmp_path):
    env = setup_venue_and_players(tmp_path, FakeClock(), guest_slug="clb-co-thu")
    vid = env["vid"]
    c_owner, _ = env["owner"]
    c_p1, _ = env["p1"]
    TestClient(env["app"], base_url="http://127.0.0.1").post("/api/auth/guest", json={"nickname": "Khách Thử"})

    rows = c_owner.get(f"/api/venues/{vid}/audit?limit=500").json()
    assert rows and all(r["venue_id"] == vid and r["detail"] == {} for r in rows)
    assert not any((r["actor_login"] or "").startswith("guest-") or r["action"] == "guest_joined" for r in rows)
    assert "admin" not in {r["actor_login"] for r in rows}
    assert c_owner.get(f"/api/venues/{vid + 1}/audit").status_code == 404
    assert c_p1.get(f"/api/venues/{vid}/audit").status_code == 403


def test_temporary_password_change_needs_no_current_password(tmp_path):
    env = setup_venue_and_players(tmp_path, FakeClock())
    vid = env["vid"]
    c_owner, owner = env["owner"]
    created = c_owner.post(
        f"/api/venues/{vid}/staff", json={"login": "nhan-vien-moi", "display_name": "Nhân viên mới"}, headers=csrf(c_owner, owner),
    ).json()
    temp = created["temp_password"]

    c_staff = TestClient(env["app"], base_url="http://127.0.0.1")
    staff = c_staff.post("/api/auth/login", json={"login": "nhan-vien-moi", "password": temp}).json()
    assert staff["must_change_password"] is True
    url = "/api/auth/change-password"
    assert c_staff.post(url, json={"new_password": temp}, headers=csrf(c_staff, staff)).status_code == 400
    assert c_staff.post(url, json={"new_password": "Mat-khau-moi-2026"}, headers=csrf(c_staff, staff)).status_code == 200
    # Đã có mật khẩu riêng thì đổi lại vẫn phải nhập mật khẩu hiện tại.
    assert c_staff.post(url, json={"new_password": "Mat-khau-khac-2026"}, headers=csrf(c_staff, staff)).status_code == 400
