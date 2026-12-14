// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ROUTE_EVENT, currentHash, installRouter, navigate, shareUrl, toPath, upgradeLegacyHash } from './router';

let uninstall: (() => void) | undefined;
afterEach(() => { uninstall?.(); uninstall = undefined; document.body.innerHTML = ''; });

describe('router (đường dẫn thường thay cho #/)', () => {
  it('đổi qua lại giữa #/ và đường dẫn', () => {
    expect(toPath('#/c/quan-a/my/spin')).toBe('/c/quan-a/my/spin');
    expect(toPath('/venues/3')).toBe('/venues/3');
    expect(toPath('#/')).toBe('/');
    window.history.replaceState(null, '', '/c/quan-a?x=1');
    expect(currentHash()).toBe('#/c/quan-a?x=1');
    expect(shareUrl('#/t/abc')).toBe(`${window.location.origin}/t/abc`);
  });

  it('địa chỉ cũ có #/ (mã QR đã in) được đổi sang đường dẫn, không thêm lịch sử', () => {
    window.history.replaceState(null, '', '/#/t/QR123');
    const before = window.history.length;
    expect(upgradeLegacyHash()).toBe(true);
    expect(window.location.pathname).toBe('/t/QR123');
    expect(window.location.hash).toBe('');
    expect(window.history.length).toBe(before);
    expect(upgradeLegacyHash()).toBe(false);
  });

  it('navigate đẩy đường dẫn mới và báo cho Router', async () => {
    const heard = vi.fn();
    window.addEventListener(ROUTE_EVENT, heard);
    navigate('#/bookings');
    expect(window.location.pathname).toBe('/bookings');
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    window.removeEventListener(ROUTE_EVENT, heard);
  });

  it('bấm link href="#/..." đi theo đường dẫn, không tải lại; Ctrl+bấm và target=_blank để trình duyệt xử lý', () => {
    uninstall = installRouter();
    document.body.innerHTML = '<a id="a" href="#/customers">Khách</a><a id="b" href="#/menu" target="_blank">Menu</a>';
    const plain = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    document.getElementById('a')!.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe('/customers');

    const withCtrl = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
    document.getElementById('a')!.dispatchEvent(withCtrl);
    expect(withCtrl.defaultPrevented).toBe(false);
    const blank = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    document.getElementById('b')!.dispatchEvent(blank);
    expect(blank.defaultPrevented).toBe(false);
  });
});
