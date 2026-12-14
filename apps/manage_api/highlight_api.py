"""Cloud Highlight API: hàng đợi job cho Edge agent, lưu MP4 theo quán, xem và chia sẻ."""
from datetime import datetime, timedelta
from typing import Annotated, Callable
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from apps.manage_api.plans import ensure_feature, today_local
from apps.manage_api.auth import Principal, audit, is_guest, utc_naive
from apps.manage_api.clip_storage import ClipStorage
from apps.manage_api.models import (
    BilliardTable,
    Match,
    PlaySession,
    Venue,
    VenueEdgeAgent,
    VenueHighlightClip,
)
from apps.manage_api.security import new_token, token_digest
from apps.manage_api.trial import VIDEO as TRIAL_VIDEO, GuestTrial

COOLDOWN_SECONDS = 15
HOURLY_CAP_PER_TABLE = 15
STALE_JOB_MINUTES = 5


class EdgeAgentCreateBody(BaseModel):
    name: str = Field(min_length=2, max_length=80)


class EdgeAgentPatchBody(BaseModel):
    highlight_enabled: bool | None = None
    status: str | None = Field(default=None, pattern="^(ACTIVE|REVOKED)$")


class RequestHighlightBody(BaseModel):
    table_id: int
    match_id: str | None = None
    pre_seconds: int = Field(default=20, ge=3, le=60)
    post_seconds: int = Field(default=3, ge=0, le=15)


class ShareHighlightBody(BaseModel):
    enabled: bool


class FailJobBody(BaseModel):
    error_message: str = Field(default="Lỗi xử lý video tại máy quán", max_length=200)


def iso(value: datetime | None) -> str | None:
    return value.isoformat() + "Z" if value else None


