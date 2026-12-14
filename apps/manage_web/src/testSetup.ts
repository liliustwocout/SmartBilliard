import { beforeEach } from 'vitest';

// Định tuyến bằng đường dẫn: mỗi test bắt đầu ở trang gốc, không mang theo đường dẫn của test trước.
beforeEach(() => {
  if (typeof window !== 'undefined') window.history.replaceState(null, '', '/');
});
