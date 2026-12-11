"""Tiền khách trả trước tại quầy: không đổi hoá đơn, chỉ đổi phần thu thêm / trả lại lúc tính tiền."""
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from apps.manage_api.models import AuditLog, Payment
from apps.manage_api.schema_upgrade import _add_missing_columns
from apps.manage_api.tests.test_booking import p, v  # noqa: F401  (fixture dùng chung)


def opened(p, prepaid=None):
    body = {} if prepaid is None else {"prepaid": prepaid}
    response = p["staff"].post(v(p, f"/tables/{p['table']['id']}/open"), json=body)
    assert response.status_code == 201, response.text
    return response.json()


def test_prepaid_is_kept_on_the_session_and_split_at_checkout(p):
    session = opened(p, 50000)
    assert session["prepaid"] == 50000 and session["collect_now"] == 0
    p["clock"].advance(minutes=30)  # 30 phút × 60.000/giờ = 30.000
    quote = p["staff"].get(v(p, f"/sessions/{session['id']}/quote")).json()
    assert (quote["amount_due"], quote["prepaid"], quote["collect_now"], quote["change_due"]) == (30000, 50000, 0, 20000)
    row = next(t for t in p["staff"].get(v(p, "/tables")).json()["tables"] if t["id"] == p["table"]["id"])
    assert row["session"]["prepaid"] == 50000 and row["session"]["deposit_paid"] == 0

    lowered = p["staff"].patch(v(p, f"/sessions/{session['id']}/prepaid"), json={"amount": 20000})
    assert lowered.status_code == 200 and lowered.json()["collect_now"] == 10000

    paid = p["staff"].post(v(p, f"/sessions/{session['id']}/checkout"), json={"payment_method": "cash"}).json()
    assert (paid["amount_vnd"], paid["prepaid"], paid["collect_now"], paid["change_due"]) == (30000, 20000, 10000, 0)
    with Session(p["app"].state.engine) as db:
        assert db.scalar(select(Payment.amount).where(Payment.session_id == session["id"])) == 30000  # quầy giữ đủ 30.000
        actions = list(db.scalars(select(AuditLog.action).where(AuditLog.action == "session_prepaid_changed")))
        assert actions == ["session_prepaid_changed"]
    assert p["staff"].get(v(p, "/revenue/today")).json()["total_vnd"] == 30000  # doanh thu không đổi vì trả trước
    invoice = p["staff"].get(v(p, f"/sessions/{session['id']}/invoice")).json()
    assert invoice["prepaid"] == 20000 and invoice["total"] == 30000
    assert p["staff"].patch(v(p, f"/sessions/{session['id']}/prepaid"), json={"amount": 0}).status_code == 409


def test_prepaid_defaults_to_zero_and_rejects_bad_amounts(p):
    assert p["staff"].post(v(p, f"/tables/{p['table']['id']}/open"), json={"prepaid": -1}).status_code == 422
    session = opened(p)
    assert session["prepaid"] == 0 and session["change_due"] == 0
    assert p["staff"].patch(v(p, f"/sessions/{session['id']}/prepaid"), json={"amount": -5}).status_code == 422


def test_old_database_gets_the_prepaid_column_without_losing_rows(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    with engine.begin() as conn:
        conn.exec_driver_sql("CREATE TABLE play_sessions (id VARCHAR(36) PRIMARY KEY, rate_snapshot INTEGER)")
        conn.exec_driver_sql("INSERT INTO play_sessions VALUES ('s1', 60000)")
    with engine.connect() as conn:
        _add_missing_columns(conn)
        _add_missing_columns(conn)  # chạy lại không lỗi
        assert conn.exec_driver_sql("SELECT id, rate_snapshot, prepaid_amount FROM play_sessions").all() == [("s1", 60000, 0)]
