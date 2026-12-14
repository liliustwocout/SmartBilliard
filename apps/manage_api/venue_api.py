"""API vận hành của một quán: bàn, phiên chơi, thanh toán thủ công, lịch sử, doanh thu hôm nay.

Mọi truy vấn lọc theo venue_id của URL; người dùng chỉ vào được quán của mình (xem require_venue_roles).
Backend là nguồn thời gian, giá và tiền chính thức; client không gửi giờ hay số tiền."""
from datetime import datetime, timedelta, timezone
from typing import Annotated, Callable, Literal
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from apps.manage_api.auth import Principal, audit, utc_naive
from apps.manage_api.billing import quote, voucher_discount
from apps.manage_api.models import BilliardTable, Deposit, Payment, PlaySession, SessionItem, User, Voucher

TableType = Literal["pool", "carom", "snooker", "other"]
MAX_RATE = 10_000_000


class TableCreate(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    table_type: TableType = "pool"
    hourly_rate: int = Field(ge=0, le=MAX_RATE)


class TableUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    table_type: TableType | None = None
    hourly_rate: int | None = Field(default=None, ge=0, le=MAX_RATE)
    status: Literal["ACTIVE", "INACTIVE"] | None = None


MAX_PREPAID = 100_000_000


class OpenBody(BaseModel):
    customer_id: int | None = None
    prepaid: int = Field(0, ge=0, le=MAX_PREPAID)  # tiền khách trả trước tại quầy lúc mở bàn


class PrepaidBody(BaseModel):
    amount: int = Field(ge=0, le=MAX_PREPAID)  # tổng tiền trả trước mới của phiên


class CheckoutBody(BaseModel):
    payment_method: Literal["cash", "transfer"]
    voucher_id: int | None = None


MAX_BACKDATE_HOURS = 24


class StartTimeBody(BaseModel):
    started_at: datetime


class MoveBody(BaseModel):
    table_id: int


class VoidBody(BaseModel):
    reason: str = Field(min_length=3, max_length=200)


def iso(value: datetime | None) -> str | None:
    return value.isoformat() + "Z" if value else None


def build_venue_api(
    get_db: Callable,
    require_venue_roles: Callable,
    now_fn: Callable[[], datetime],
    timezone_name: str,
    on_alert: Callable[..., None] | None = None,
    require_venue_permission: Callable | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api/venues/{venue_id}", tags=["venue"])
    zone = ZoneInfo(timezone_name)
    Db = Annotated[Session, Depends(get_db)]
    Operator = Annotated[Principal, Depends(require_venue_roles("owner", "staff"))]
    OwnerOnly = Annotated[Principal, Depends(require_venue_roles("owner"))]
    perm = require_venue_permission or (lambda _name, **_kw: require_venue_roles("owner", "staff"))
    OperateTables = Annotated[Principal, Depends(perm("operate_tables", require_clock_in=True))]
    ReadTables = Annotated[Principal, Depends(perm("operate_tables"))]
    CheckoutPerm = Annotated[Principal, Depends(perm("checkout", require_clock_in=True))]
    VoidPerm = Annotated[Principal, Depends(perm("void_session"))]
    BackdatePerm = Annotated[Principal, Depends(perm("backdate_session"))]
    TodayRevPerm = Annotated[Principal, Depends(perm("view_today_revenue"))]

    def today_range() -> tuple[datetime, datetime]:
        """Khoảng [00:00, 24:00) hôm nay theo giờ của quán, quy về UTC không múi giờ."""
        local = now_fn().astimezone(zone)
        start = local.replace(hour=0, minute=0, second=0, microsecond=0)
        to_utc = lambda value: value.astimezone(timezone.utc).replace(tzinfo=None)
        return to_utc(start), to_utc(start + timedelta(days=1))

    def table_or_404(db: Session, venue_id: int, table_id: int) -> BilliardTable:
        table = db.get(BilliardTable, table_id)
        if table is None or table.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy bàn.")
        return table

    def session_or_404(db: Session, venue_id: int, session_id: str) -> PlaySession:
        session = db.get(PlaySession, session_id)
        if session is None or session.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy phiên.")
        return session

    def items_sum(db: Session, session_ids: list[str]) -> dict[str, int]:
        if not session_ids:
            return {}
        rows = db.execute(select(SessionItem.session_id, func.sum(SessionItem.unit_price * SessionItem.quantity))
                          .where(SessionItem.session_id.in_(session_ids)).group_by(SessionItem.session_id)).all()
        return {sid: int(total) for sid, total in rows}

    def item_lines(db: Session, session_id: str) -> list[dict]:
        rows = db.scalars(select(SessionItem).where(SessionItem.session_id == session_id).order_by(SessionItem.id)).all()
        return [{"id": i.id, "product_id": i.product_id, "name": i.name_snapshot, "unit_price": i.unit_price,
                 "quantity": i.quantity, "amount": i.unit_price * i.quantity} for i in rows]

    def paid_deposit(db: Session, session: PlaySession) -> int:
        if not session.booking_id:
            return 0
        return db.scalar(select(Deposit.amount).where(Deposit.booking_id == session.booking_id, Deposit.status == "PAID")) or 0

    def voucher_discount_for(voucher: Voucher, table_amount: int, gross: int, rate: int) -> int:
        return voucher_discount(voucher.kind, voucher.value, table_amount, gross, rate)

    def usable_voucher(db: Session, venue_id: int, session: PlaySession, voucher_id: int, now: datetime) -> Voucher:
        voucher = db.get(Voucher, voucher_id)
        if voucher is None or voucher.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy voucher.")
        if session.customer_id is None or voucher.customer_id != session.customer_id:
            raise HTTPException(400, "Voucher này thuộc về khách khác. Hãy gắn đúng khách vào phiên trước.")
        if voucher.status != "UNUSED":
            raise HTTPException(409, "Voucher đã được dùng.")
        if voucher.expires_at <= utc_naive(now):
            raise HTTPException(409, "Voucher đã hết hạn.")
        return voucher

    def available_vouchers(db: Session, session: PlaySession, now: datetime) -> list[dict]:
        if session.customer_id is None:
            return []
        rows = db.scalars(select(Voucher).where(Voucher.customer_id == session.customer_id, Voucher.venue_id == session.venue_id,
                                                Voucher.status == "UNUSED", Voucher.expires_at > utc_naive(now)).order_by(Voucher.expires_at)).all()
        return [{"id": v.id, "code": v.code, "label": v.label, "kind": v.kind, "value": v.value, "expires_at": iso(v.expires_at)} for v in rows]

    def session_view(session: PlaySession, table_name: str | None, now: datetime, items_amount: int = 0,
                     items: list[dict] | None = None, deposit: int = 0, voucher_discount: int = 0,
                     user_names: dict[int, str] | None = None) -> dict:
        end = session.ended_at or utc_naive(now)
        live = quote(session.started_at, end, session.rate_snapshot)
        table_amount = session.table_amount if session.table_amount is not None else live["amount_vnd"]
        items_total = session.items_amount if session.items_amount is not None else items_amount
        view = {
            "id": session.id, "table_id": session.table_id, "table_name": table_name, "status": session.status,
            "started_at": iso(session.started_at), "ended_at": iso(session.ended_at), "rate_snapshot": session.rate_snapshot,
            "customer_id": session.customer_id, "void_reason": session.void_reason,
            "opened_by_id": session.opened_by,
            "closed_by_id": session.closed_by,
            "elapsed_seconds": live["elapsed_seconds"],
            "billable_minutes": session.billable_minutes if session.billable_minutes is not None else live["billable_minutes"],
            "table_amount": table_amount, "items_amount": items_total,
            "voucher_discount": session.voucher_discount if session.voucher_discount is not None else voucher_discount,
            "amount_vnd": session.total_amount if session.total_amount is not None
            else table_amount + items_total - voucher_discount,
        }
        if user_names is not None:
            view["opened_by_name"] = user_names.get(session.opened_by)
            view["closed_by_name"] = user_names.get(session.closed_by) if session.closed_by else None
        if items is not None:
            view["items"] = items
        gross = view["amount_vnd"]
        view["deposit_applied"] = session.deposit_applied if session.deposit_applied is not None else min(deposit, gross)
        view["amount_due"] = gross - view["deposit_applied"]
        prepaid = session.prepaid_amount or 0
        view["prepaid"] = prepaid
        view["collect_now"] = max(0, view["amount_due"] - prepaid)  # quầy thu thêm lúc tính tiền
        view["change_due"] = max(0, prepaid - view["amount_due"])   # quầy trả lại khách
        return view

    def table_view(table: BilliardTable, session: PlaySession | None, now: datetime, items_amount: int = 0, prepaid: int = 0) -> dict:
        view = session_view(session, table.name, now, items_amount, deposit=prepaid) if session else None
        if view is not None:
            view["deposit_paid"] = prepaid  # tiền cọc lịch đặt đã trả (0 nếu không có), để sơ đồ bàn tô màu
        return {"id": table.id, "name": table.name, "table_type": table.table_type, "hourly_rate": table.hourly_rate,
                "status": table.status, "session": view}

    @router.get("/tables")
    def list_tables(venue_id: int, _: Operator, db: Db):
        now = now_fn()
        tables = db.scalars(select(BilliardTable).where(BilliardTable.venue_id == venue_id).order_by(BilliardTable.id)).all()
        active = {s.table_id: s for s in db.scalars(select(PlaySession).where(PlaySession.venue_id == venue_id, PlaySession.status == "ACTIVE"))}
        sums = items_sum(db, [s.id for s in active.values()])
        booking_ids = [s.booking_id for s in active.values() if s.booking_id]
        deposits = dict(db.execute(select(Deposit.booking_id, Deposit.amount)
                                   .where(Deposit.booking_id.in_(booking_ids), Deposit.status == "PAID")).all()) if booking_ids else {}

        def row(t: BilliardTable) -> dict:
            s = active.get(t.id)
            if s is None:
                return table_view(t, None, now)
            return table_view(t, s, now, sums.get(s.id, 0), deposits.get(s.booking_id, 0))
        return {"server_time": iso(utc_naive(now)), "tables": [row(t) for t in tables]}

    @router.post("/tables", status_code=201)
    def create_table(venue_id: int, body: TableCreate, principal: OwnerOnly, db: Db):
        name = body.name.strip()
        if not name:
            raise HTTPException(400, "Tên bàn không được để trống.")
        now = now_fn()
        table = BilliardTable(venue_id=venue_id, name=name, table_type=body.table_type, hourly_rate=body.hourly_rate,
                              created_at=utc_naive(now))
        db.add(table)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Quán đã có bàn trùng tên.")
        audit(db, now, "table_created", actor=principal.user, venue_id=venue_id, target=name, detail={"hourly_rate": body.hourly_rate})
        db.commit()
        return table_view(table, None, now)

    @router.patch("/tables/{table_id}")
    def update_table(venue_id: int, table_id: int, body: TableUpdate, principal: OwnerOnly, db: Db):
        table = table_or_404(db, venue_id, table_id)
        active = db.scalar(select(PlaySession).where(PlaySession.table_id == table.id, PlaySession.status == "ACTIVE"))
        changes: dict = {}
        if body.status == "INACTIVE" and active:
            raise HTTPException(409, "Bàn đang có phiên chơi. Hãy tính tiền hoặc huỷ phiên trước khi ngừng dùng bàn.")
        for field in ("name", "table_type", "hourly_rate", "status"):
            value = getattr(body, field)
            if value is None:
                continue
            value = value.strip() if isinstance(value, str) else value
            if value != getattr(table, field):
                changes[field] = [getattr(table, field), value]
                setattr(table, field, value)
        if changes:
            if "name" in changes and not table.name:
                raise HTTPException(400, "Tên bàn không được để trống.")
            audit(db, now_fn(), "table_updated", actor=principal.user, venue_id=venue_id, target=table.name, detail=changes)
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                raise HTTPException(409, "Quán đã có bàn trùng tên.")
        return table_view(table, active, now_fn())

    @router.post("/tables/{table_id}/open", status_code=201)
    def open_table(venue_id: int, table_id: int, principal: OperateTables, db: Db, body: OpenBody | None = None):
        table = table_or_404(db, venue_id, table_id)
        if table.status != "ACTIVE":
            raise HTTPException(409, "Bàn đang ngừng sử dụng.")
        customer_id = body.customer_id if body else None
        if customer_id is not None:
            customer = db.get(User, customer_id)
            if customer is None or customer.role != "customer" or customer.venue_id != venue_id:
                raise HTTPException(400, "Khách không thuộc quán này.")
        now = now_fn()
        prepaid = body.prepaid if body else 0
        if prepaid > 0 and principal.user.role == "staff" and not principal.permissions.get("checkout", False):
            raise HTTPException(403, "Bạn không có quyền nhận tiền trả trước.")
        session = PlaySession(id=str(uuid4()), venue_id=venue_id, table_id=table.id, customer_id=customer_id,
                              started_at=utc_naive(now), status="ACTIVE", rate_snapshot=table.hourly_rate,
                              opened_by=principal.user.id, prepaid_amount=prepaid)
        db.add(session)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Bàn đang có phiên chơi.")
        audit(db, now, "session_opened", actor=principal.user, venue_id=venue_id, target=table.name,
              detail={"session_id": session.id, "rate": table.hourly_rate, "prepaid": prepaid})
        db.commit()
        return session_view(session, table.name, now)

    @router.patch("/sessions/{session_id}/prepaid")
    def set_session_prepaid(venue_id: int, session_id: str, body: PrepaidBody, principal: CheckoutPerm, db: Db):
        """Quầy ghi lại tổng tiền khách đã trả trước (nộp thêm hoặc sửa nhầm) khi phiên còn đang chơi."""
        session = session_or_404(db, venue_id, session_id)
        if session.status != "ACTIVE":
            raise HTTPException(409, "Chỉ sửa được tiền trả trước của phiên đang chơi.")
        now = now_fn()
        old = session.prepaid_amount or 0
        session.prepaid_amount = body.amount
        table_name = db.get(BilliardTable, session.table_id).name
        audit(db, now, "session_prepaid_changed", actor=principal.user, venue_id=venue_id, target=table_name,
              detail={"session_id": session.id, "from": old, "to": body.amount})
        db.commit()
        return session_view(session, table_name, now, items_sum(db, [session.id]).get(session.id, 0), deposit=paid_deposit(db, session))

    @router.patch("/sessions/{session_id}/start")
    def set_session_start(venue_id: int, session_id: str, body: StartTimeBody, principal: BackdatePerm, db: Db):
        """Chủ quán chỉnh giờ bắt đầu khi quên mở bàn đúng lúc. Chỉ lùi về quá khứ gần, không vượt giờ máy chủ."""
        session = session_or_404(db, venue_id, session_id)
        if session.status != "ACTIVE":
            raise HTTPException(409, "Chỉ chỉnh được giờ của phiên đang chơi.")
        now = now_fn()
        new_start = utc_naive(body.started_at if body.started_at.tzinfo else body.started_at.replace(tzinfo=timezone.utc))
        if new_start > utc_naive(now):
            raise HTTPException(400, "Giờ bắt đầu không được ở tương lai.")
        if new_start < utc_naive(now) - timedelta(hours=MAX_BACKDATE_HOURS):
            raise HTTPException(400, f"Chỉ được lùi giờ bắt đầu tối đa {MAX_BACKDATE_HOURS} giờ.")
        old_start = session.started_at
        claimed = db.execute(update(PlaySession).where(PlaySession.id == session.id, PlaySession.status == "ACTIVE")
                             .values(started_at=new_start))
        if claimed.rowcount != 1:
            db.rollback()
            raise HTTPException(409, "Phiên vừa được chốt, không chỉnh được nữa.")
        table_name = db.get(BilliardTable, session.table_id).name
        audit(db, now, "session_start_changed", actor=principal.user, venue_id=venue_id, target=table_name,
              detail={"session_id": session.id, "from": iso(old_start), "to": iso(new_start)})
        db.commit()
        db.refresh(session)
        if on_alert is not None:
            old_local = old_start.replace(tzinfo=timezone.utc).astimezone(zone).strftime("%H:%M")
            new_local = new_start.replace(tzinfo=timezone.utc).astimezone(zone).strftime("%H:%M")
            on_alert(
                venue_id,
                "SESSION_START_BACKDATED",
                f"Lùi giờ bắt đầu · {table_name}",
                f"{principal.user.display_name} ({principal.user.login}) chỉnh giờ mở bàn từ {old_local} về {new_local}.",
                dedupe_key=f"backdate:{session.id}:{iso(new_start)}",
            )
        return session_view(session, table_name, now, items_sum(db, [session.id]).get(session.id, 0), item_lines(db, session.id))

    @router.post("/sessions/{session_id}/move")
    def move_session(venue_id: int, session_id: str, body: MoveBody, principal: OperateTables, db: Db):
        """Chuyển phiên đang chơi sang một bàn trống. Giữ giờ bắt đầu, giá giờ đã chốt, món và tiền trả trước."""
        session = session_or_404(db, venue_id, session_id)
        if session.status != "ACTIVE":
            raise HTTPException(409, "Chỉ chuyển được phiên đang chơi.")
        target = table_or_404(db, venue_id, body.table_id)
        if target.id == session.table_id:
            raise HTTPException(400, "Phiên đang ở bàn này.")
        if target.status != "ACTIVE":
            raise HTTPException(409, "Bàn đang ngừng sử dụng.")
        source = db.get(BilliardTable, session.table_id)
        now = now_fn()
        try:
            moved = db.execute(update(PlaySession)
                               .where(PlaySession.id == session.id, PlaySession.status == "ACTIVE",
                                      PlaySession.table_id == source.id)
                               .values(table_id=target.id))
        except IntegrityError:  # một phiên ACTIVE mỗi bàn
            db.rollback()
            raise HTTPException(409, f"{target.name} đang có phiên chơi.")
        if moved.rowcount != 1:
            db.rollback()
            raise HTTPException(409, "Phiên vừa thay đổi, hãy tải lại.")
        audit(db, now, "session_moved", actor=principal.user, venue_id=venue_id, target=target.name,
              detail={"session_id": session.id, "from": source.name, "to": target.name, "rate": session.rate_snapshot})
        db.commit()
        db.refresh(session)
        return session_view(session, target.name, now, items_sum(db, [session.id]).get(session.id, 0),
                            item_lines(db, session.id), deposit=paid_deposit(db, session))

    @router.get("/sessions/{session_id}/quote")
    def session_quote(venue_id: int, session_id: str, _: ReadTables, db: Db, voucher_id: int | None = None):
        session = session_or_404(db, venue_id, session_id)
        now = now_fn()
        table_name = db.get(BilliardTable, session.table_id).name
        items_total = items_sum(db, [session.id]).get(session.id, 0)
        discount = 0
        if voucher_id is not None and session.status == "ACTIVE":
            voucher = usable_voucher(db, venue_id, session, voucher_id, now)
            live = quote(session.started_at, utc_naive(now), session.rate_snapshot)["amount_vnd"]
            discount = voucher_discount_for(voucher, live, live + items_total, session.rate_snapshot)
        view = session_view(session, table_name, now, items_total, item_lines(db, session.id), paid_deposit(db, session), discount)
        view["available_vouchers"] = available_vouchers(db, session, now) if session.status == "ACTIVE" else []
        return view

    @router.post("/sessions/{session_id}/checkout")
    def checkout(venue_id: int, session_id: str, body: CheckoutBody, principal: CheckoutPerm, db: Db):
        session = session_or_404(db, venue_id, session_id)
        table_name = db.get(BilliardTable, session.table_id).name
        now = now_fn()
        if session.status == "VOID":
            raise HTTPException(409, "Phiên đã bị huỷ.")
        if session.status == "PAID":  # bấm lặp / thử lại: trả đúng kết quả đã chốt, không tính tiền lần hai
            return {**session_view(session, table_name, now, items=item_lines(db, session.id)), "duplicate": True}
        end = utc_naive(now)
        result = quote(session.started_at, end, session.rate_snapshot)
        voucher = usable_voucher(db, venue_id, session, body.voucher_id, now) if body.voucher_id is not None else None
        # Bước 1: chiếm quyền chốt phiên. Giao dịch giữ khoá ghi của SQLite tới khi commit nên không ai chen món vào được.
        claimed = db.execute(update(PlaySession).where(PlaySession.id == session.id, PlaySession.status == "ACTIVE").values(
            status="PAID", ended_at=end, closed_by=principal.user.id))
        if claimed.rowcount != 1:  # request khác vừa chốt phiên này
            db.rollback()
            db.refresh(session)
            return {**session_view(session, table_name, now, items=item_lines(db, session.id)), "duplicate": True}
        # Bước 2: tính tiền món trong cùng giao dịch rồi chốt các con số.
        items_total = items_sum(db, [session.id]).get(session.id, 0)
        gross = result["amount_vnd"] + items_total
        discount = 0
        if voucher is not None:
            discount = voucher_discount_for(voucher, result["amount_vnd"], gross, session.rate_snapshot)
            used = db.execute(update(Voucher).where(Voucher.id == voucher.id, Voucher.status == "UNUSED").values(
                status="USED", used_session_id=session.id))
            if used.rowcount != 1:  # voucher vừa bị dùng ở nơi khác
                db.rollback()
                raise HTTPException(409, "Voucher đã được dùng.")
        total = gross - discount
        # Tiền cọc (giả lập) đã trả trước được trừ vào hoá đơn; phần cọc thừa được hoàn.
        deposit = db.scalar(select(Deposit).where(Deposit.booking_id == session.booking_id, Deposit.status == "PAID")) if session.booking_id else None
        applied = min(deposit.amount, total) if deposit else 0
        if deposit:
            deposit.status, deposit.applied_amount, deposit.refunded_amount, deposit.settled_at = "APPLIED", applied, deposit.amount - applied, end
        db.execute(update(PlaySession).where(PlaySession.id == session.id).values(
            total_amount=total, table_amount=result["amount_vnd"], items_amount=items_total,
            billable_minutes=result["billable_minutes"], deposit_applied=applied,
            voucher_id=voucher.id if voucher else None, voucher_discount=discount))
        db.add(Payment(session_id=session.id, venue_id=venue_id, method=body.payment_method, amount=total - applied,
                       created_by=principal.user.id, created_at=end))
        audit(db, now, "session_paid", actor=principal.user, venue_id=venue_id, target=table_name,
              detail={"session_id": session.id, "amount": total, "deposit_applied": applied, "prepaid": session.prepaid_amount or 0,
                      "voucher_discount": discount, "table_amount": result["amount_vnd"],
                      "items_amount": items_total, "method": body.payment_method})
        db.commit()
        db.refresh(session)
        return {**session_view(session, table_name, now, items=item_lines(db, session.id)), "duplicate": False}

    @router.post("/sessions/{session_id}/void")
    def void_session(venue_id: int, session_id: str, body: VoidBody, principal: VoidPerm, db: Db):
        session = session_or_404(db, venue_id, session_id)
        if session.status != "ACTIVE":
            raise HTTPException(409, "Chỉ huỷ được phiên đang chơi. Phiên đã thanh toán không huỷ được.")
        now = now_fn()
        session.status, session.ended_at, session.total_amount, session.billable_minutes = "VOID", utc_naive(now), 0, 0
        session.table_amount, session.items_amount = 0, 0
        session.closed_by, session.void_reason = principal.user.id, body.reason.strip()
        table_name = db.get(BilliardTable, session.table_id).name
        audit(db, now, "session_voided", actor=principal.user, venue_id=venue_id, target=table_name,
              detail={"session_id": session.id, "reason": session.void_reason})
        db.commit()
        if on_alert is not None:
            on_alert(
                venue_id,
                "SESSION_VOIDED",
                f"Huỷ phiên chơi · {table_name}",
                f"{principal.user.display_name} ({principal.user.login}) đã huỷ phiên. Lý do: {session.void_reason}",
                dedupe_key=f"void:{session.id}",
            )
        return session_view(session, table_name, now)

    @router.get("/sessions")
    def list_sessions(venue_id: int, principal: Operator, db: Db, status: Literal["ACTIVE", "PAID", "VOID"] | None = None,
                      table_id: int | None = None, staff_id: int | None = None,
                      date_from: str | None = None, date_to: str | None = None,
                      limit: int = 25, offset: int = 0):
        """Lịch sử phiên. Nhân viên chỉ thấy hôm nay (trừ khi có quyền view_reports); chủ quán lọc theo ngày và nhân viên."""
        can_full = principal.user.role == "owner" or principal.permissions.get("view_reports", False)
        if principal.user.role == "staff" and not (can_full or principal.permissions.get("view_today_revenue", False)):
            raise HTTPException(403, "Bạn không có quyền xem lịch sử phiên.")
        query = select(PlaySession).where(PlaySession.venue_id == venue_id)
        if not can_full:
            start, end = today_range()
            query = query.where(PlaySession.started_at >= start, PlaySession.started_at < end)
        else:
            def parse_day(value: str | None, plus: int = 0):
                if not value:
                    return None
                try:
                    local = datetime.fromisoformat(value).replace(tzinfo=zone) + timedelta(days=plus)
                except ValueError:
                    raise HTTPException(400, "Ngày không hợp lệ (định dạng YYYY-MM-DD).")
                return local.astimezone(timezone.utc).replace(tzinfo=None)
            lower, upper = parse_day(date_from), parse_day(date_to, 1)
            if lower:
                query = query.where(PlaySession.started_at >= lower)
            if upper:
                query = query.where(PlaySession.started_at < upper)
            if staff_id is not None:
                query = query.where(or_(PlaySession.opened_by == staff_id, PlaySession.closed_by == staff_id))
        if status:
            query = query.where(PlaySession.status == status)
        if table_id is not None:
            query = query.where(PlaySession.table_id == table_id)
        total = db.scalar(select(func.count()).select_from(query.subquery()))
        rows = db.scalars(query.order_by(PlaySession.started_at.desc()).limit(max(1, min(limit, 100))).offset(max(0, offset))).all()
        names = dict(db.execute(select(BilliardTable.id, BilliardTable.name).where(BilliardTable.venue_id == venue_id)).all())
        uids = {s.opened_by for s in rows} | {s.closed_by for s in rows if s.closed_by}
        user_names = (
            dict(db.execute(select(User.id, User.display_name).where(User.id.in_(uids))).all()) if uids else {}
        )
        now = now_fn()
        return {"total": total, "items": [session_view(s, names.get(s.table_id), now, user_names=user_names) for s in rows]}

    @router.get("/revenue/today")
    def revenue_today(venue_id: int, _: TodayRevPerm, db: Db):
        """Doanh thu hôm nay (phiên đã thanh toán, tính theo giờ chốt). Chủ quán và nhân viên đều xem được."""
        start, end = today_range()
        paid = db.execute(
            select(PlaySession.table_id, func.count(), func.coalesce(func.sum(PlaySession.total_amount), 0))
            .where(PlaySession.venue_id == venue_id, PlaySession.status == "PAID", PlaySession.ended_at >= start, PlaySession.ended_at < end)
            .group_by(PlaySession.table_id)).all()
        names = dict(db.execute(select(BilliardTable.id, BilliardTable.name).where(BilliardTable.venue_id == venue_id)).all())
        return {"date": now_fn().astimezone(zone).date().isoformat(), "total_vnd": sum(r[2] for r in paid),
                "session_count": sum(r[1] for r in paid),
                "by_table": [{"table_id": r[0], "table_name": names.get(r[0]), "sessions": r[1], "amount_vnd": r[2]} for r in paid]}

    return router
