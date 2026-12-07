"""QR Matching & Xếp hạng Elo theo từng quán.

Mọi thời điểm chốt/hết hạn do backend quyết định theo clock của máy chủ.
Độc lập hoàn toàn với tính tiền phiên chơi (`PlaySession`), chỉ tham chiếu `session_id` nếu bàn đang mở."""
import secrets
from datetime import datetime, timedelta, timezone
from typing import Annotated, Callable, Literal
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from apps.manage_api.auth import Principal, audit, is_guest, utc_naive
from apps.manage_api.models import (
    BilliardTable,
    Match,
    MatchRatingLedger,
    PlaySession,
    PlayerRating,
    TableQrToken,
    User,
    Venue,
)
from apps.manage_api.rating import INITIAL_ELO, MAX_RANKED_PAIR_PER_DAY, calculate_elo_update
from apps.manage_api.trial import CHALLENGE_ID, GuestTrial

GameType = Literal["pool_8", "pool_9", "pool_10", "carom", "snooker"]
MatchMode = Literal["ranked", "friendly"]

WAIT_MINUTES = 15
CONFIRM_MINUTES = 5
JOIN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
ACTIVE_STATUSES = ("WAITING", "IN_PROGRESS", "PENDING_CONFIRM")


class CreateMatchBody(BaseModel):
    table_id: int
    game_type: GameType = "pool_8"
    mode: MatchMode = "ranked"
    race_to: int = Field(default=5, ge=1, le=21)
    open_challenge: bool = False


class JoinByCodeBody(BaseModel):
    join_code: str = Field(min_length=4, max_length=10)


class ScoreBody(BaseModel):
    score1: int = Field(ge=0, le=99)
    score2: int = Field(ge=0, le=99)


class DisputeBody(BaseModel):
    reason: str = Field(min_length=2, max_length=200)


class ResolveMatchBody(BaseModel):
    action: Literal["complete", "cancel"]
    score1: int | None = Field(default=None, ge=0, le=99)
    score2: int | None = Field(default=None, ge=0, le=99)
    reason: str = Field(default="", max_length=200)


def iso(value: datetime | None) -> str | None:
    return value.isoformat() + "Z" if value else None


def _new_qr_code() -> str:
    return secrets.token_urlsafe(9).replace("-", "").replace("_", "")[:12]


def _new_join_code() -> str:
    return "".join(secrets.choice(JOIN_ALPHABET) for _ in range(6))


