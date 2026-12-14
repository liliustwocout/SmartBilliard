/**
 * Định tuyến bằng đường dẫn thường (/c/quan-a) thay cho #/c/quan-a.
 *
 * Trong mã vẫn dùng chuỗi dạng '#/...' (parseRoute, href của link, gợi ý từ máy chủ) để không phải sửa
 * hàng trăm chỗ; module này đổi qua lại với đường dẫn thật:
 * - currentHash(): đường dẫn hiện tại ở dạng '#/...'.
 * - navigate('#/x') hoặc navigate('/x'): đổi địa chỉ thành /x, báo cho Router.
 * - Bấm link href="#/x": chặn lại và đi /x, không tải lại trang.
 * - Địa chỉ cũ có '#/...' (mã QR đã in, link đã chia sẻ): tự đổi sang /... khi mở hoặc khi hash đổi.
 */

export const ROUTE_EVENT = 'sb:route';

/** '#/x?y' hoặc '/x?y' -> '/x?y'. */
export function toPath(href: string): string {
  const raw = href.startsWith('#') ? href.slice(1) : href;
  return raw.startsWith('/') ? raw : `/${raw}`;
}

/** Đường dẫn hiện tại ở dạng '#/...' mà parseRoute và các trang đang dùng. */
export function currentHash(): string {
  return `#${window.location.pathname || '/'}${window.location.search}`;
}

/** Đường dẫn tuyệt đối để chia sẻ hoặc in mã QR, ví dụ shareUrl('#/t/abc'). */
export function shareUrl(href: string): string {
  return `${window.location.origin}${toPath(href)}`;
}

function announce() {
  window.dispatchEvent(new Event(ROUTE_EVENT));
}

export function navigate(href: string, options: { replace?: boolean } = {}) {
  const next = toPath(href);
  const now = `${window.location.pathname}${window.location.search}`;
  if (next !== now || window.location.hash) {
    if (options.replace) window.history.replaceState(window.history.state, '', next);
    else window.history.pushState(null, '', next);
  }
  // Báo sau lượt hiện tại, như sự kiện hashchange trước đây: trạng thái đặt cùng lúc (vd. đăng xuất) kịp cập nhật.
  window.setTimeout(announce, 0);
}

/** Đổi địa chỉ '#/...' cũ thành đường dẫn thường, không tạo thêm lịch sử. Trả về true nếu có đổi. */
export function upgradeLegacyHash(): boolean {
  const hash = window.location.hash;
  if (!hash.startsWith('#/')) return false;
  window.history.replaceState(window.history.state, '', toPath(hash));
  return true;
}

function onClick(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const anchor = (event.target as Element | null)?.closest?.('a');
  const href = anchor?.getAttribute('href');
  if (!anchor || !href || !href.startsWith('#/')) return;
  if (anchor.target && anchor.target !== '_self') return;
  event.preventDefault();
  navigate(href);
}

function onHashChange() {
  if (upgradeLegacyHash()) announce();
}

let installed = false;

/** Gắn một lần khi khởi động. Trả về hàm gỡ (dùng trong test). */
export function installRouter(): () => void {
  upgradeLegacyHash();
  if (installed) return () => {};
  installed = true;
  document.addEventListener('click', onClick);
  window.addEventListener('hashchange', onHashChange);
  window.addEventListener('popstate', announce);
  return () => {
    installed = false;
    document.removeEventListener('click', onClick);
    window.removeEventListener('hashchange', onHashChange);
    window.removeEventListener('popstate', announce);
  };
}
