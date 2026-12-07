"""Cấu hình Highlight được validate bằng Pydantic khi khởi động."""
from pydantic import BaseModel, ConfigDict, Field, model_validator


class HighlightConfig(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    enabled: bool = False
    buffer_seconds: float = Field(default=45.0, ge=10.0, le=180.0)
    default_pre_seconds: float = Field(default=20.0, ge=3.0, le=60.0)
    default_post_seconds: float = Field(default=3.0, ge=0.0, le=15.0)
    max_clip_seconds: float = Field(default=30.0, ge=5.0, le=90.0)
    buffer_fps: float = Field(default=15.0, ge=1.0, le=30.0)
    max_width: int = Field(default=1280, ge=320, le=1920)
    jpeg_quality: int = Field(default=80, ge=40, le=95)
    cooldown_seconds: float = Field(default=10.0, ge=0.0, le=300.0)
    crop_to_table_roi: bool = True
    roi_padding_ratio: float = Field(default=0.15, ge=0.0, le=0.5)
    retention_days: int = Field(default=7, ge=1, le=90)
    max_storage_mb: int = Field(default=2048, ge=100, le=50000)
    ffmpeg_path: str | None = None

    @model_validator(mode="after")
    def validate_durations(self) -> "HighlightConfig":
        if self.default_pre_seconds + self.default_post_seconds > self.max_clip_seconds:
            raise ValueError("default_pre_seconds + default_post_seconds must not exceed max_clip_seconds")
        if self.max_clip_seconds > self.buffer_seconds:
            raise ValueError("max_clip_seconds must not exceed buffer_seconds")
        return self