def build_match_api(
    get_db: Callable,
    require_venue_roles: Callable,
    now_fn: Callable[[], datetime],
    timezone_name: str,
def build_match_api(
    get_db: Callable,
    require_venue_roles: Callable,
    now_fn: Callable[[], datetime],
    timezone_name: str,
    guest_venue_slug: str | None,
    trial: GuestTrial,
    on_alert: Callable[..., None] | None = None,
) -> tuple[APIRouter, APIRouter]:
) -> tuple[APIRouter, APIRouter]:
    router = APIRouter(prefix="/api/venues/{venue_id}", tags=["matches"])
    public = APIRouter(prefix="/api/public", tags=["public"])
    zone = ZoneInfo(timezone_name)
    guest_slug = guest_venue_slug.strip().lower() or None if guest_venue_slug else None

    Db = Annotated[Session, Depends(get_db)]
    Customer = Annotated[Principal, Depends(require_venue_roles("customer"))]
    Operator = Annotated[Principal, Depends(require_venue_roles("owner", "staff"))]
    OwnerOnly = Annotated[Principal, Depends(require_venue_roles("owner"))]
    VenueMember = Annotated[Principal, Depends(require_venue_roles("owner", "staff", "customer"))]

    def local_day_bounds(now: datetime) -> tuple[datetime, datetime]:
        local = now.astimezone(zone)
        start = local.replace(hour=0, minute=0, second=0, microsecond=0)
        to_utc = lambda v: v.astimezone(timezone.utc).replace(tzinfo=None)
        return to_utc(start), to_utc(start + timedelta(days=1))

    def ensure_table_qr(db: Session, venue_id: int, table_id: int, now: datetime) -> TableQrToken:
        token = db.get(TableQrToken, table_id)
        if token is not None:
            return token
        for _ in range(5):
            candidate = TableQrToken(
                table_id=table_id,
                venue_id=venue_id,
                code=_new_qr_code(),
                rotated_at=utc_naive(now),
            )
            db.add(candidate)
            try:
                db.flush()
                return candidate
            except IntegrityError:
                db.rollback()
        raise HTTPException(503, "Không tạo được mã QR cho bàn. Hãy thử lại.")

    def get_or_init_rating(db: Session, venue_id: int, customer_id: int, naive_now: datetime) -> PlayerRating:
        rating = db.get(PlayerRating, (venue_id, customer_id))
        if rating is None:
            rating = PlayerRating(
                venue_id=venue_id,
                customer_id=customer_id,
                elo=INITIAL_ELO,
                matches_played=0,
                wins=0,
                losses=0,
                win_streak=0,
                best_streak=0,
                updated_at=naive_now,
            )
            db.add(rating)
            db.flush()
        return rating

    def apply_rating_idempotent(db: Session, match: Match, now: datetime) -> bool:
        """Cộng/trừ Elo đúng một lần cho trận `ranked` giữa 2 tài khoản SĐT thật."""
        if match.mode != "ranked" or match.player2_id is None or match.winner_id is None:
            return False
        p1 = db.get(User, match.player1_id)
        p2 = db.get(User, match.player2_id)
        if p1 is None or p2 is None or is_guest(p1) or is_guest(p2):
            return False

        # Chốt chống trùng tuyệt đối qua bảng ledger duy nhất (match_id, customer_id).
        already = db.scalar(
            select(MatchRatingLedger.id).where(MatchRatingLedger.match_id == match.id).limit(1)
        )
        if already is not None:
            return False

        # Giới hạn số trận ranked tính Elo mỗi ngày giữa cùng 1 cặp đối thủ.
        day_start, day_end = local_day_bounds(now)
        pair_count = db.scalar(
            select(func.count(func.distinct(MatchRatingLedger.match_id)))
            .select_from(MatchRatingLedger)
            .join(Match, Match.id == MatchRatingLedger.match_id)
            .where(
                Match.venue_id == match.venue_id,
                Match.mode == "ranked",
                Match.id != match.id,
                MatchRatingLedger.created_at >= day_start,
                MatchRatingLedger.created_at < day_end,
                or_(
                    and_(Match.player1_id == match.player1_id, Match.player2_id == match.player2_id),
                    and_(Match.player1_id == match.player2_id, Match.player2_id == match.player1_id),
                ),
            )
        ) or 0
        if pair_count >= MAX_RANKED_PAIR_PER_DAY:
            return False

        naive_now = utc_naive(now)
        r1 = get_or_init_rating(db, match.venue_id, p1.id, naive_now)
        r2 = get_or_init_rating(db, match.venue_id, p2.id, naive_now)
        winner_side: Literal["a", "b"] = "a" if match.winner_id == p1.id else "b"
        new1, d1, new2, d2 = calculate_elo_update(r1.elo, r1.matches_played, r2.elo, r2.matches_played, winner_side)

        db.add(MatchRatingLedger(
            match_id=match.id, venue_id=match.venue_id, customer_id=p1.id,
            elo_before=r1.elo, elo_delta=d1, elo_after=new1, created_at=naive_now,
        ))
        db.add(MatchRatingLedger(
            match_id=match.id, venue_id=match.venue_id, customer_id=p2.id,
            elo_before=r2.elo, elo_delta=d2, elo_after=new2, created_at=naive_now,
        ))
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            return False

        r1.elo = new1
        r1.matches_played += 1
        r2.elo = new2
        r2.matches_played += 1
        if winner_side == "a":
            r1.wins += 1
            r1.win_streak += 1
            r1.best_streak = max(r1.best_streak, r1.win_streak)
            r2.losses += 1
            r2.win_streak = 0
        else:
            r2.wins += 1
            r2.win_streak += 1
            r2.best_streak = max(r2.best_streak, r2.win_streak)
            r1.losses += 1
            r1.win_streak = 0
        r1.updated_at = naive_now
        r2.updated_at = naive_now
        return True

    def settle_stale_matches(db: Session, venue_id: int, now: datetime) -> None:
        """Hết hạn phòng chờ quá 15 phút và tự chốt trận `PENDING_CONFIRM` quá 5 phút."""
        naive_now = utc_naive(now)
        db.execute(
            update(Match)
            .where(Match.venue_id == venue_id, Match.status == "WAITING", Match.expires_at <= naive_now)
            .values(status="EXPIRED", ended_at=naive_now)
        )

        due = db.scalars(
            select(Match).where(
                Match.venue_id == venue_id,
                Match.status == "PENDING_CONFIRM",
                Match.confirm_deadline_at <= naive_now,
            )
        ).all()
        for match in due:
            claimed = db.execute(
                update(Match)
                .where(Match.id == match.id, Match.status == "PENDING_CONFIRM")
                .values(status="COMPLETED", ended_at=naive_now, confirm_method="auto_timeout")
            )
            if claimed.rowcount == 1:
                db.refresh(match)
                apply_rating_idempotent(db, match, now)
        db.commit()

    def match_view(db: Session, match: Match, now: datetime) -> dict:
        table = db.get(BilliardTable, match.table_id)
        ids = [uid for uid in (match.player1_id, match.player2_id) if uid is not None]
        users = {u.id: u for u in db.scalars(select(User).where(User.id.in_(ids))).all()} if ids else {}
        ratings = {
            r.customer_id: r
            for r in db.scalars(
                select(PlayerRating).where(PlayerRating.venue_id == match.venue_id, PlayerRating.customer_id.in_(ids))
            ).all()
        } if ids else {}
        ledger = {
            l.customer_id: l
            for l in db.scalars(select(MatchRatingLedger).where(MatchRatingLedger.match_id == match.id)).all()
        }

        def player_box(uid: int | None) -> dict | None:
            if uid is None:
                return None
            user = users.get(uid)
            if user is None:
                return None
            r = ratings.get(uid)
            led = ledger.get(uid)
            guest_flag = is_guest(user)
            return {
                "id": user.id,
                "name": user.display_name,
                "is_guest": guest_flag,
                "elo": None if guest_flag else (r.elo if r else INITIAL_ELO),
                "elo_delta": led.elo_delta if led else None,
            }

        naive_now = utc_naive(now)
        confirm_remaining = 0
        if match.status == "PENDING_CONFIRM" and match.confirm_deadline_at:
            confirm_remaining = max(0, int((match.confirm_deadline_at - naive_now).total_seconds()))

        return {
            "id": match.id,
            "venue_id": match.venue_id,
            "table_id": match.table_id,
            "table_name": table.name if table else None,
            "session_id": match.session_id,
            "game_type": match.game_type,
            "mode": match.mode,
            "race_to": match.race_to,
            "status": match.status,
            "player1": player_box(match.player1_id),
            "player2": player_box(match.player2_id),
            "score1": match.score1,
            "score2": match.score2,
            "winner_id": match.winner_id,
            "submitted_by": match.submitted_by,
            "submitted_at": iso(match.submitted_at),
            "confirm_deadline_at": iso(match.confirm_deadline_at),
            "confirm_remaining_seconds": confirm_remaining,
            "confirmed_by": match.confirmed_by,
            "confirm_method": match.confirm_method,
            "dispute_reason": match.dispute_reason,
            "join_code": match.join_code,
            "open_challenge": match.open_challenge,
            "created_at": iso(match.created_at),
            "started_at": iso(match.started_at),
            "ended_at": iso(match.ended_at),
            "expires_at": iso(match.expires_at),
        }

    def match_or_404(db: Session, venue_id: int, match_id: str) -> Match:
        match = db.get(Match, match_id)
        if match is None or match.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy trận đấu.")
        return match

    def require_participant(match: Match, user_id: int) -> None:
        if user_id not in (match.player1_id, match.player2_id):
            raise HTTPException(403, "Bạn không thuộc trận đấu này.")

    # ---------------- công khai (trước đăng nhập khi quét QR bàn) ----------------
    @public.get("/tables/{code}")
    def public_table(code: str, db: Db):
        token = db.scalar(select(TableQrToken).where(TableQrToken.code == code.strip()))
        if token is None:
            raise HTTPException(404, "Mã QR bàn không hợp lệ.")
        venue = db.get(Venue, token.venue_id)
        table = db.get(BilliardTable, token.table_id)
        if venue is None or venue.status != "ACTIVE" or table is None or table.status != "ACTIVE":
            raise HTTPException(404, "Bàn hoặc quán hiện không khả dụng.")
        return {
            "venue_id": venue.id,
            "venue_name": venue.name,
            "venue_slug": venue.slug,
            "table_id": table.id,
            "table_name": table.name,
            "table_type": table.table_type,
            "guest_enabled": bool(guest_slug and venue.slug == guest_slug),
        }

    # ---------------- QR bàn cho quầy ----------------
    @router.get("/tables/{table_id}/qr")
    def get_table_qr(venue_id: int, table_id: int, _: Operator, db: Db):
        table = db.get(BilliardTable, table_id)
        if table is None or table.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy bàn.")
        token = ensure_table_qr(db, venue_id, table.id, now_fn())
        db.commit()
        return {
            "table_id": table.id,
            "table_name": table.name,
            "code": token.code,
            "rotated_at": iso(token.rotated_at),
        }

    @router.post("/tables/{table_id}/qr/rotate")
    def rotate_table_qr(venue_id: int, table_id: int, principal: OwnerOnly, db: Db):
        table = db.get(BilliardTable, table_id)
        if table is None or table.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy bàn.")
        now = now_fn()
        token = ensure_table_qr(db, venue_id, table.id, now)
        token.code = _new_qr_code()
        token.rotated_at = utc_naive(now)
        audit(db, now, "table_qr_rotated", actor=principal.user, venue_id=venue_id, target=table.name)
        db.commit()
        return {
            "table_id": table.id,
            "table_name": table.name,
            "code": token.code,
            "rotated_at": iso(token.rotated_at),
        }

    # ---------------- tra cứu bàn theo QR & danh sách trận mở ----------------
    @router.get("/tables/by-code/{code}")
    def table_by_code(venue_id: int, code: str, principal: VenueMember, db: Db):
        if is_guest(principal.user):
            return trial.table_by_code(db, principal.user, venue_id, code)
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        token = db.scalar(select(TableQrToken).where(TableQrToken.venue_id == venue_id, TableQrToken.code == code.strip()))
        if token is None:
            raise HTTPException(404, "Mã QR bàn không hợp lệ hoặc đã đổi.")
        table = db.get(BilliardTable, token.table_id)
        if table is None or table.venue_id != venue_id or table.status != "ACTIVE":
            raise HTTPException(404, "Bàn hiện không khả dụng.")
        active = db.scalar(
            select(Match).where(Match.table_id == table.id, Match.status.in_(ACTIVE_STATUSES))
        )
        return {
            "table": {"id": table.id, "name": table.name, "table_type": table.table_type},
            "active_match": match_view(db, active, now) if active else None,
        }

    @router.get("/matches/open")
    def list_open_matches(venue_id: int, principal: Customer, db: Db):
        if is_guest(principal.user):
            return trial.open_matches(db, principal.user, venue_id)
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        rows = db.scalars(
            select(Match)
            .where(
                Match.venue_id == venue_id,
                Match.status == "WAITING",
                or_(Match.open_challenge.is_(True), Match.player1_id == principal.user.id),
            )
            .order_by(Match.created_at.desc())
            .limit(30)
        ).all()
        return {"items": [match_view(db, row, now) for row in rows]}

    # ---------------- tạo & ghép trận ----------------
    @router.post("/matches", status_code=201)
    def create_match(venue_id: int, body: CreateMatchBody, principal: Customer, db: Db):
        if is_guest(principal.user):
            return trial.create_match(db, principal.user, venue_id, body.table_id, game_type=body.game_type,
                                      mode=body.mode, race_to=body.race_to, open_challenge=body.open_challenge)
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        table = db.get(BilliardTable, body.table_id)
        if table is None or table.venue_id != venue_id or table.status != "ACTIVE":
            raise HTTPException(404, "Không tìm thấy bàn đang hoạt động.")

        existing_mine = db.scalar(
            select(Match.id).where(
                Match.venue_id == venue_id,
                Match.status.in_(ACTIVE_STATUSES),
                or_(Match.player1_id == principal.user.id, Match.player2_id == principal.user.id),
            )
        )
        if existing_mine is not None:
            raise HTTPException(409, "Bạn đang có trận chưa kết thúc. Hãy hoàn thành hoặc huỷ trận đó trước.")

        active_session = db.scalar(
            select(PlaySession.id).where(PlaySession.table_id == table.id, PlaySession.status == "ACTIVE")
        )
        naive_now = utc_naive(now)
        match = Match(
            id=str(uuid4()),
            venue_id=venue_id,
            table_id=table.id,
            session_id=active_session,
            game_type=body.game_type,
            mode=body.mode,
            race_to=body.race_to,
            status="WAITING",
            player1_id=principal.user.id,
            join_code=_new_join_code(),
            open_challenge=body.open_challenge,
            created_at=naive_now,
            expires_at=naive_now + timedelta(minutes=WAIT_MINUTES),
        )
        db.add(match)
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Bàn này đang có trận đấu chưa kết thúc.")
        db.refresh(match)
        return match_view(db, match, now)

    def _join_match(db: Session, match: Match, principal: Customer, now: datetime) -> dict:
        if match.status != "WAITING" or match.player2_id is not None:
            raise HTTPException(409, "Trận đã đủ người hoặc không còn ở trạng thái chờ.")
        if match.player1_id == principal.user.id:
            raise HTTPException(400, "Bạn không thể tự đấu với chính mình.")

        existing_mine = db.scalar(
            select(Match.id).where(
                Match.venue_id == match.venue_id,
                Match.id != match.id,
                Match.status.in_(ACTIVE_STATUSES),
                or_(Match.player1_id == principal.user.id, Match.player2_id == principal.user.id),
            )
        )
        if existing_mine is not None:
            raise HTTPException(409, "Bạn đang có một trận khác chưa kết thúc.")

        naive_now = utc_naive(now)
        active_session = match.session_id or db.scalar(
            select(PlaySession.id).where(PlaySession.table_id == match.table_id, PlaySession.status == "ACTIVE")
        )
        claimed = db.execute(
            update(Match)
            .where(Match.id == match.id, Match.status == "WAITING", Match.player2_id.is_(None))
            .values(
                player2_id=principal.user.id,
                status="IN_PROGRESS",
                started_at=naive_now,
                session_id=active_session,
            )
        )
        if claimed.rowcount != 1:
            db.rollback()
            raise HTTPException(409, "Vừa có cơ thủ khác vào trận này trước bạn.")
        db.commit()
        db.refresh(match)
        return match_view(db, match, now)

    @router.post("/matches/join-by-code")
    def join_by_code(venue_id: int, body: JoinByCodeBody, principal: Customer, db: Db):
        if is_guest(principal.user):
            return trial.join_by_code(db, principal.user, venue_id, body.join_code)
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        code = body.join_code.strip().upper()
        match = db.scalar(
            select(Match).where(Match.venue_id == venue_id, Match.join_code == code, Match.status == "WAITING")
        )
        if match is None:
            raise HTTPException(404, "Không tìm thấy phòng chờ với mã này.")
        return _join_match(db, match, principal, now)

    @router.post("/matches/{match_id}/join")
    def join_match(venue_id: int, match_id: str, principal: Customer, db: Db):
        if is_guest(principal.user):
            if match_id != CHALLENGE_ID:
                raise HTTPException(400, "Bạn không thể tự đấu với chính mình.")
            return trial.accept_challenge(db, principal.user, venue_id)
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        match = match_or_404(db, venue_id, match_id)
        return _join_match(db, match, principal, now)

    # ---------------- diễn biến trận & nhập tỷ số cuối cùng ----------------
    @router.get("/matches/{match_id}")
    def get_match(venue_id: int, match_id: str, principal: VenueMember, db: Db):
        if is_guest(principal.user):
            return trial.get_match(db, principal.user, venue_id, match_id)
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        match = match_or_404(db, venue_id, match_id)
        return match_view(db, match, now)

    @router.patch("/matches/{match_id}/score")
    def update_score(venue_id: int, match_id: str, body: ScoreBody, principal: Customer, db: Db):
        if is_guest(principal.user):
            return trial.change_match(db, principal.user, match_id, "score", score=(body.score1, body.score2))
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        match = match_or_404(db, venue_id, match_id)
        require_participant(match, principal.user.id)
        if match.status != "IN_PROGRESS":
            raise HTTPException(409, "Chỉ cập nhật tỷ số khi trận đang diễn ra.")
        claimed = db.execute(
            update(Match)
            .where(Match.id == match.id, Match.status == "IN_PROGRESS")
            .values(score1=body.score1, score2=body.score2)
        )
        if claimed.rowcount != 1:
            db.rollback()
            raise HTTPException(409, "Trạng thái trận vừa thay đổi.")
        db.commit()
        db.refresh(match)
        return match_view(db, match, now)

    @router.post("/matches/{match_id}/submit")
    def submit_result(venue_id: int, match_id: str, body: ScoreBody, principal: Customer, db: Db):
        """Gửi thẳng tỷ số cuối cùng để kết thúc trận (không bắt buộc bấm +1 từng ván).
        Chuyển sang PENDING_CONFIRM; nếu đối thủ không phản đối sẽ tự chốt sau 5 phút."""
        if is_guest(principal.user):
            return trial.change_match(db, principal.user, match_id, "submit", score=(body.score1, body.score2))
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        match = match_or_404(db, venue_id, match_id)
        require_participant(match, principal.user.id)
        if match.status != "IN_PROGRESS" or match.player2_id is None:
            raise HTTPException(409, "Trận chưa sẵn sàng để gửi kết quả.")
        if body.score1 == body.score2:
            raise HTTPException(400, "Tỷ số trận đấu không được hoà.")
        if max(body.score1, body.score2) < 1:
            raise HTTPException(400, "Cần có ít nhất 1 điểm thắng để kết thúc trận.")

        naive_now = utc_naive(now)
        winner_id = match.player1_id if body.score1 > body.score2 else match.player2_id
        claimed = db.execute(
            update(Match)
            .where(Match.id == match.id, Match.status == "IN_PROGRESS")
            .values(
                score1=body.score1,
                score2=body.score2,
                winner_id=winner_id,
                submitted_by=principal.user.id,
                submitted_at=naive_now,
                confirm_deadline_at=naive_now + timedelta(minutes=CONFIRM_MINUTES),
                status="PENDING_CONFIRM",
            )
        )
        if claimed.rowcount != 1:
            db.rollback()
            raise HTTPException(409, "Kết quả trận vừa được gửi trước đó.")
        db.commit()
        db.refresh(match)
        return match_view(db, match, now)

    @router.post("/matches/{match_id}/confirm")
    def confirm_result(venue_id: int, match_id: str, principal: Customer, db: Db):
        if is_guest(principal.user):
            return trial.change_match(db, principal.user, match_id, "confirm")
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        match = match_or_404(db, venue_id, match_id)
        require_participant(match, principal.user.id)
        if match.status == "COMPLETED":
            return {**match_view(db, match, now), "duplicate": True}
        if match.status != "PENDING_CONFIRM":
            raise HTTPException(409, "Trận không ở trạng thái chờ xác nhận.")
        if match.submitted_by == principal.user.id:
            raise HTTPException(403, "Người gửi kết quả không thể tự xác nhận; chờ đối thủ hoặc đợi tự chốt sau 5 phút.")

        naive_now = utc_naive(now)
        claimed = db.execute(
            update(Match)
            .where(Match.id == match.id, Match.status == "PENDING_CONFIRM")
            .values(
                status="COMPLETED",
                confirmed_by=principal.user.id,
                confirm_method="opponent",
                ended_at=naive_now,
            )
        )
        if claimed.rowcount != 1:
            db.rollback()
            db.refresh(match)
            if match.status == "COMPLETED":
                return {**match_view(db, match, now), "duplicate": True}
            raise HTTPException(409, "Trạng thái trận vừa thay đổi.")
        db.refresh(match)
        apply_rating_idempotent(db, match, now)
        db.commit()
        return {**match_view(db, match, now), "duplicate": False}

    @router.post("/matches/{match_id}/dispute")
    def dispute_result(venue_id: int, match_id: str, body: DisputeBody, principal: Customer, db: Db):
        if is_guest(principal.user):
            return trial.change_match(db, principal.user, match_id, "dispute", reason=body.reason)
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        match = match_or_404(db, venue_id, match_id)
        require_participant(match, principal.user.id)
        if match.status != "PENDING_CONFIRM":
            raise HTTPException(409, "Chỉ báo sai tỷ số khi trận đang chờ xác nhận.")
        claimed = db.execute(
            update(Match)
            .where(Match.id == match.id, Match.status == "PENDING_CONFIRM")
            .values(
                status="DISPUTED",
                dispute_reason=body.reason.strip(),
                confirm_deadline_at=None,
            )
        )
        if claimed.rowcount != 1:
            db.rollback()
            raise HTTPException(409, "Trạng thái trận vừa thay đổi.")
        audit(db, now, "match_disputed", actor=principal.user, venue_id=venue_id, target=match.id,
              detail={"reason": body.reason.strip()})
        db.commit()
        db.refresh(match)
        if on_alert is not None:
            tbl = db.get(BilliardTable, match.table_id)
            tname = tbl.name if tbl else f"Bàn #{match.table_id}"
            on_alert(
                venue_id,
                "MATCH_DISPUTED",
                f"Tranh chấp tỷ số · {tname}",
                f"{principal.user.display_name} báo sai tỷ số ({match.score1} - {match.score2}). Lý do: {match.dispute_reason}",
                dedupe_key=f"dispute:{match.id}",
            )
        return match_view(db, match, now)

    @router.post("/matches/{match_id}/cancel")
    def cancel_match(venue_id: int, match_id: str, principal: Customer, db: Db):
        if is_guest(principal.user):
            return trial.change_match(db, principal.user, match_id, "cancel")
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        match = match_or_404(db, venue_id, match_id)
        require_participant(match, principal.user.id)
        if match.status not in ("WAITING", "IN_PROGRESS"):
            raise HTTPException(409, "Không thể huỷ trận ở trạng thái hiện tại.")
        naive_now = utc_naive(now)
        claimed = db.execute(
            update(Match)
            .where(Match.id == match.id, Match.status.in_(("WAITING", "IN_PROGRESS")))
            .values(status="CANCELLED", ended_at=naive_now)
        )
        if claimed.rowcount != 1:
            db.rollback()
            raise HTTPException(409, "Trạng thái trận vừa thay đổi.")
        db.commit()
        db.refresh(match)
        return match_view(db, match, now)

    # ---------------- bảng xếp hạng & lịch sử của cơ thủ ----------------
    @router.get("/leaderboard")
    def leaderboard(venue_id: int, principal: VenueMember, db: Db, limit: int = 30):
        if is_guest(principal.user):
            return trial.leaderboard(db, principal.user)
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        rows = db.execute(
            select(PlayerRating, User)
            .join(User, User.id == PlayerRating.customer_id)
            .where(PlayerRating.venue_id == venue_id, User.status == "ACTIVE")
            .order_by(PlayerRating.elo.desc(), PlayerRating.wins.desc(), PlayerRating.matches_played.desc(), User.id.asc())
            .limit(max(1, min(limit, 100)))
        ).all()

        items = [
            {
                "rank": idx + 1,
                "customer_id": user.id,
                "name": user.display_name,
                "elo": rating.elo,
                "matches_played": rating.matches_played,
                "wins": rating.wins,
                "losses": rating.losses,
                "win_streak": rating.win_streak,
                "best_streak": rating.best_streak,
            }
            for idx, (rating, user) in enumerate(rows)
        ]

        me_box = None
        if principal.user.role == "customer":
            mine = db.get(PlayerRating, (venue_id, principal.user.id))
            my_elo = mine.elo if mine else INITIAL_ELO
            my_wins = mine.wins if mine else 0
            ahead = db.scalar(
                select(func.count())
                .select_from(PlayerRating)
                .join(User, User.id == PlayerRating.customer_id)
                .where(
                    PlayerRating.venue_id == venue_id,
                    User.status == "ACTIVE",
                    or_(
                        PlayerRating.elo > my_elo,
                        and_(PlayerRating.elo == my_elo, PlayerRating.wins > my_wins),
                    ),
                )
            ) or 0
            me_box = {
                "rank": ahead + 1 if mine else None,
                "elo": my_elo,
                "matches_played": mine.matches_played if mine else 0,
                "wins": my_wins,
                "losses": mine.losses if mine else 0,
                "win_streak": mine.win_streak if mine else 0,
                "best_streak": mine.best_streak if mine else 0,
            }
        return {"items": items, "me": me_box}

    @router.get("/my/matches")
    def my_matches(venue_id: int, principal: Customer, db: Db, limit: int = 30):
        if is_guest(principal.user):
            return trial.my_matches(db, principal.user)
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        rows = db.scalars(
            select(Match)
            .where(
                Match.venue_id == venue_id,
                or_(Match.player1_id == principal.user.id, Match.player2_id == principal.user.id),
            )
            .order_by(Match.created_at.desc())
            .limit(max(1, min(limit, 100)))
        ).all()
        items = [match_view(db, row, now) for row in rows]
        active = next((m for m in items if m["status"] in ACTIVE_STATUSES), None)
        rating = db.get(PlayerRating, (venue_id, principal.user.id))
        return {
            "active_match": active,
            "rating": {
                "elo": rating.elo if rating else INITIAL_ELO,
                "matches_played": rating.matches_played if rating else 0,
                "wins": rating.wins if rating else 0,
                "losses": rating.losses if rating else 0,
                "win_streak": rating.win_streak if rating else 0,
                "best_streak": rating.best_streak if rating else 0,
            },
            "items": items,
        }

    # ---------------- quản lý & phân xử tại quầy ----------------
    @router.get("/matches")
    def shop_matches(venue_id: int, _: Operator, db: Db, status: str | None = None, limit: int = 50):
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        query = select(Match).where(Match.venue_id == venue_id)
        if status:
            query = query.where(Match.status == status)
        rows = db.scalars(query.order_by(Match.created_at.desc()).limit(max(1, min(limit, 100)))).all()
        return {"items": [match_view(db, row, now) for row in rows]}

    @router.post("/matches/{match_id}/resolve")
    def resolve_match(venue_id: int, match_id: str, body: ResolveMatchBody, principal: Operator, db: Db):
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        match = match_or_404(db, venue_id, match_id)
        if match.status not in ("WAITING", "IN_PROGRESS", "PENDING_CONFIRM", "DISPUTED"):
            raise HTTPException(409, "Trận đã kết thúc hoặc đã huỷ.")

        naive_now = utc_naive(now)
        if body.action == "cancel":
            match.status = "CANCELLED"
            match.ended_at = naive_now
            if body.reason.strip():
                match.dispute_reason = body.reason.strip()
            audit(db, now, "match_resolved_cancelled", actor=principal.user, venue_id=venue_id, target=match.id,
                  detail={"reason": body.reason.strip()})
            db.commit()
            return match_view(db, match, now)

        if match.player2_id is None:
            raise HTTPException(400, "Trận chưa có đối thủ nên không thể chốt thắng thua.")
        s1 = body.score1 if body.score1 is not None else match.score1
        s2 = body.score2 if body.score2 is not None else match.score2
        if s1 == s2 or max(s1, s2) < 1:
            raise HTTPException(400, "Tỷ số phân xử phải có bên thắng và không được hoà.")

        match.score1 = s1
        match.score2 = s2
        match.winner_id = match.player1_id if s1 > s2 else match.player2_id
        match.status = "COMPLETED"
        match.confirmed_by = principal.user.id
        match.confirm_method = "staff"
        match.confirm_deadline_at = None
        match.ended_at = naive_now
        if body.reason.strip():
            match.dispute_reason = body.reason.strip()
        apply_rating_idempotent(db, match, now)
        audit(db, now, "match_resolved_completed", actor=principal.user, venue_id=venue_id, target=match.id,
              detail={"score1": s1, "score2": s2, "reason": body.reason.strip()})
        db.commit()
        return match_view(db, match, now)

    return router, public
