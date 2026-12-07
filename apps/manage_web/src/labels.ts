import type { BookingStatus, DepositStatus, GameType, MatchMode, MatchStatus } from './api';

export const BOOKING_LABEL: Record<BookingStatus, { text: string; tone: 'ok' | 'warn' | 'info' | 'danger' | 'neutral' }> = {
  PENDING: { text: 'Chờ trả cọc', tone: 'warn' },
  CONFIRMED: { text: 'Đã xác nhận', tone: 'ok' },
  CHECKED_IN: { text: 'Đang chơi', tone: 'info' },
  CANCELLED: { text: 'Đã huỷ', tone: 'neutral' },
  EXPIRED: { text: 'Hết hạn giữ chỗ', tone: 'neutral' },
  NO_SHOW: { text: 'Không đến', tone: 'danger' },
};

export const DEPOSIT_LABEL: Record<DepositStatus, string> = {
  PENDING: 'Chưa trả', PAID: 'Đã cọc', APPLIED: 'Đã trừ vào hoá đơn', REFUNDED: 'Đã hoàn', FORFEITED: 'Mất cọc', CANCELLED: 'Đã huỷ',
};

export const GAME_LABEL: Record<GameType, string> = {
  pool_8: 'Pool 8 bi',
  pool_9: 'Pool 9 bi',
  pool_10: 'Pool 10 bi',
  carom: 'Carom',
  snooker: 'Snooker',
};

export const MATCH_MODE_LABEL: Record<MatchMode, string> = {
  ranked: 'Tính hạng Elo',
  friendly: 'Giao hữu',
};

export const MATCH_STATUS_LABEL: Record<MatchStatus, { text: string; tone: 'ok' | 'warn' | 'info' | 'danger' | 'neutral' }> = {
  WAITING: { text: 'Đang chờ đối thủ', tone: 'warn' },
  IN_PROGRESS: { text: 'Đang thi đấu', tone: 'info' },
  PENDING_CONFIRM: { text: 'Chờ xác nhận tỷ số', tone: 'warn' },
  COMPLETED: { text: 'Đã kết thúc', tone: 'ok' },
  DISPUTED: { text: 'Cần quầy phân xử', tone: 'danger' },
  CANCELLED: { text: 'Đã huỷ', tone: 'neutral' },
  EXPIRED: { text: 'Hết giờ chờ', tone: 'neutral' },
};
