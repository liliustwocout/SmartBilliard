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
from sqlalchemy import and_, delete, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from apps.manage_api.auth import Principal, audit, is_guest, utc_naive
from apps.manage_api.models import (
    BilliardTable,
    Match,
    MatchRatingLedger,
    PlaySession,
    PlayerDisciplineRating,
    PlayerRating,
    TableQrToken,
    User,
    Venue,
    VenueMatchSettings,
)
from apps.manage_api.rating import (
    DISCIPLINES,
    INITIAL_ELO,
    MAX_RANKED_PAIR_PER_DAY,
    calculate_elo_update,
    discipline_for_game,
    elo_tier,
    win_rate_pct,
)
from apps.manage_api.textutil import fold
from apps.manage_api.trial import CHALLENGE_ID, GuestTrial

GameType = Literal["pool_8", "pool_9", "pool_10", "carom", "snooker"]
MatchMode = Literal["ranked", "friendly"]

ALL_GAME_TYPES: tuple[GameType, ...] = ("pool_8", "pool_9", "pool_10", "carom", "snooker")
TABLE_ALLOWED_GAMES: dict[str, tuple[GameType, ...]] = {
    "pool": ("pool_8", "pool_9", "pool_10"),
    "carom": ("carom",),
    "snooker": ("snooker",),
    "other": ALL_GAME_TYPES,
}
TABLE_TYPE_LABEL: dict[str, str] = {
    "pool": "Pool",
    "carom": "Carom",
    "snooker": "Snooker",
    "other": "Khác",
}


def allowed_games_for_table(table_type: str) -> tuple[GameType, ...]:
    """Danh sách thể thức thi đấu hợp lệ với loại bàn."""
    return TABLE_ALLOWED_GAMES.get(table_type, ALL_GAME_TYPES)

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


class MatchSettingsBody(BaseModel):
    allow_friendly: bool
    allow_guest_qr: bool


