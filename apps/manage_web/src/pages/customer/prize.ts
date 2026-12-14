import type { PrizeKind } from '../../api';
import { money } from '../../format';

export const REASON: Record<string, string> = {
  checkin: 'Check-in', streak_bonus: 'Thưởng chuỗi ngày', wheel: 'Vòng quay may mắn',
  // Điểm chuyển từ ứng dụng tích điểm cũ của quán.
  legacy_checkin: 'Check-in (ứng dụng cũ)', legacy_wheel: 'Vòng quay (ứng dụng cũ)',
  legacy_spin_buy: 'Đổi điểm lấy lượt quay', legacy_adjust: 'Quán điều chỉnh điểm', legacy: 'Điểm từ ứng dụng cũ',
};

export function prizeText(kind: PrizeKind, value: number, name: string): string {
  if (kind === 'points') return `+${value} điểm`;
  if (kind === 'discount_vnd') return `Giảm ${money(value)}`;
  if (kind === 'free_minutes') return `Miễn phí ${value} phút chơi`;
  if (kind === 'gift') return `Quà tặng: ${name}`;
  return name;
}
