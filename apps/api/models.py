from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, Integer, JSON, String, text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Table(Base):
    __tablename__ = "tables"
    __table_args__ = (CheckConstraint("hourly_rate >= 0"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(60))
    hourly_rate: Mapped[int] = mapped_column(Integer)
    memory: Mapped[dict] = mapped_column(JSON, default=dict)


class PlaySession(Base):
    __tablename__ = "play_sessions"
    __table_args__ = (
        Index("one_active_session_per_table", "table_id", unique=True,
              sqlite_where=text("status = 'ACTIVE'")),
        CheckConstraint("status IN ('ACTIVE', 'PAID')"),
        CheckConstraint("hourly_rate_snapshot >= 0"),
        CheckConstraint("total_amount IS NULL OR total_amount >= 0"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    table_id: Mapped[int] = mapped_column(ForeignKey("tables.id"))
    started_at: Mapped[datetime] = mapped_column(DateTime)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    status: Mapped[str] = mapped_column(String(12), default="ACTIVE")
    hourly_rate_snapshot: Mapped[int] = mapped_column(Integer)
    total_amount: Mapped[int | None] = mapped_column(Integer, nullable=True)
    trigger_source: Mapped[str] = mapped_column(String(32))
    evidence_source: Mapped[str | None] = mapped_column(String(20), nullable=True)


class DetectionEvent(Base):
    __tablename__ = "detection_events"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    table_id: Mapped[int] = mapped_column(ForeignKey("tables.id"), index=True)
    event_type: Mapped[str] = mapped_column(String(20))
    confidence: Mapped[float]
    timestamp: Mapped[datetime] = mapped_column(DateTime)
    source: Mapped[str] = mapped_column(String(20))
    payload: Mapped[dict] = mapped_column(JSON)
    result: Mapped[dict] = mapped_column(JSON)


LATEST_DETECTION_EVENTS_INDEX = Index(
    "ix_detection_events_latest", DetectionEvent.timestamp.desc(), DetectionEvent.id.desc(),
)


class HighlightClip(Base):
    __tablename__ = "highlight_clips"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    table_id: Mapped[int] = mapped_column(ForeignKey("tables.id"), index=True)
    session_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    status: Mapped[str] = mapped_column(String(16), default="PROCESSING")
    file_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    thumb_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    pre_seconds: Mapped[float]
    post_seconds: Mapped[float]
    duration_seconds: Mapped[float | None] = mapped_column(nullable=True)
    size_bytes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error_message: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, index=True)


class AlertLog(Base):
    __tablename__ = "alert_logs"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    table_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    event_type: Mapped[str] = mapped_column(String(32), index=True)
    channel: Mapped[str] = mapped_column(String(24))
    source: Mapped[str] = mapped_column(String(20))
    title: Mapped[str] = mapped_column(String(160))
    body: Mapped[str] = mapped_column(String(1000))
    has_photo: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String(16))
    attempts: Mapped[int] = mapped_column(Integer, default=1)
    error_message: Mapped[str | None] = mapped_column(String(250), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, index=True)