def build_highlight_api(
    get_db: Callable,
    require_venue_roles: Callable,
    now_fn: Callable[[], datetime],
    storage: ClipStorage,
    trial: GuestTrial,
    *,
    ttl_days: int = 7,
    max_clip_mb: int = 15,
    max_venue_mb: int = 500,
) -> tuple[APIRouter, APIRouter, APIRouter]:
    router = APIRouter(prefix="/api/venues/{venue_id}", tags=["highlights"])
    edge_router = APIRouter(prefix="/api/edge", tags=["edge-highlights"])
    public_router = APIRouter(prefix="/api/public", tags=["public-highlights"])

    Db = Annotated[Session, Depends(get_db)]
    OwnerOnly = Annotated[Principal, Depends(require_venue_roles("owner"))]
    Operator = Annotated[Principal, Depends(require_venue_roles("owner", "staff"))]
    VenueMember = Annotated[Principal, Depends(require_venue_roles("owner", "staff", "customer"))]

    max_clip_bytes = max_clip_mb * 1024 * 1024
    max_venue_bytes = max_venue_mb * 1024 * 1024

    def cleanup_venue_clips(db: Session, venue_id: int, now: datetime) -> None:
        naive_now = utc_naive(now)
        expired = db.scalars(
            select(VenueHighlightClip).where(
                VenueHighlightClip.venue_id == venue_id,
                VenueHighlightClip.status != "EXPIRED",
                VenueHighlightClip.expires_at <= naive_now,
            )
        ).all()
        for clip in expired:
            storage.delete(clip.storage_key)
            clip.status = "EXPIRED"
            clip.storage_key = None
            clip.share_token = None

        stale_cutoff = naive_now - timedelta(minutes=STALE_JOB_MINUTES)
        db.execute(
            update(VenueHighlightClip)
            .where(
                VenueHighlightClip.venue_id == venue_id,
                VenueHighlightClip.status.in_(("QUEUED", "PROCESSING")),
                VenueHighlightClip.requested_at <= stale_cutoff,
            )
            .values(
                status="FAILED",
                error_message="Hết thời gian chờ máy tại quán xử lý.",
                completed_at=naive_now,
            )
        )
        db.commit()

    def clip_view(db: Session, clip: VenueHighlightClip, *, include_share: bool = True) -> dict:
        table = db.get(BilliardTable, clip.table_id)
        return {
            "id": clip.id,
            "venue_id": clip.venue_id,
            "table_id": clip.table_id,
            "table_name": table.name if table else None,
            "match_id": clip.match_id,
            "session_id": clip.session_id,
            "status": clip.status,
            "pre_seconds": clip.pre_seconds,
            "post_seconds": clip.post_seconds,
            "duration_seconds": clip.duration_seconds,
            "size_bytes": clip.size_bytes,
            "share_token": clip.share_token if include_share else None,
            "error_message": clip.error_message,
            "requested_at": iso(clip.requested_at),
            "completed_at": iso(clip.completed_at),
            "expires_at": iso(clip.expires_at),
            "video_url": f"/api/venues/{clip.venue_id}/highlights/{clip.id}/video" if clip.status == "READY" else None,
        }

    def can_access_clip(db: Session, clip: VenueHighlightClip, principal: Principal) -> bool:
        if principal.user.role in ("owner", "staff"):
            return True
        if clip.requested_by == principal.user.id:
            return True
        if clip.match_id:
            match = db.get(Match, clip.match_id)
            if match and principal.user.id in (match.player1_id, match.player2_id):
                return True
        return False

    def edge_agent_dep(
        db: Db,
        authorization: Annotated[str | None, Header()] = None,
    ) -> VenueEdgeAgent:
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(401, "Thiếu khoá xác thực Edge.")
        raw_key = authorization[7:].strip()
        if not raw_key:
            raise HTTPException(401, "Khoá Edge không hợp lệ.")
        agent = db.scalar(
            select(VenueEdgeAgent).where(
                VenueEdgeAgent.key_hash == token_digest(raw_key),
                VenueEdgeAgent.status == "ACTIVE",
            )
        )
        if agent is None:
            raise HTTPException(401, "Khoá Edge không hợp lệ hoặc đã bị thu hồi.")
        venue = db.get(Venue, agent.venue_id)
        if venue is None or venue.status != "ACTIVE":
            raise HTTPException(403, "Quán đang tạm ngưng.")
        ensure_feature(venue, "camera_ai", today_local(now_fn()))  # gói thấp hơn Cao cấp: Edge không gửi được
        agent.last_seen_at = utc_naive(now_fn())
        db.commit()
        return agent

    EdgeAgent = Annotated[VenueEdgeAgent, Depends(edge_agent_dep)]

    # ---------------- Quản lý Edge Agent (Chủ quán) ----------------
    @router.get("/edge-agents")
    def list_edge_agents(venue_id: int, _: OwnerOnly, db: Db):
        rows = db.scalars(
            select(VenueEdgeAgent).where(VenueEdgeAgent.venue_id == venue_id).order_by(VenueEdgeAgent.id.desc())
        ).all()
        return {
            "items": [
                {
                    "id": a.id,
                    "name": a.name,
                    "status": a.status,
                    "highlight_enabled": a.highlight_enabled,
                    "last_seen_at": iso(a.last_seen_at),
                    "created_at": iso(a.created_at),
                }
                for a in rows
            ]
        }

    @router.post("/edge-agents", status_code=201)
    def create_edge_agent(venue_id: int, body: EdgeAgentCreateBody, principal: OwnerOnly, db: Db):
        now = now_fn()
        raw_key = f"sb_edge_{new_token()}"
        agent = VenueEdgeAgent(
            venue_id=venue_id,
            name=body.name.strip(),
            key_hash=token_digest(raw_key),
            status="ACTIVE",
            highlight_enabled=False,
            created_at=utc_naive(now),
        )
        db.add(agent)
        db.flush()
        audit(db, now, "edge_agent_created", actor=principal.user, venue_id=venue_id, target=agent.name)
        db.commit()
        return {
            "agent": {
                "id": agent.id,
                "name": agent.name,
                "status": agent.status,
                "highlight_enabled": agent.highlight_enabled,
                "last_seen_at": None,
                "created_at": iso(agent.created_at),
            },
            "edge_key": raw_key,
        }

    @router.patch("/edge-agents/{agent_id}")
    def update_edge_agent(venue_id: int, agent_id: int, body: EdgeAgentPatchBody, principal: OwnerOnly, db: Db):
        agent = db.get(VenueEdgeAgent, agent_id)
        if agent is None or agent.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy máy Edge.")
        if body.highlight_enabled is not None:
            agent.highlight_enabled = body.highlight_enabled
        if body.status is not None:
            agent.status = body.status
        audit(
            db,
            now_fn(),
            "edge_agent_updated",
            actor=principal.user,
            venue_id=venue_id,
            target=agent.name,
            detail={"highlight_enabled": agent.highlight_enabled, "status": agent.status},
        )
        db.commit()
        return {
            "id": agent.id,
            "name": agent.name,
            "status": agent.status,
            "highlight_enabled": agent.highlight_enabled,
            "last_seen_at": iso(agent.last_seen_at),
            "created_at": iso(agent.created_at),
        }

    # ---------------- Yêu cầu & xem Highlight (Khách / Quầy) ----------------
    @router.get("/highlights/availability")
    def highlight_availability(venue_id: int, principal: VenueMember, db: Db):
        if principal.is_trial:
            return {"enabled": True}
        enabled = db.scalar(
            select(VenueEdgeAgent.id).where(
                VenueEdgeAgent.venue_id == venue_id,
                VenueEdgeAgent.status == "ACTIVE",
                VenueEdgeAgent.highlight_enabled.is_(True),
            ).limit(1)
        ) is not None
        return {"enabled": enabled}

    @router.post("/highlights/request", status_code=202)
    def request_highlight(venue_id: int, body: RequestHighlightBody, principal: VenueMember, db: Db):
        if principal.is_trial:
            return trial.request_clip(db, principal.user, venue_id, body.table_id, body.match_id,
                                      body.pre_seconds, body.post_seconds)
        now = now_fn()
        cleanup_venue_clips(db, venue_id, now)

        has_enabled_agent = db.scalar(
            select(VenueEdgeAgent.id).where(
                VenueEdgeAgent.venue_id == venue_id,
                VenueEdgeAgent.status == "ACTIVE",
                VenueEdgeAgent.highlight_enabled.is_(True),
            ).limit(1)
        ) is not None
        if not has_enabled_agent:
            raise HTTPException(409, "Quán chưa bật tính năng cắt Highlight.")

        table = db.get(BilliardTable, body.table_id)
        if table is None or table.venue_id != venue_id or table.status != "ACTIVE":
            raise HTTPException(404, "Không tìm thấy bàn đang hoạt động.")

        match: Match | None = None
        if principal.user.role == "customer":
            match = db.scalar(
                select(Match).where(
                    Match.venue_id == venue_id,
                    Match.table_id == table.id,
                    Match.status.in_(("IN_PROGRESS", "PENDING_CONFIRM")),
                    or_(Match.player1_id == principal.user.id, Match.player2_id == principal.user.id),
                )
            )
            if match is None or (body.match_id and body.match_id != match.id):
                raise HTTPException(403, "Bạn chỉ có thể cắt Highlight cho bàn có trận đấu bạn đang tham gia.")
        elif body.match_id:
            match = db.get(Match, body.match_id)
            if match is None or match.venue_id != venue_id or match.table_id != table.id:
                raise HTTPException(404, "Không tìm thấy trận đấu trên bàn này.")

        naive_now = utc_naive(now)
        recent = db.scalar(
            select(VenueHighlightClip.id).where(
                VenueHighlightClip.venue_id == venue_id,
                VenueHighlightClip.table_id == table.id,
                VenueHighlightClip.requested_at > naive_now - timedelta(seconds=COOLDOWN_SECONDS),
            ).limit(1)
        )
        if recent is not None:
            raise HTTPException(429, f"Vừa yêu cầu Highlight cho bàn này. Đợi {COOLDOWN_SECONDS} giây rồi thử lại.")

        hourly = db.scalar(
            select(func.count()).select_from(VenueHighlightClip).where(
                VenueHighlightClip.venue_id == venue_id,
                VenueHighlightClip.table_id == table.id,
                VenueHighlightClip.requested_at > naive_now - timedelta(hours=1),
            )
        ) or 0
        if hourly >= HOURLY_CAP_PER_TABLE:
            raise HTTPException(429, "Bàn này đã đạt giới hạn số clip Highlight trong giờ.")

        session_id = (match.session_id if match else None) or db.scalar(
            select(PlaySession.id).where(PlaySession.table_id == table.id, PlaySession.status == "ACTIVE")
        )
        clip = VenueHighlightClip(
            id=str(uuid4()),
            venue_id=venue_id,
            table_id=table.id,
            match_id=match.id if match else None,
            session_id=session_id,
            requested_by=principal.user.id,
            status="QUEUED",
            pre_seconds=body.pre_seconds,
            post_seconds=body.post_seconds,
            requested_at=naive_now,
            expires_at=naive_now + timedelta(days=ttl_days),
            created_at=naive_now,
        )
        db.add(clip)
        db.commit()
        db.refresh(clip)
        return clip_view(db, clip)

    @router.get("/highlights")
    def list_venue_highlights(venue_id: int, _: Operator, db: Db, limit: int = 40):
        now = now_fn()
        cleanup_venue_clips(db, venue_id, now)
        rows = db.scalars(
            select(VenueHighlightClip)
            .where(VenueHighlightClip.venue_id == venue_id, VenueHighlightClip.status != "EXPIRED")
            .order_by(VenueHighlightClip.created_at.desc())
            .limit(max(1, min(limit, 100)))
        ).all()
        return {"items": [clip_view(db, r) for r in rows]}

    @router.get("/my/highlights")
    def list_my_highlights(venue_id: int, principal: VenueMember, db: Db, limit: int = 40):
        if principal.is_trial:
            return trial.clips(db, principal.user)
        now = now_fn()
        cleanup_venue_clips(db, venue_id, now)
        my_match_ids = select(Match.id).where(
            Match.venue_id == venue_id,
            or_(Match.player1_id == principal.user.id, Match.player2_id == principal.user.id),
        )
        rows = db.scalars(
            select(VenueHighlightClip)
            .where(
                VenueHighlightClip.venue_id == venue_id,
                VenueHighlightClip.status != "EXPIRED",
                or_(
                    VenueHighlightClip.requested_by == principal.user.id,
                    VenueHighlightClip.match_id.in_(my_match_ids),
                ),
            )
            .order_by(VenueHighlightClip.created_at.desc())
            .limit(max(1, min(limit, 100)))
        ).all()
        return {"items": [clip_view(db, r) for r in rows]}

    @router.get("/matches/{match_id}/highlights")
    def list_match_highlights(venue_id: int, match_id: str, principal: VenueMember, db: Db):
        if principal.is_trial:
            return trial.clips(db, principal.user, match_id)
        now = now_fn()
        cleanup_venue_clips(db, venue_id, now)
        match = db.get(Match, match_id)
        if match is None or match.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy trận đấu.")
        if principal.user.role == "customer" and principal.user.id not in (match.player1_id, match.player2_id):
            raise HTTPException(403, "Bạn không thuộc trận đấu này.")
        rows = db.scalars(
            select(VenueHighlightClip)
            .where(
                VenueHighlightClip.venue_id == venue_id,
                VenueHighlightClip.match_id == match_id,
                VenueHighlightClip.status != "EXPIRED",
            )
            .order_by(VenueHighlightClip.created_at.desc())
        ).all()
        return {"items": [clip_view(db, r) for r in rows]}

    @router.get("/highlights/{clip_id}/video")
    def get_clip_video(venue_id: int, clip_id: str, principal: VenueMember, db: Db):
        if principal.is_trial:
            return trial.clip_video(db, principal.user, clip_id)
        now = now_fn()
        cleanup_venue_clips(db, venue_id, now)
        clip = db.get(VenueHighlightClip, clip_id)
        if clip is None or clip.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy highlight.")
        if not can_access_clip(db, clip, principal):
            raise HTTPException(403, "Bạn không có quyền xem clip này.")
        if clip.status != "READY" or not clip.storage_key:
            raise HTTPException(404, "Video highlight chưa sẵn sàng hoặc đã hết hạn.")
        path = storage.resolve_path(clip.storage_key)
        if path is None:
            raise HTTPException(404, "Tệp video không còn trên máy chủ.")
        return FileResponse(path, media_type="video/mp4", filename=f"highlight-{clip.id[:8]}.mp4")

    @router.post("/highlights/{clip_id}/share")
    def toggle_clip_share(venue_id: int, clip_id: str, body: ShareHighlightBody, principal: VenueMember, db: Db):
        if principal.is_trial:
            return trial.share_clip(db, principal.user, clip_id, body.enabled)
        clip = db.get(VenueHighlightClip, clip_id)
        if clip is None or clip.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy highlight.")
        if not can_access_clip(db, clip, principal):
            raise HTTPException(403, "Bạn không có quyền chia sẻ clip này.")
        if clip.status != "READY":
            raise HTTPException(409, "Chỉ chia sẻ được clip đã xử lý xong.")
        clip.share_token = (clip.share_token or new_token()[:20]) if body.enabled else None
        db.commit()
        return clip_view(db, clip)

    @router.delete("/highlights/{clip_id}")
    def delete_clip(venue_id: int, clip_id: str, principal: VenueMember, db: Db):
        if principal.is_trial:
            return trial.delete_clip(db, principal.user, clip_id)
        clip = db.get(VenueHighlightClip, clip_id)
        if clip is None or clip.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy highlight.")
        if not can_access_clip(db, clip, principal):
            raise HTTPException(403, "Bạn không có quyền xoá clip này.")
        storage.delete(clip.storage_key)
        db.delete(clip)
        db.commit()
        return {"deleted": True, "id": clip_id}

    # ---------------- Chia sẻ công khai ----------------
    @public_router.get("/highlights/{share_token}")
    def public_highlight_meta(share_token: str, db: Db):
        shared = trial.shared_clip(db, share_token.strip())
        if shared:
            clip, venue_name = shared
            view = trial.clip_view(clip)
            return {"id": clip["id"], "venue_name": venue_name, "table_name": clip["table_name"],
                    "duration_seconds": view["duration_seconds"], "created_at": clip["requested_at"],
                    "expires_at": clip["expires_at"], "video_url": f"/api/public/highlights/{clip['share_token']}/video"}
        clip = db.scalar(select(VenueHighlightClip).where(VenueHighlightClip.share_token == share_token.strip()))
        if clip is None or clip.status != "READY" or clip.expires_at <= utc_naive(now_fn()):
            raise HTTPException(404, "Clip không tồn tại hoặc đã hết hạn.")
        venue = db.get(Venue, clip.venue_id)
        table = db.get(BilliardTable, clip.table_id)
        return {
            "id": clip.id,
            "venue_name": venue.name if venue else "SmartBilliard",
            "table_name": table.name if table else None,
            "duration_seconds": clip.duration_seconds,
            "created_at": iso(clip.created_at),
            "expires_at": iso(clip.expires_at),
            "video_url": f"/api/public/highlights/{clip.share_token}/video",
        }

    @public_router.get("/highlights/{share_token}/video")
    def public_highlight_video(share_token: str, db: Db):
        if trial.shared_clip(db, share_token.strip()):
            return FileResponse(TRIAL_VIDEO, media_type="video/mp4", filename="highlight-choi-thu.mp4")
        clip = db.scalar(select(VenueHighlightClip).where(VenueHighlightClip.share_token == share_token.strip()))
        if clip is None or clip.status != "READY" or not clip.storage_key or clip.expires_at <= utc_naive(now_fn()):
            raise HTTPException(404, "Video không tồn tại hoặc đã hết hạn.")
        path = storage.resolve_path(clip.storage_key)
        if path is None:
            raise HTTPException(404, "Tệp video không còn trên máy chủ.")
        return FileResponse(path, media_type="video/mp4", filename=f"highlight-{clip.id[:8]}.mp4")

    # ---------------- Edge Outbound Poll & Upload (raw MP4 stream, không dùng python-multipart) ----------------
    @edge_router.get("/highlight-jobs")
    def poll_highlight_job(agent: EdgeAgent, db: Db):
        now = now_fn()
        cleanup_venue_clips(db, agent.venue_id, now)
        if not agent.highlight_enabled:
            return {"job": None}

        candidate = db.scalar(
            select(VenueHighlightClip)
            .where(VenueHighlightClip.venue_id == agent.venue_id, VenueHighlightClip.status == "QUEUED")
            .order_by(VenueHighlightClip.requested_at.asc())
            .limit(1)
        )
        if candidate is None:
            return {"job": None}

        claimed = db.execute(
            update(VenueHighlightClip)
            .where(VenueHighlightClip.id == candidate.id, VenueHighlightClip.status == "QUEUED")
            .values(status="PROCESSING", edge_agent_id=agent.id)
        )
        if claimed.rowcount != 1:
            db.rollback()
            return {"job": None}
        db.commit()
        return {
            "job": {
                "id": candidate.id,
                "venue_id": candidate.venue_id,
                "table_id": candidate.table_id,
                "pre_seconds": candidate.pre_seconds,
                "post_seconds": candidate.post_seconds,
            }
        }

    @edge_router.post("/highlight-jobs/{job_id}/upload")
    async def upload_highlight_job(
        job_id: str,
        request: Request,
        agent: EdgeAgent,
        db: Db,
        duration_seconds: float | None = None,
    ):
        now = now_fn()
        cleanup_venue_clips(db, agent.venue_id, now)
        clip = db.get(VenueHighlightClip, job_id)
        if clip is None or clip.venue_id != agent.venue_id:
            raise HTTPException(404, "Không tìm thấy job highlight.")
        if clip.status not in ("QUEUED", "PROCESSING"):
            raise HTTPException(409, "Job này không còn ở trạng thái chờ tải lên.")

        stored = await storage.save_mp4_stream(
            agent.venue_id,
            clip.id,
            request.stream(),
            max_clip_bytes=max_clip_bytes,
            max_venue_bytes=max_venue_bytes,
        )
        clip.status = "READY"
        clip.edge_agent_id = agent.id
        clip.storage_key = stored.storage_key
        clip.size_bytes = stored.size_bytes
        clip.duration_seconds = duration_seconds
        clip.completed_at = utc_naive(now)
        clip.error_message = None
        db.commit()
        return {"id": clip.id, "status": clip.status, "size_bytes": clip.size_bytes}

    @edge_router.post("/highlight-jobs/{job_id}/fail")
    def fail_highlight_job(job_id: str, body: FailJobBody, agent: EdgeAgent, db: Db):
        clip = db.get(VenueHighlightClip, job_id)
        if clip is None or clip.venue_id != agent.venue_id:
            raise HTTPException(404, "Không tìm thấy job highlight.")
        if clip.status in ("READY", "EXPIRED"):
            raise HTTPException(409, "Job đã hoàn tất.")
        clip.status = "FAILED"
        clip.edge_agent_id = agent.id
        clip.error_message = body.error_message.strip()
        clip.completed_at = utc_naive(now_fn())
        db.commit()
        return {"id": clip.id, "status": clip.status}

    return router, edge_router, public_router
