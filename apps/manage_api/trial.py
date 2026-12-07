"""Hộp cát của bản chơi thử: đặt bàn, trận đấu, Elo, highlight, lịch sử chơi của khách mời.

Mọi thứ khách mời tạo ra ở đây nằm trong bảng `guest_trials` (một dòng JSON mỗi khách), KHÔNG vào các bảng
vận hành. Nhờ vậy bảng xếp hạng, lịch đặt, doanh thu và danh sách trận của quán không thể lẫn dữ liệu thử.
Đối thủ, quầy và camera đều là giả lập. Voucher của khách mời là ngoại lệ duy nhất được đụng tới: lượt tính
tiền giả lập đánh dấu voucher (của chính khách mời đó) là đã dùng.

Các hàm trả về đúng hình dạng JSON của API thật để giao diện khách dùng chung."""
import copy
import secrets
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Callable
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.manage_api.auth import Principal, is_guest, utc_naive
from apps.manage_api.billing import quote, voucher_discount
from apps.manage_api.models import (BilliardTable, GuestTrialState, TableQrToken, User, Venue, VenueBookingSettings,
                                    Voucher)
from apps.manage_api.rating import INITIAL_ELO, calculate_elo_update

VIDEO = Path(__file__).parent / "assets" / "trial_highlight.mp4"
VIDEO_SECONDS = 6
VIDEO_PROCESS_SECONDS = 3
KEEP = 20
BOT_ID = -1
BOT_NAME = "Đối thủ máy"
CHALLENGE_ID = "thu-keo"
ACTIVE = ("WAITING", "IN_PROGRESS", "PENDING_CONFIRM")
DEPOSIT = 50000
# (tên, elo, thắng, thua, chuỗi thắng). Dữ liệu mẫu, chỉ khách mời nhìn thấy.
SAMPLE_PLAYERS = (("Cơ thủ mẫu A", 1124, 11, 4, 3), ("Cơ thủ mẫu B", 1058, 7, 5, 1),
                  ("Cơ thủ mẫu C", 1002, 5, 5, 0), ("Cơ thủ mẫu D", 946, 3, 8, 0))
VIRTUAL_TABLES = tuple({"id": -n, "name": f"Bàn thử {n}", "table_type": "pool", "hourly_rate": 60000} for n in (1, 2, 3))


def iso(value: datetime | None) -> str | None:
    return value.isoformat() + "Z" if value else None


def parsed(value: str) -> datetime:
    return datetime.fromisoformat(value.removesuffix("Z"))


def empty_state() -> dict:
    return {"bookings": [], "matches": [], "clips": [], "sessions": [],
            "rating": {"elo": INITIAL_ELO, "matches_played": 0, "wins": 0, "losses": 0, "win_streak": 0, "best_streak": 0}}


def find(rows: list[dict], row_id: str, message: str) -> dict:
    row = next((r for r in rows if r["id"] == row_id), None)
    if row is None:
        raise HTTPException(404, message)
    return row


