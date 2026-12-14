"""Chuyển bàn: phiên đang chơi sang bàn trống, giữ nguyên giờ bắt đầu, giá đã chốt, món và tiền trả trước."""
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.manage_api.models import AuditLog
from apps.manage_api.tests.test_booking import p, v  # noqa: F401  (fixture dùng chung)


def opened(p, table="table", prepaid=0):
    response = p["staff"].post(v(p, f"/tables/{p[table]['id']}/open"), json={"prepaid": prepaid})
    assert response.status_code == 201, response.text
    return response.json()


def move(p, session_id, table_id, who="staff"):
    return p[who].post(v(p, f"/sessions/{session_id}/move"), json={"table_id": table_id})


def table_row(p, table_id):
    return next(t for t in p["staff"].get(v(p, "/tables")).json()["tables"] if t["id"] == table_id)


def test_move_keeps_time_rate_items_and_prepaid(p):
    session = opened(p, prepaid=20000)
    product = p["owner"].post(v(p, "/products"), json={"name": "Nước suối", "price": 10000})
    assert product.status_code == 201, product.text
    assert p["staff"].post(v(p, f"/sessions/{session['id']}/items"), json={"product_id": product.json()["id"], "quantity": 2}).status_code in (200, 201)
    # Bàn mới đắt hơn: giá giờ vẫn giữ như lúc mở bàn.
    assert p["owner"].patch(v(p, f"/tables/{p['table2']['id']}"), json={"hourly_rate": 90000}).status_code == 200
    p["clock"].advance(minutes=30)

    moved = move(p, session["id"], p["table2"]["id"])
    assert moved.status_code == 200, moved.text
    body = moved.json()
    assert body["id"] == session["id"] and body["table_id"] == p["table2"]["id"] and body["table_name"] == "Bàn 2"
    assert body["started_at"] == session["started_at"] and body["prepaid"] == 20000

    assert table_row(p, p["table"]["id"])["session"] is None
    assert table_row(p, p["table2"]["id"])["session"]["id"] == session["id"]
    quote = p["staff"].get(v(p, f"/sessions/{session['id']}/quote")).json()
    assert (quote["rate_snapshot"], quote["items_amount"], quote["table_amount"]) == (60000, 20000, 30000)

    # Bàn cũ mở lại được cho khách khác.
    assert opened(p)["table_id"] == p["table"]["id"]
    with Session(p["app"].state.engine) as db:
        entry = db.scalar(select(AuditLog).where(AuditLog.action == "session_moved"))
        assert entry.target == "Bàn 2" and entry.detail["from"] == "Bàn 1" and entry.detail["session_id"] == session["id"]


def test_cannot_move_onto_a_busy_inactive_or_same_table(p):
    first = opened(p)
    opened(p, table="table2")
    busy = move(p, first["id"], p["table2"]["id"])
    assert busy.status_code == 409 and "Bàn 2" in busy.json()["detail"]
    assert move(p, first["id"], p["table"]["id"]).status_code == 400
    third = p["owner"].post(v(p, "/tables"), json={"name": "Bàn 3", "hourly_rate": 50000}).json()
    assert p["owner"].patch(v(p, f"/tables/{third['id']}"), json={"status": "INACTIVE"}).status_code == 200
    assert move(p, first["id"], third["id"]).status_code == 409
    assert table_row(p, p["table"]["id"])["session"]["id"] == first["id"]


def test_cannot_move_finished_or_foreign_sessions(p):
    session = opened(p)
    assert p["staff"].post(v(p, f"/sessions/{session['id']}/checkout"), json={"payment_method": "cash"}).status_code == 200
    assert move(p, session["id"], p["table2"]["id"]).status_code == 409
    other = opened(p)
    foreign = p["owner_b"].post(v(p, "/tables", "b"), json={"name": "B1", "hourly_rate": 1}).json()
    assert move(p, other["id"], foreign["id"]).status_code == 404
    assert p["owner_b"].post(f"/api/venues/{p['b']}/sessions/{other['id']}/move", json={"table_id": foreign["id"]}).status_code == 404