class CorrectMatchBody(BaseModel):
    action: Literal["update_score", "cancel"]
    score1: int | None = Field(default=None, ge=0, le=99)
    score2: int | None = Field(default=None, ge=0, le=99)
    reason: str = Field(min_length=3, max_length=200)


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
    guest_venue_slug: str | None,
    trial: GuestTrial,
    on_alert: Callable[..., None] | None = None,
    require_venue_permission: Callable | None = None,
) -> tuple[APIRouter, APIRouter]:
    router = APIRouter(prefix="/api/venues/{venue_id}", tags=["matches"])
    public = APIRouter(prefix="/api/public", tags=["public"])
    zone = ZoneInfo(timezone_name)
    guest_slug = guest_venue_slug.strip().lower() or None if guest_venue_slug else None

    Db = Annotated[Session, Depends(get_db)]
    Customer = Annotated[Principal, Depends(require_venue_roles("customer"))]
    Operator = Annotated[Principal, Depends(require_venue_roles("owner", "staff"))]
    perm = require_venue_permission or (lambda _name, **_kw: require_venue_roles("owner", "staff"))
    MatchStaff = Annotated[Principal, Depends(perm("manage_matches"))]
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

    def get_or_init_discipline_rating(
        db: Session,
        venue_id: int,
        customer_id: int,
        discipline: str,
        naive_now: datetime,
    ) -> PlayerDisciplineRating:
        rating = db.get(PlayerDisciplineRating, (venue_id, customer_id, discipline))
        if rating is None:
            rating = PlayerDisciplineRating(
                venue_id=venue_id,
                customer_id=customer_id,
                discipline=discipline,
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

    def _update_rating_stats(
        row: PlayerRating | PlayerDisciplineRating,
        new_elo: int,
        won: bool,
        naive_now: datetime,
    ) -> None:
        row.elo = new_elo
        row.matches_played += 1
        if won:
            row.wins += 1
            row.win_streak += 1
            row.best_streak = max(row.best_streak, row.win_streak)
        else:
            row.losses += 1
            row.win_streak = 0
        row.updated_at = naive_now

    def _apply_discipline_rating_pair(
        db: Session,
        match: Match,
        p1_id: int,
        p2_id: int,
        winner_side: Literal["a", "b"],
        naive_now: datetime,
    ) -> None:
        disc = discipline_for_game(match.game_type)
        dr1 = get_or_init_discipline_rating(db, match.venue_id, p1_id, disc, naive_now)
        dr2 = get_or_init_discipline_rating(db, match.venue_id, p2_id, disc, naive_now)
        new_d1, _, new_d2, _ = calculate_elo_update(dr1.elo, dr1.matches_played, dr2.elo, dr2.matches_played, winner_side)
        _update_rating_stats(dr1, new_d1, winner_side == "a", naive_now)
        _update_rating_stats(dr2, new_d2, winner_side == "b", naive_now)

    def ensure_discipline_ratings_synced(db: Session, venue_id: int) -> None:
        has_ledger = db.scalar(
            select(MatchRatingLedger.id).where(MatchRatingLedger.venue_id == venue_id).limit(1)
        )
        if has_ledger is None:
            return
        has_disc = db.scalar(
            select(PlayerDisciplineRating.customer_id)
            .where(PlayerDisciplineRating.venue_id == venue_id)
            .limit(1)
        )
        if has_disc is not None:
            return
        rated_ids = select(MatchRatingLedger.match_id).where(MatchRatingLedger.venue_id == venue_id).distinct()
        matches = db.scalars(
            select(Match)
            .where(Match.id.in_(rated_ids))
            .order_by(Match.ended_at.asc(), Match.created_at.asc(), Match.id.asc())
        ).all()
        for m in matches:
            if m.player2_id is None or m.winner_id is None:
                continue
            winner_side: Literal["a", "b"] = "a" if m.winner_id == m.player1_id else "b"
            ts = utc_naive(m.ended_at or m.created_at)
            _apply_discipline_rating_pair(db, m, m.player1_id, m.player2_id, winner_side, ts)
        db.commit()

    def read_match_settings(db: Session, venue_id: int) -> tuple[bool, bool, datetime | None]:
        row = db.get(VenueMatchSettings, venue_id)
        if row is None:
            return True, False, None
        return row.allow_friendly, row.allow_guest_qr, row.updated_at

    def match_settings_view(db: Session, venue_id: int, venue_slug: str | None) -> dict:
        allow_friendly, allow_guest_qr, updated_at = read_match_settings(db, venue_id)
        platform_guest = bool(guest_slug and venue_slug and venue_slug == guest_slug)
        return {
            "allow_friendly": allow_friendly,
            "allow_guest_qr": allow_guest_qr,
            "platform_guest_venue": platform_guest,
            "effective_guest_qr": bool(allow_friendly and (allow_guest_qr or platform_guest)),
            "updated_at": iso(updated_at),
        }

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

        _update_rating_stats(r1, new1, winner_side == "a", naive_now)
        _update_rating_stats(r2, new2, winner_side == "b", naive_now)
        _apply_discipline_rating_pair(db, match, p1.id, p2.id, winner_side, naive_now)
        return True

    def rebuild_venue_ratings(db: Session, venue_id: int) -> None:
        """Tính lại toàn bộ sổ Elo và bảng xếp hạng của quán theo đúng thứ tự thời gian."""
        db.execute(delete(MatchRatingLedger).where(MatchRatingLedger.venue_id == venue_id))
        db.execute(delete(PlayerDisciplineRating).where(PlayerDisciplineRating.venue_id == venue_id))
        db.execute(delete(PlayerRating).where(PlayerRating.venue_id == venue_id))
        db.flush()
        completed = db.scalars(
            select(Match)
            .where(
                Match.venue_id == venue_id,
                Match.status == "COMPLETED",
                Match.mode == "ranked",
                Match.player2_id.is_not(None),
                Match.winner_id.is_not(None),
            )
            .order_by(Match.ended_at.asc(), Match.created_at.asc(), Match.id.asc())
        ).all()
        for m in completed:
            ts_naive = m.ended_at or m.created_at
            ts = ts_naive.replace(tzinfo=timezone.utc) if ts_naive.tzinfo is None else ts_naive
            apply_rating_idempotent(db, m, ts)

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
            elo_val = r.elo if r else INITIAL_ELO
            return {
                "id": user.id,
                "name": user.display_name,
                "is_guest": guest_flag,
                "elo": None if guest_flag else elo_val,
                "elo_delta": led.elo_delta if led else None,
                "tier": None if guest_flag else elo_tier(elo_val),
            }

        u1 = users.get(match.player1_id)
        u2 = users.get(match.player2_id) if match.player2_id is not None else None
        rating_status: str | None = None
        if match.status == "COMPLETED":
            if ledger:
                rating_status = "applied"
            elif match.mode != "ranked":
                rating_status = "friendly"
            elif (u1 and is_guest(u1)) or (u2 and is_guest(u2)):
                rating_status = "guest"
            else:
                rating_status = "daily_pair_cap"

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
            "discipline": discipline_for_game(match.game_type),
            "mode": match.mode,
            "race_to": match.race_to,
            "status": match.status,
            "rating_status": rating_status,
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
        allow_friendly, allow_guest_qr, _ = read_match_settings(db, venue.id)
        guest_enabled = bool(allow_friendly and ((guest_slug and venue.slug == guest_slug) or allow_guest_qr))
        return {
            "venue_id": venue.id,
            "venue_name": venue.name,
            "venue_slug": venue.slug,
            "table_id": table.id,
            "table_name": table.name,
            "table_type": table.table_type,
            "allow_friendly": allow_friendly,
            "guest_enabled": guest_enabled,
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
        if principal.is_trial:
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
        allow_friendly, _, _ = read_match_settings(db, venue_id)
        return {
            "table": {
                "id": table.id,
                "name": table.name,
                "table_type": table.table_type,
                "allowed_game_types": list(allowed_games_for_table(table.table_type)),
            },
            "allow_friendly": allow_friendly,
            "active_match": match_view(db, active, now) if active else None,
        }

    @router.get("/matches/open")
    def list_open_matches(venue_id: int, principal: Customer, db: Db):
        if principal.is_trial:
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
        if principal.is_trial:
            return trial.create_match(db, principal.user, venue_id, body.table_id, game_type=body.game_type,
                                      mode=body.mode, race_to=body.race_to, open_challenge=body.open_challenge)
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        table = db.get(BilliardTable, body.table_id)
        if table is None or table.venue_id != venue_id or table.status != "ACTIVE":
            raise HTTPException(404, "Không tìm thấy bàn đang hoạt động.")
        allowed = allowed_games_for_table(table.table_type)
        if body.game_type not in allowed:
            table_label = TABLE_TYPE_LABEL.get(table.table_type, table.table_type)
            raise HTTPException(400, f"Bàn loại {table_label} không hỗ trợ thể thức này.")
        allow_friendly, _, _ = read_match_settings(db, venue_id)
        if body.mode == "friendly" and not allow_friendly:
            raise HTTPException(400, "Quán hiện chỉ mở chế độ thi đấu Tính hạng Elo.")
        if is_guest(principal.user) and body.mode == "ranked":
            raise HTTPException(400, "Tài khoản chơi thử chỉ tạo được trận Giao hữu. Đăng ký số điện thoại để đánh Tính hạng.")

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
        if is_guest(principal.user) and match.mode == "ranked":
            raise HTTPException(400, "Tài khoản chơi thử chỉ vào được trận Giao hữu.")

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
        if principal.is_trial:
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
        if principal.is_trial:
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
        if principal.is_trial:
            return trial.get_match(db, principal.user, venue_id, match_id)
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        match = match_or_404(db, venue_id, match_id)
        return match_view(db, match, now)

    @router.patch("/matches/{match_id}/score")
    def update_score(venue_id: int, match_id: str, body: ScoreBody, principal: Customer, db: Db):
        if principal.is_trial:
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
        if principal.is_trial:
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
        if principal.is_trial:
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
        if principal.is_trial:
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
        if principal.is_trial:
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
    def ranked_subquery(venue_id: int, discipline: Literal["all", "pool", "carom", "snooker"]):
        model = PlayerRating if discipline == "all" else PlayerDisciplineRating
        conditions = [model.venue_id == venue_id, model.matches_played > 0, User.status == "ACTIVE"]
        if discipline != "all":
            conditions.append(PlayerDisciplineRating.discipline == discipline)
        rank_col = func.row_number().over(
            order_by=(model.elo.desc(), model.wins.desc(), model.matches_played.desc(), User.id.asc())
        ).label("rank")
        return (
            select(
                rank_col,
                User.id.label("customer_id"),
                User.display_name.label("name"),
                model.elo.label("elo"),
                model.matches_played.label("matches_played"),
                model.wins.label("wins"),
                model.losses.label("losses"),
                model.win_streak.label("win_streak"),
                model.best_streak.label("best_streak"),
            )
            .select_from(model)
            .join(User, User.id == model.customer_id)
            .where(*conditions)
            .subquery()
        )

    @router.get("/leaderboard")
    def leaderboard(
        venue_id: int,
        principal: VenueMember,
        db: Db,
        discipline: Literal["all", "pool", "carom", "snooker"] = "all",
        q: str = "",
        limit: int = 30,
        offset: int = 0,
    ):
        if principal.is_trial:
            return trial.leaderboard(db, principal.user)
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        if discipline != "all":
            ensure_discipline_ratings_synced(db, venue_id)

        ranked_sq = ranked_subquery(venue_id, discipline)
        filtered = select(ranked_sq)
        if q.strip():
            like = f"%{fold(q.strip())}%"
            filtered = filtered.where(func.fold(ranked_sq.c.name).like(like))

        total = db.scalar(select(func.count()).select_from(filtered.subquery())) or 0
        clamped_limit = max(1, min(limit, 100))
        clamped_offset = max(0, offset)
        rows = db.execute(
            filtered.order_by(ranked_sq.c.rank.asc()).limit(clamped_limit).offset(clamped_offset)
        ).mappings().all()

        items = [
            {
                "rank": int(row["rank"]),
                "customer_id": int(row["customer_id"]),
                "name": row["name"],
                "elo": int(row["elo"]),
                "tier": elo_tier(int(row["elo"])),
                "matches_played": int(row["matches_played"]),
                "wins": int(row["wins"]),
                "losses": int(row["losses"]),
                "win_rate": win_rate_pct(int(row["wins"]), int(row["matches_played"])),
                "win_streak": int(row["win_streak"]),
                "best_streak": int(row["best_streak"]),
            }
            for row in rows
        ]

        me_box = None
        if principal.user.role == "customer" and not is_guest(principal.user):
            mine = db.execute(
                select(ranked_sq).where(ranked_sq.c.customer_id == principal.user.id)
            ).mappings().first()
            if mine is not None:
                my_elo = int(mine["elo"])
                my_played = int(mine["matches_played"])
                my_wins = int(mine["wins"])
                me_box = {
                    "rank": int(mine["rank"]),
                    "elo": my_elo,
                    "tier": elo_tier(my_elo),
                    "matches_played": my_played,
                    "wins": my_wins,
                    "losses": int(mine["losses"]),
                    "win_rate": win_rate_pct(my_wins, my_played),
                    "win_streak": int(mine["win_streak"]),
                    "best_streak": int(mine["best_streak"]),
                }
            else:
                me_box = {
                    "rank": None,
                    "elo": INITIAL_ELO,
                    "tier": elo_tier(INITIAL_ELO),
                    "matches_played": 0,
                    "wins": 0,
                    "losses": 0,
                    "win_rate": 0,
                    "win_streak": 0,
                    "best_streak": 0,
                }
        return {
            "discipline": discipline,
            "total": total,
            "offset": clamped_offset,
            "limit": clamped_limit,
            "has_more": clamped_offset + len(items) < total,
            "items": items,
            "me": me_box,
        }

    @router.get("/my/matches")
    def my_matches(venue_id: int, principal: Customer, db: Db, limit: int = 30):
        if principal.is_trial:
            return trial.my_matches(db, principal.user)
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        ensure_discipline_ratings_synced(db, venue_id)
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
        rating_box = None
        if not is_guest(principal.user):
            rating = db.get(PlayerRating, (venue_id, principal.user.id))
            my_elo = rating.elo if rating else INITIAL_ELO
            my_played = rating.matches_played if rating else 0
            my_wins = rating.wins if rating else 0
            my_rank = None
            if my_played > 0:
                ranked_sq = ranked_subquery(venue_id, "all")
                found_rank = db.scalar(select(ranked_sq.c.rank).where(ranked_sq.c.customer_id == principal.user.id))
                my_rank = int(found_rank) if found_rank is not None else None
            disc_rows = db.scalars(
                select(PlayerDisciplineRating).where(
                    PlayerDisciplineRating.venue_id == venue_id,
                    PlayerDisciplineRating.customer_id == principal.user.id,
                    PlayerDisciplineRating.matches_played > 0,
                )
            ).all()
            by_discipline = {
                d.discipline: {
                    "elo": d.elo,
                    "tier": elo_tier(d.elo),
                    "matches_played": d.matches_played,
                    "wins": d.wins,
                    "losses": d.losses,
                    "win_rate": win_rate_pct(d.wins, d.matches_played),
                    "win_streak": d.win_streak,
                    "best_streak": d.best_streak,
                }
                for d in disc_rows
                if d.discipline in DISCIPLINES
            }
            rating_box = {
                "rank": my_rank,
                "elo": my_elo,
                "tier": elo_tier(my_elo),
                "matches_played": my_played,
                "wins": my_wins,
                "losses": rating.losses if rating else 0,
                "win_rate": win_rate_pct(my_wins, my_played),
                "win_streak": rating.win_streak if rating else 0,
                "best_streak": rating.best_streak if rating else 0,
                "by_discipline": by_discipline,
            }
        return {
            "active_match": active,
            "rating": rating_box,
            "items": items,
        }

    # ---------------- quản lý & phân xử tại quầy ----------------
    @router.get("/match-settings")
    def get_match_settings(venue_id: int, _: Operator, db: Db):
        venue = db.get(Venue, venue_id)
        return match_settings_view(db, venue_id, venue.slug if venue else None)

    @router.put("/match-settings")
    def put_match_settings(venue_id: int, body: MatchSettingsBody, principal: OwnerOnly, db: Db):
        if not body.allow_friendly and body.allow_guest_qr:
            raise HTTPException(400, "Cần bật chế độ Giao hữu mới có thể cho phép khách chơi nhanh không cần SĐT.")
        now = now_fn()
        naive_now = utc_naive(now)
        venue = db.get(Venue, venue_id)
        before = match_settings_view(db, venue_id, venue.slug if venue else None)
        row = db.get(VenueMatchSettings, venue_id)
        if row is None:
            row = VenueMatchSettings(
                venue_id=venue_id,
                allow_friendly=body.allow_friendly,
                allow_guest_qr=body.allow_guest_qr,
                updated_at=naive_now,
            )
            db.add(row)
        else:
            row.allow_friendly = body.allow_friendly
            row.allow_guest_qr = body.allow_guest_qr
            row.updated_at = naive_now
        db.flush()
        after = match_settings_view(db, venue_id, venue.slug if venue else None)
        audit(
            db,
            now,
            "match_settings_changed",
            actor=principal.user,
            venue_id=venue_id,
            detail={
                "from": {"allow_friendly": before["allow_friendly"], "allow_guest_qr": before["allow_guest_qr"]},
                "to": {"allow_friendly": after["allow_friendly"], "allow_guest_qr": after["allow_guest_qr"]},
            },
        )
        db.commit()
        return after
    @router.get("/matches")
    def shop_matches(venue_id: int, _: MatchStaff, db: Db, status: str | None = None, limit: int = 50):
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        query = select(Match).where(Match.venue_id == venue_id)
        if status:
            query = query.where(Match.status == status)
        rows = db.scalars(query.order_by(Match.created_at.desc()).limit(max(1, min(limit, 100)))).all()
        return {"items": [match_view(db, row, now) for row in rows]}

    @router.post("/matches/{match_id}/resolve")
    def resolve_match(venue_id: int, match_id: str, body: ResolveMatchBody, principal: MatchStaff, db: Db):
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

    @router.post("/matches/{match_id}/correct")
    def correct_completed_match(venue_id: int, match_id: str, body: CorrectMatchBody, principal: OwnerOnly, db: Db):
        now = now_fn()
        settle_stale_matches(db, venue_id, now)
        match = match_or_404(db, venue_id, match_id)
        if match.status != "COMPLETED":
            raise HTTPException(409, "Chỉ điều chỉnh được các trận đã kết thúc.")
        reason = body.reason.strip()
        if len(reason) < 3:
            raise HTTPException(400, "Cần nhập lý do điều chỉnh (ít nhất 3 ký tự).")

        old_scores = [match.score1, match.score2]
        if body.action == "cancel":
            match.status = "CANCELLED"
            match.winner_id = None
            match.confirmed_by = principal.user.id
            match.confirm_method = "staff"
            match.dispute_reason = reason
            audit(
                db,
                now,
                "match_voided_completed",
                actor=principal.user,
                venue_id=venue_id,
                target=match.id,
                detail={"reason": reason, "from": old_scores},
            )
        else:
            if match.player2_id is None:
                raise HTTPException(400, "Trận chưa có đối thủ nên không thể chốt thắng thua.")
            if body.score1 is None or body.score2 is None or body.score1 == body.score2 or max(body.score1, body.score2) < 1:
                raise HTTPException(400, "Tỷ số điều chỉnh phải có bên thắng và không được hoà.")
            match.score1 = body.score1
            match.score2 = body.score2
            match.winner_id = match.player1_id if body.score1 > body.score2 else match.player2_id
            match.confirmed_by = principal.user.id
            match.confirm_method = "staff"
            match.dispute_reason = reason
            audit(
                db,
                now,
                "match_corrected_completed",
                actor=principal.user,
                venue_id=venue_id,
                target=match.id,
                detail={"reason": reason, "from": old_scores, "to": [body.score1, body.score2]},
            )

        db.flush()
        rebuild_venue_ratings(db, venue_id)
        db.commit()
        db.refresh(match)
        return match_view(db, match, now)

    return router, public
