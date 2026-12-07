"""Tính tiền giờ chơi. Quy tắc: làm tròn LÊN theo phút, tiền = ceil(phút × giá giờ / 60), VND số nguyên.
Bản độc lập của phòng quản lý (không import từ phòng demo)."""
from datetime import datetime, timedelta, timezone


def as_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def quote(start: datetime, end: datetime, hourly_rate: int) -> dict:
    elapsed_us = max(0, (as_utc(end) - as_utc(start)) // timedelta(microseconds=1))
    minutes = (elapsed_us + 60_000_000 - 1) // 60_000_000
    return {
        "elapsed_seconds": elapsed_us // 1_000_000,
        "billable_minutes": minutes,
        "amount_vnd": (minutes * hourly_rate + 59) // 60,
    }


def voucher_discount(kind: str, value: int, table_amount: int, gross: int, rate: int) -> int:
    if kind == "discount_vnd":
        return min(value, gross)
    return min(table_amount, (value * rate + 59) // 60)  # free_minutes: chỉ trừ vào tiền giờ