class GuestTrial:
    def __init__(self, now_fn: Callable[[], datetime], timezone_name: str):
        self.now_fn = now_fn
        self.zone = ZoneInfo(timezone_name)

    def now(self) -> datetime:
        return utc_naive(self.now_fn())

    # ---------------- lưu trữ ----------------
    # ponytail: đọc-sửa-ghi cả dòng JSON, hai request cùng lúc của một khách thì request sau thắng.
    # Đủ cho bản thử một người một máy; cần chặt hơn thì thêm cột phiên bản.
    def load(self, db: Session, user_id: int) -> dict:
        row = db.get(GuestTrialState, user_id)
        return copy.deepcopy(row.data) if row else empty_state()

    def save(self, db: Session, user_id: int, state: dict) -> None:
        for key in ("bookings", "matches", "clips", "sessions"):
            state[key] = state[key][:KEEP]  # dòng mới nằm đầu danh sách
        row = db.get(GuestTrialState, user_id)
        if row is None:
            db.add(GuestTrialState(user_id=user_id, data=state, updated_at=self.now()))
        else:
            row.data, row.updated_at = state, self.now()
        db.commit()

    def tables(self, db: Session, venue_id: int) -> list[dict]:
        """Bàn đang hoạt động của quán thử (chỉ đọc); quán chưa khai bàn thì dùng bàn ảo."""
        rows = db.scalars(select(BilliardTable).where(BilliardTable.venue_id == venue_id, BilliardTable.status == "ACTIVE")
                          .order_by(BilliardTable.id)).all()
        return [{"id": t.id, "name": t.name, "table_type": t.table_type, "hourly_rate": t.hourly_rate} for t in rows] \
            or [dict(t) for t in VIRTUAL_TABLES]

    def table(self, db: Session, venue_id: int, table_id: int) -> dict:
        table = next((t for t in self.tables(db, venue_id) if t["id"] == table_id), None)
        if table is None:
            raise HTTPException(404, "Không tìm thấy bàn.")
        return table

    # ---------------- đặt bàn ----------------
    def deposit_amount(self, db: Session, venue_id: int) -> int:
        row = db.get(VenueBookingSettings, venue_id)
        return (row.deposit_amount if row else 0) or DEPOSIT  # quán không thu cọc vẫn cho thử bước trả cọc

    def availability(self, db: Session, user: User, venue_id: int, day: datetime, durations: tuple[int, ...]) -> dict:
        state = self.load(db, user.id)
        start = day.replace(tzinfo=self.zone)
        window = [iso(v.astimezone(timezone.utc).replace(tzinfo=None)) for v in (start, start + timedelta(days=1))]
        busy = [b for b in state["bookings"] if b["status"] in ("PENDING", "CONFIRMED", "CHECKED_IN")]
        return {
            "server_time": iso(self.now()),
            "settings": {"deposit_amount": self.deposit_amount(db, venue_id), "hold_minutes": 15, "refund_before_minutes": 0,
                         "noshow_grace_minutes": 30, "payment_is_mock": True},
            "durations": list(durations),
            "open_windows": [{"start_at": window[0], "end_at": window[1]}],
            "closed_today": False, "next_open_date": day.date().isoformat(), "hours_text": "Cả ngày (bản chơi thử)",
            "tables": [{**t, "playing_now": False,
                        "busy": [{"start_at": b["start_at"], "end_at": b["end_at"]} for b in busy if b["table_id"] == t["id"]]}
                       for t in self.tables(db, venue_id)],
        }

    def create_booking(self, db: Session, user: User, venue_id: int, table_id: int, start: datetime, minutes: int) -> dict:
        table = self.table(db, venue_id, table_id)
        state = self.load(db, user.id)
        booking = {
            "id": f"thu-{uuid4().hex[:24]}", "table_id": table["id"], "table_name": table["name"], "status": "PENDING",
            "start_at": iso(start), "end_at": iso(start + timedelta(minutes=minutes)), "expires_at": None, "session_id": None,
            "created_at": iso(self.now()), "minutes": minutes, "rate": table["hourly_rate"],
            "deposit": {"amount": self.deposit_amount(db, venue_id), "status": "PENDING", "provider": "mock", "is_mock": True,
                        "applied_amount": 0, "refunded_amount": 0},
        }
        state["bookings"].insert(0, booking)
        self.save(db, user.id, state)
        return booking

    def bookings(self, db: Session, user: User) -> list[dict]:
        return self.load(db, user.id)["bookings"]

    def change_booking(self, db: Session, user: User, venue_id: int, booking_id: str, action: str) -> dict:
        state = self.load(db, user.id)
        booking = find(state["bookings"], booking_id, "Không tìm thấy lịch đặt.")
        deposit = booking["deposit"]
        if action == "pay":
            if booking["status"] != "PENDING":
                raise HTTPException(409, "Lịch đặt này không cần trả cọc.")
            booking["status"], deposit["status"] = "CONFIRMED", "PAID"
        elif action == "cancel":
            if booking["status"] not in ("PENDING", "CONFIRMED"):
                raise HTTPException(409, "Lịch đặt này không huỷ được.")
            paid = deposit["status"] == "PAID"
            booking["status"] = "CANCELLED"
            deposit["status"] = "REFUNDED" if paid else "CANCELLED"
            deposit["refunded_amount"] = deposit["amount"] if paid else 0
        elif action == "check-in":
            if booking["status"] not in ("PENDING", "CONFIRMED"):
                raise HTTPException(409, "Lịch đặt này không nhận bàn được.")
            booking["status"], deposit["status"] = "CHECKED_IN", "PAID"
        elif action == "checkout":
            if booking["session_id"]:
                return booking  # bấm lặp
            if booking["status"] != "CHECKED_IN":
                raise HTTPException(409, "Cần nhận bàn trước khi tính tiền.")
            session = self.play_session(db, user, venue_id, state, booking["table_name"], booking["rate"],
                                        booking["minutes"], deposit["amount"])
            booking["session_id"] = session["id"]
            deposit["status"], deposit["applied_amount"] = "APPLIED", session["deposit_applied"]
            deposit["refunded_amount"] = deposit["amount"] - session["deposit_applied"]
        self.save(db, user.id, state)
        return booking

    # ---------------- lịch sử chơi ----------------
    def play_session(self, db: Session, user: User, venue_id: int, state: dict, table_name: str, rate: int,
                     minutes: int, deposit: int = 0) -> dict:
        """Một lượt chơi đã tính tiền (giả lập); tự dùng một voucher còn hạn của khách mời nếu có."""
        now = self.now()
        started = now - timedelta(minutes=minutes)
        amount = quote(started, now, rate)["amount_vnd"]
        session_id = f"thu-{uuid4().hex[:24]}"
        voucher = db.scalar(select(Voucher).where(Voucher.venue_id == venue_id, Voucher.customer_id == user.id,
                                                  Voucher.status == "UNUSED", Voucher.expires_at > now)
                            .order_by(Voucher.expires_at).limit(1))
        discount = 0
        if voucher is not None:
            discount = voucher_discount(voucher.kind, voucher.value, amount, amount, rate)
            voucher.status, voucher.used_session_id = "USED", session_id
        total = amount - discount
        session = {"id": session_id, "table_name": table_name, "started_at": iso(started), "ended_at": iso(now),
                   "billable_minutes": minutes, "total": total, "deposit_applied": min(deposit, total)}
        state["sessions"].insert(0, session)
        return session

    def free_play(self, db: Session, user: User, venue_id: int) -> dict:
        state = self.load(db, user.id)
        table = self.tables(db, venue_id)[0]
        session = self.play_session(db, user, venue_id, state, table["name"], table["hourly_rate"], 60)
        self.save(db, user.id, state)
        return session

    def sessions(self, db: Session, user: User) -> dict:
        items = self.load(db, user.id)["sessions"]
        return {"total": len(items), "items": items}

    # ---------------- trận đấu ----------------
    def box(self, user: User | None, state: dict) -> dict:
        if user is None:
            return {"id": BOT_ID, "name": BOT_NAME, "is_guest": False, "elo": INITIAL_ELO, "elo_delta": None}
        return {"id": user.id, "name": user.display_name, "is_guest": True, "elo": state["rating"]["elo"], "elo_delta": None}

    def match_view(self, match: dict) -> dict:
        remaining = 0
        if match["status"] == "PENDING_CONFIRM":
            remaining = max(0, int((parsed(match["confirm_deadline_at"]) - self.now()).total_seconds()))
        return {**match, "confirm_remaining_seconds": remaining}

    def new_match(self, venue_id: int, table: dict, player1: dict, *, game_type: str = "pool_8", mode: str = "ranked",
                  race_to: int = 5, open_challenge: bool = True, match_id: str | None = None) -> dict:
        now = self.now()
        return {
            "id": match_id or f"thu-{uuid4().hex[:24]}", "venue_id": venue_id, "table_id": table["id"],
            "table_name": table["name"], "session_id": None, "game_type": game_type, "mode": mode, "race_to": race_to,
            "status": "WAITING", "player1": player1, "player2": None, "score1": 0, "score2": 0, "winner_id": None,
            "submitted_by": None, "submitted_at": None, "confirm_deadline_at": None, "confirmed_by": None,
            "confirm_method": None, "dispute_reason": None, "join_code": secrets.token_hex(3).upper(),
            "open_challenge": open_challenge, "created_at": iso(now), "started_at": None, "ended_at": None,
            "expires_at": iso(now + timedelta(minutes=15)),
        }

    def challenge(self, db: Session, venue_id: int) -> dict:
        """Kèo mở sẵn của đối thủ máy, để khách mời luôn có người để nhận kèo."""
        tables = self.tables(db, venue_id)
        return self.new_match(venue_id, tables[-1], self.box(None, empty_state()), match_id=CHALLENGE_ID)

    def match_state(self, db: Session, user: User) -> dict:
        """Nạp hộp cát và tự chốt trận quá hạn xác nhận, giống máy chủ thật."""
        state = self.load(db, user.id)
        due = [m for m in state["matches"]
               if m["status"] == "PENDING_CONFIRM" and parsed(m["confirm_deadline_at"]) <= self.now()]
        for match in due:
            self.complete(state, user, match, "auto_timeout")
        if due:
            self.save(db, user.id, state)
        return state

    def complete(self, state: dict, user: User, match: dict, method: str) -> None:
        match.update(status="COMPLETED", confirm_method=method, confirm_deadline_at=None, ended_at=iso(self.now()))
        if match["mode"] != "ranked":
            return
        rating = state["rating"]
        won = match["winner_id"] == user.id
        new_elo, delta, _, bot_delta = calculate_elo_update(rating["elo"], rating["matches_played"], INITIAL_ELO, 0,
                                                            "a" if won else "b")
        for side in ("player1", "player2"):
            mine = match[side]["id"] == user.id
            match[side]["elo"] = new_elo if mine else INITIAL_ELO + bot_delta
            match[side]["elo_delta"] = delta if mine else bot_delta
        rating["elo"] = new_elo
        rating["matches_played"] += 1
        rating["wins" if won else "losses"] += 1
        rating["win_streak"] = rating["win_streak"] + 1 if won else 0
        rating["best_streak"] = max(rating["best_streak"], rating["win_streak"])

    def cancel_active(self, state: dict) -> None:
        for match in state["matches"]:
            if match["status"] in ACTIVE:
                match.update(status="CANCELLED", ended_at=iso(self.now()), confirm_deadline_at=None)

    def start(self, match: dict, opponent: dict) -> None:
        match.update(player2=opponent, status="IN_PROGRESS", started_at=iso(self.now()))

    def table_by_code(self, db: Session, user: User, venue_id: int, code: str) -> dict:
        """Không cần QR thật: mã lạ thì mở bàn đầu tiên."""
        tables = self.tables(db, venue_id)
        token = db.scalar(select(TableQrToken).where(TableQrToken.venue_id == venue_id, TableQrToken.code == code.strip()))
        table = next((t for t in tables if token and t["id"] == token.table_id), tables[0])
        state = self.match_state(db, user)
        active = next((m for m in state["matches"] if m["status"] in ACTIVE and m["table_id"] == table["id"]), None)
        return {"table": {k: table[k] for k in ("id", "name", "table_type")},
                "active_match": self.match_view(active) if active else None}

    def open_matches(self, db: Session, user: User, venue_id: int) -> dict:
        state = self.match_state(db, user)
        waiting = [m for m in state["matches"] if m["status"] == "WAITING"]
        busy = any(m["status"] in ACTIVE for m in state["matches"])
        return {"items": [self.match_view(m) for m in (waiting if busy else [self.challenge(db, venue_id)])]}

    def create_match(self, db: Session, user: User, venue_id: int, table_id: int, **options) -> dict:
        table = self.table(db, venue_id, table_id)
        state = self.match_state(db, user)
        self.cancel_active(state)  # bản thử không chặn vì còn trận dở
        match = self.new_match(venue_id, table, self.box(user, state), **options)
        state["matches"].insert(0, match)
        self.save(db, user.id, state)
        return self.match_view(match)

    def accept_challenge(self, db: Session, user: User, venue_id: int) -> dict:
        state = self.match_state(db, user)
        self.cancel_active(state)
        match = {**self.challenge(db, venue_id), "id": f"thu-{uuid4().hex[:24]}"}
        self.start(match, self.box(user, state))
        state["matches"].insert(0, match)
        self.save(db, user.id, state)
        return self.match_view(match)

    def join_by_code(self, db: Session, user: User, venue_id: int, code: str) -> dict:
        """Mã của phòng mình: đối thủ máy vào. Mã bất kỳ khác: vào kèo của đối thủ máy."""
        state = self.match_state(db, user)
        own = next((m for m in state["matches"] if m["status"] == "WAITING" and m["join_code"] == code.strip().upper()), None)
        if own is None:
            return self.accept_challenge(db, user, venue_id)
        return self.change_match(db, user, own["id"], "opponent-join")

    def get_match(self, db: Session, user: User, venue_id: int, match_id: str) -> dict:
        if match_id == CHALLENGE_ID:
            return self.match_view(self.challenge(db, venue_id))
        return self.match_view(find(self.match_state(db, user)["matches"], match_id, "Không tìm thấy trận đấu."))

    def change_match(self, db: Session, user: User, match_id: str, action: str, *, score: tuple[int, int] | None = None,
                     reason: str = "") -> dict:
        state = self.match_state(db, user)
        match = find(state["matches"], match_id, "Không tìm thấy trận đấu.")

        def need(*statuses: str) -> None:
            if match["status"] not in statuses:
                raise HTTPException(409, "Trạng thái trận không cho phép thao tác này.")

        def submit(by: int, s1: int, s2: int) -> None:
            if s1 == s2:
                raise HTTPException(400, "Tỷ số trận đấu không được hoà.")
            winner = match["player1"] if s1 > s2 else match["player2"]
            match.update(score1=s1, score2=s2, winner_id=winner["id"], submitted_by=by, submitted_at=iso(self.now()),
                         confirm_deadline_at=iso(self.now() + timedelta(minutes=5)), status="PENDING_CONFIRM")

        if action == "opponent-join":
            need("WAITING")
            self.start(match, self.box(None, state))
        elif action == "score":
            need("IN_PROGRESS")
            match["score1"], match["score2"] = score
        elif action == "submit":
            need("IN_PROGRESS")
            submit(user.id, *score)
        elif action == "opponent-submit":
            need("IN_PROGRESS")
            s1, s2 = match["score1"], match["score2"]
            race = match["race_to"]
            if s1 == s2 or max(s1, s2) < race:  # chưa ai chạm đích: đối thủ máy thắng cho đủ số ván
                s1, s2 = (race, min(s2, race - 1)) if match["player1"]["id"] == BOT_ID else (min(s1, race - 1), race)
            submit(BOT_ID, s1, s2)
        elif action == "confirm":
            if match["status"] == "COMPLETED":
                return {**self.match_view(match), "duplicate": True}
            need("PENDING_CONFIRM")
            if match["submitted_by"] == user.id:
                raise HTTPException(403, "Người gửi kết quả không thể tự xác nhận; hãy bấm giả lập đối thủ xác nhận.")
            self.complete(state, user, match, "opponent")
        elif action == "opponent-confirm":
            need("PENDING_CONFIRM")
            self.complete(state, user, match, "opponent")
        elif action == "dispute":
            need("PENDING_CONFIRM")
            match.update(status="DISPUTED", dispute_reason=reason.strip(), confirm_deadline_at=None)
        elif action == "staff-resolve":
            need("DISPUTED")
            self.complete(state, user, match, "staff")
        elif action == "cancel":
            need("WAITING", "IN_PROGRESS")
            match.update(status="CANCELLED", ended_at=iso(self.now()))
        self.save(db, user.id, state)
        view = self.match_view(match)
        return {**view, "duplicate": False} if action == "confirm" else view

    def my_matches(self, db: Session, user: User) -> dict:
        state = self.match_state(db, user)
        items = [self.match_view(m) for m in state["matches"]]
        return {"active_match": next((m for m in items if m["status"] in ACTIVE), None),
                "rating": state["rating"], "items": items}

    def leaderboard(self, db: Session, user: User) -> dict:
        rating = self.match_state(db, user)["rating"]
        rows = [{"customer_id": -100 - n, "name": name, "elo": elo, "matches_played": wins + losses, "wins": wins,
                 "losses": losses, "win_streak": streak, "best_streak": streak}
                for n, (name, elo, wins, losses, streak) in enumerate(SAMPLE_PLAYERS)]
        if rating["matches_played"]:
            rows.append({"customer_id": user.id, "name": user.display_name, **rating})
        rows.sort(key=lambda r: (-r["elo"], -r["wins"]))
        items = [{"rank": n + 1, **row} for n, row in enumerate(rows)]
        rank = next((r["rank"] for r in items if r["customer_id"] == user.id), None)
        return {"items": items, "me": {"rank": rank, **rating}, "sample": True}

    # ---------------- highlight ----------------
    def request_clip(self, db: Session, user: User, venue_id: int, table_id: int, match_id: str | None,
                     pre_seconds: int, post_seconds: int) -> dict:
        table = self.table(db, venue_id, table_id)
        state = self.load(db, user.id)
        now = self.now()
        clip = {"id": f"thu-{uuid4().hex[:24]}", "venue_id": venue_id, "table_id": table["id"], "table_name": table["name"],
                "match_id": match_id, "session_id": None, "pre_seconds": pre_seconds, "post_seconds": post_seconds,
                "share_token": None, "error_message": None, "requested_at": iso(now),
                "expires_at": iso(now + timedelta(days=7))}
        state["clips"].insert(0, clip)
        self.save(db, user.id, state)
        return self.clip_view(clip)

    def clip_view(self, clip: dict) -> dict:
        """READY sau vài giây, giả lập thời gian máy tại quán cắt video."""
        done = parsed(clip["requested_at"]) + timedelta(seconds=VIDEO_PROCESS_SECONDS)
        ready = done <= self.now()
        return {**clip, "status": "READY" if ready else "QUEUED",
                "duration_seconds": VIDEO_SECONDS if ready else None,
                "size_bytes": VIDEO.stat().st_size if ready else None,
                "completed_at": iso(done) if ready else None,
                "video_url": f"/api/venues/{clip['venue_id']}/highlights/{clip['id']}/video" if ready else None}

    def clips(self, db: Session, user: User, match_id: str | None = None) -> dict:
        rows = self.load(db, user.id)["clips"]
        return {"items": [self.clip_view(c) for c in rows if match_id is None or c["match_id"] == match_id]}

    def clip_video(self, db: Session, user: User, clip_id: str) -> FileResponse:
        find(self.load(db, user.id)["clips"], clip_id, "Không tìm thấy highlight.")
        return FileResponse(VIDEO, media_type="video/mp4", filename="highlight-choi-thu.mp4")

    def share_clip(self, db: Session, user: User, clip_id: str, enabled: bool) -> dict:
        state = self.load(db, user.id)
        clip = find(state["clips"], clip_id, "Không tìm thấy highlight.")
        # Token mang id khách để tra đúng một dòng khi người khác mở link.
        clip["share_token"] = (clip["share_token"] or f"thu-{user.id}-{secrets.token_urlsafe(12)}") if enabled else None
        self.save(db, user.id, state)
        return self.clip_view(clip)

    def delete_clip(self, db: Session, user: User, clip_id: str) -> dict:
        state = self.load(db, user.id)
        find(state["clips"], clip_id, "Không tìm thấy highlight.")
        state["clips"] = [c for c in state["clips"] if c["id"] != clip_id]
        self.save(db, user.id, state)
        return {"deleted": True, "id": clip_id}

    def shared_clip(self, db: Session, token: str) -> tuple[dict, str] | None:
        """(clip, tên quán) của một link chia sẻ chơi thử; None nếu token không phải của bản thử."""
        parts = token.split("-", 2)
        if len(parts) != 3 or parts[0] != "thu" or not parts[1].isdigit() or len(parts[1]) > 12:
            return None
        user = db.get(User, int(parts[1]))
        if user is None or not is_guest(user):
            return None
        clip = next((c for c in self.load(db, user.id)["clips"] if c["share_token"] == token), None)
        if clip is None or parsed(clip["expires_at"]) <= self.now():
            return None
        venue = db.get(Venue, user.venue_id)
        return clip, f"{venue.name} (bản chơi thử, video minh hoạ)"


