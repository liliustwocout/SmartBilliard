"""Tính điểm Elo cho các trận đấu QR Matching (hàm thuần, không phụ thuộc DB/IO)."""
from typing import Literal

INITIAL_ELO = 1000
MIN_ELO = 100
MAX_RANKED_PAIR_PER_DAY = 3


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
