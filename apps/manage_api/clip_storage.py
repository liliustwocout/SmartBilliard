"""Lưu trữ tệp MP4 Highlight phía Phòng quản lý qua interface ClipStorage (mặc định ổ đĩa VPS)."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import AsyncIterator, Protocol

from fastapi import HTTPException


@dataclass(frozen=True)
class StoredClip:
    storage_key: str
    size_bytes: int


class ClipStorage(Protocol):
    async def save_mp4_stream(
        self,
        venue_id: int,
        clip_id: str,
        chunks: AsyncIterator[bytes],
        *,
        max_clip_bytes: int,
        max_venue_bytes: int,
    ) -> StoredClip: ...

    def resolve_path(self, storage_key: str) -> Path | None: ...

    def delete(self, storage_key: str | None) -> None: ...


class LocalDiskClipStorage:
    """Lưu MP4 cục bộ theo từng quán: `venue_<id>/<clip_id>.mp4` (chuẩn bị sẵn để thay bằng R2/S3)."""

    def __init__(self, root_dir: Path) -> None:
        self.root_dir = root_dir.resolve()

    def _venue_dir(self, venue_id: int) -> Path:
        target = (self.root_dir / f"venue_{int(venue_id)}").resolve()
        if target.parent != self.root_dir:
            raise ValueError("Thư mục quán không hợp lệ.")
        target.mkdir(parents=True, exist_ok=True)
        return target

    def venue_usage_bytes(self, venue_id: int) -> int:
        vdir = self._venue_dir(venue_id)
        return sum(p.stat().st_size for p in vdir.glob("*.mp4") if p.is_file() and not p.name.endswith(".tmp.mp4"))

    async def save_mp4_stream(
        self,
        venue_id: int,
        clip_id: str,
        chunks: AsyncIterator[bytes],
        *,
        max_clip_bytes: int,
        max_venue_bytes: int,
    ) -> StoredClip:
        safe_id = Path(clip_id).name
        if not safe_id or safe_id != clip_id or "/" in clip_id or "\\" in clip_id:
            raise HTTPException(400, "Mã clip không hợp lệ.")

        vdir = self._venue_dir(venue_id)
        tmp_path = (vdir / f"{safe_id}.tmp.mp4").resolve()
        final_path = (vdir / f"{safe_id}.mp4").resolve()
        if final_path.parent != vdir:
            raise HTTPException(400, "Đường dẫn clip không hợp lệ.")

        existing_bytes = self.venue_usage_bytes(venue_id)
        total = 0
        header = bytearray()
        try:
            with tmp_path.open("wb") as fh:
                async for chunk in chunks:
                    if not chunk:
                        continue
                    total += len(chunk)
                    if total > max_clip_bytes:
                        raise HTTPException(413, f"Tệp MP4 vượt giới hạn {max_clip_bytes // (1024 * 1024)} MB.")
                    if existing_bytes + total > max_venue_bytes:
                        raise HTTPException(413, "Dung lượng lưu trữ Highlight của quán đã đầy.")
                    if len(header) < 16:
                        need = 16 - len(header)
                        header.extend(chunk[:need])
                    fh.write(chunk)
        except HTTPException:
            tmp_path.unlink(missing_ok=True)
            raise
        except Exception as err:
            tmp_path.unlink(missing_ok=True)
            raise HTTPException(500, f"Lỗi lưu tệp highlight: {err}") from err

        if total < 16 or bytes(header[4:8]) != b"ftyp":
            tmp_path.unlink(missing_ok=True)
            raise HTTPException(400, "Dữ liệu tải lên không phải tệp MP4 hợp lệ (thiếu ftyp).")

        tmp_path.replace(final_path)
        rel_key = f"venue_{int(venue_id)}/{safe_id}.mp4"
        return StoredClip(storage_key=rel_key, size_bytes=total)

    def resolve_path(self, storage_key: str) -> Path | None:
        if not storage_key:
            return None
        candidate = (self.root_dir / storage_key).resolve()
        try:
            candidate.relative_to(self.root_dir)
        except ValueError:
            return None
        if not candidate.is_file():
            return None
        return candidate

    def delete(self, storage_key: str | None) -> None:
        if not storage_key:
            return
        path = self.resolve_path(storage_key)
        if path is not None:
            path.unlink(missing_ok=True)