def build_trial_api(get_db: Callable, require_venue_roles: Callable, trial: GuestTrial) -> APIRouter:
    """Các nút "giả lập" thay cho quầy và đối thủ. Chỉ tài khoản chơi thử gọi được."""
    router = APIRouter(prefix="/api/venues/{venue_id}/my/trial", tags=["trial"])
    Db = Annotated[Session, Depends(get_db)]

    def guest_only(principal: Annotated[Principal, Depends(require_venue_roles("customer"))]) -> Principal:
        if not is_guest(principal.user):
            raise HTTPException(403, "Chức năng này chỉ có trong bản chơi thử.")
        return principal

    Guest = Annotated[Principal, Depends(guest_only)]

    @router.post("/sessions", status_code=201)
    def free_play(venue_id: int, principal: Guest, db: Db):
        return trial.free_play(db, principal.user, venue_id)

    @router.post("/bookings/{booking_id}/{action}")
    def booking_action(venue_id: int, booking_id: str, action: str, principal: Guest, db: Db):
        if action not in ("check-in", "checkout"):
            raise HTTPException(404, "Không có thao tác này.")
        return trial.change_booking(db, principal.user, venue_id, booking_id, action)

    @router.post("/matches/{match_id}/{action}")
    def match_action(venue_id: int, match_id: str, action: str, principal: Guest, db: Db):
        if action not in ("opponent-join", "opponent-submit", "opponent-confirm", "staff-resolve"):
            raise HTTPException(404, "Không có thao tác này.")
        return trial.change_match(db, principal.user, match_id, action)

    return router
