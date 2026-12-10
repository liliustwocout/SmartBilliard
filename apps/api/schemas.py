from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictInt


class SimulatedObservation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    event_id: UUID
    table_id: int = Field(ge=1, le=8)
    present: bool = True
    confidence: float = Field(default=.9, ge=0, le=1)
    ambiguous: bool = False
    cue_confidence: float | None = Field(default=None, ge=0, le=1)
    activity_state: Literal["PLAYING", "NOT_PLAYING", "UNKNOWN"] | None = None
    felt_motion: bool = False
    sides_visited: int = 1


class IngestionObservation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    event_id: UUID
    table_id: int = Field(ge=1, le=8)
    present: bool = True
    confidence: float = Field(default=.85, ge=0, le=1)
    ambiguous: bool = False
    cue_confidence: float | None = Field(default=None, ge=0, le=1)
    activity_state: Literal["PLAYING", "NOT_PLAYING", "UNKNOWN"] | None = None
    felt_motion: bool = False
    sides_visited: int = 1
    source: Literal["CAMERA", "VIDEO", "SIMULATED"] = "CAMERA"
    track_ids: list[int] = Field(default_factory=list)
    people_count: int = 1


class VideoActionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filename: str = Field(min_length=1, max_length=255)


class VideoSeekRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    seconds: float = Field(ge=0.0, allow_inf_nan=False)


class GenerateDemoRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    duration_seconds: float = Field(default=35.0, ge=2.0, le=600.0)


class ExtractDatasetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filename: str = Field(min_length=1, max_length=255)
    interval: float = Field(default=2.0, ge=0.2, le=60.0)


class HighlightCaptureRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    table_id: int = Field(ge=1, le=8)
    pre_seconds: float | None = Field(default=None, ge=3.0, le=60.0)
    post_seconds: float | None = Field(default=None, ge=0.0, le=15.0)


class HighlightToggleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


class AlertToggleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool | None = None
    include_snapshot: bool | None = None


class AlertTestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str | None = Field(default=None, max_length=300)
    include_snapshot: bool = False


class AlertBilledTablesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    table_ids: list[StrictInt]
