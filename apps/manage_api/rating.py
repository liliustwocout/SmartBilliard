"""Tính điểm Elo cho các trận đấu QR Matching (hàm thuần, không phụ thuộc DB/IO)."""
from typing import Literal

INITIAL_ELO = 1000
MIN_ELO = 100
MAX_RANKED_PAIR_PER_DAY = 3

Discipline = Literal["pool", "carom", "snooker"]
DISCIPLINES: tuple[Discipline, ...] = ("pool", "carom", "snooker")

ELO_TIERS: tuple[tuple[int, str, str], ...] = (
    (0, "beginner", "Tân thủ"),
    (950, "amateur", "Phong trào"),
    (1050, "intermediate", "Khá"),
    (1150, "advanced", "Bán chuyên"),
    (1300, "master", "Cao thủ"),
    (1500, "grandmaster", "Kiện tướng"),
)


def discipline_for_game(game_type: str) -> Discipline:
    """Quy đổi thể thức thi đấu sang nhóm bộ môn Elo."""
    if game_type == "carom":
        return "carom"
    if game_type == "snooker":
        return "snooker"
    return "pool"


def elo_tier(elo: int) -> dict:
    """Phân bậc Elo và mốc lên bậc tiếp theo."""
    idx = max(i for i, (threshold, _, _) in enumerate(ELO_TIERS) if elo >= threshold)
    min_elo, code, name = ELO_TIERS[idx]
    next_row = ELO_TIERS[idx + 1] if idx + 1 < len(ELO_TIERS) else None
    return {
        "code": code,
        "name": name,
        "min_elo": min_elo,
        "next_elo": next_row[0] if next_row else None,
        "next_name": next_row[2] if next_row else None,
    }


def win_rate_pct(wins: int, matches_played: int) -> int:
    """Tỷ lệ thắng làm tròn phần trăm nguyên."""
    return round(wins * 100 / matches_played) if matches_played > 0 else 0


def k_factor(matches_played: int) -> int:
    """Hệ số K giảm dần khi số trận tăng để Elo ổn định hơn."""
    if matches_played < 10:
        return 32
    if matches_played < 30:
        return 24
    return 16


def expected_score(elo_a: int, elo_b: int) -> float:
    """Xác suất thắng kỳ vọng của A trước B theo công thức Elo chuẩn."""
    return 1.0 / (1.0 + 10.0 ** ((elo_b - elo_a) / 400.0))


def calculate_elo_update(
    elo_a: int,
    played_a: int,
    elo_b: int,
    played_b: int,
    winner: Literal["a", "b"],
) -> tuple[int, int, int, int]:
    """Tính Elo mới và chênh lệch (số nguyên) cho cặp đấu A vs B.

    Trả về `(new_a, delta_a, new_b, delta_b)` với sàn tối thiểu `MIN_ELO`.
    """
    exp_a = expected_score(elo_a, elo_b)
    exp_b = 1.0 - exp_a
    actual_a = 1.0 if winner == "a" else 0.0
    actual_b = 1.0 - actual_a

    raw_delta_a = round(k_factor(played_a) * (actual_a - exp_a))
    raw_delta_b = round(k_factor(played_b) * (actual_b - exp_b))

    if winner == "a" and raw_delta_a == 0:
        raw_delta_a = 1
    if winner == "b" and raw_delta_b == 0:
        raw_delta_b = 1
    if winner == "a" and raw_delta_b == 0:
        raw_delta_b = -1
    if winner == "b" and raw_delta_a == 0:
        raw_delta_a = -1

    new_a = max(MIN_ELO, elo_a + raw_delta_a)
    new_b = max(MIN_ELO, elo_b + raw_delta_b)
    return new_a, new_a - elo_a, new_b, new_b - elo_b
