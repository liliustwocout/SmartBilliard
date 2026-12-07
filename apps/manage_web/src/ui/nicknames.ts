// Biệt danh gợi ý, kiểu Gen Z, tối đa 24 ký tự.
export const NAME_IDEAS = [
  'Cơ thủ số 8',
  'Bi Vàng',
  'Gậy Thần',
  'Vua Băng Đôi',
  'Bi Đỏ Lì Đòn',
  'Thánh Ăn Lỗ Góc',
  'Sát Thủ Bi Cái',
  'Chill Guy Bi-a',
  'Gà Mờ Có Võ',
  'Cơ Thủ Hệ Chill',
  'Đỉnh Nóc Kịch Trần',
  'Bi-a Pro Max',
  'Khum Biết Chơi',
  'Flex Nhẹ Cú Băng',
  'Gậy Ơi Gánh Tui',
  'Real Cơ Thủ',
  'Trùm Đánh Trượt',
  'Ăn Bi Như Ăn Kẹo',
  'Bi Hệ Giải Trí',
  'Tấu Hài Bàn 3',
  'Báo Thủ Bi Cái',
  'Hệ Tâm Linh Ngắm Bi',
  'Ét O Ét Bi Lăn',
  'Mãi Đỉnh Mãi Đỉnh',
  'Sigma Bi Số 8',
  'Slay Ba Băng',
  'Cơ Thủ Ét Xì Ti',
  'Thánh Đánh Hụt',
  'Bi Cái Lạc Trôi',
  'Cú Lừa Bàn 5',
  'Tiểu Tam Bi Số 8',
  'Ny Của Gậy Cơ',
  'Chúa Hề Lỗ Giữa',
  'Mấy Ai Ngờ Vào Lỗ',
  'Xịn Xò Từng Cú',
  'Hơi Bị Đỉnh',
  'Ông Hoàng Đánh Hụt',
];

/** Một biệt danh ngẫu nhiên, khác tên đang có. */
export function randomName(current = ''): string {
  const pool = NAME_IDEAS.filter(name => name !== current);
  return pool[Math.floor(Math.random() * pool.length)];
}
