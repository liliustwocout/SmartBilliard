// Chụp màn hình thật của web quản lý (CSDL quay video) để dựng video giới thiệu.
// Cần: scripts/run_video_demo_api.py (8110) và vite.video.config.ts (5184) đang chạy.
// Dùng Chrome cài sẵn qua DevTools Protocol, không cần thư viện ngoài (Node 22 có WebSocket sẵn).
// Chạy: node scripts/video/capture_screens.mjs <thư-mục-ra>
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const OUT = process.argv[2] ?? 'video/intro/assets/screens';
const WEB = 'http://127.0.0.1:5184';
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9333;
// Tài khoản thử nghiệm do scripts/seed_video_demo.py tạo trong CSDL cục bộ.
const OWNER = { login: 'chuquan', password: 'SaoMai-Video-2026' };
const CUSTOMER = { login: process.env.VIDEO_CUSTOMER_PHONE, password: 'Khach-Video-2026', venue_slug: 'sao-mai' };

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function cdpPage(url) {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const target = await res.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  const send = (method, params = {}) => new Promise((ok, bad) => {
    const n = ++id;
    const timer = setTimeout(() => bad(new Error(`${method}: quá 30 giây`)), 30000);
    pending.set(n, m => { clearTimeout(timer); return m.error ? bad(new Error(`${method}: ${m.error.message}`)) : ok(m.result); });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  return { send, close: () => ws.close() };
}

async function evaluate(page, expression) {
  const r = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description ?? ''));
  return r.result.value;
}

async function session(name, size, account, shots) {
  const page = await cdpPage('about:blank');
  await page.send('Page.enable');
  // Giờ trình duyệt theo đồng hồ giả lập của CSDL quay video (lời chào, ngày hiển thị khớp buổi tối).
  try {
    const clock = JSON.parse(readFileSync('data/video_demo.clock.json', 'utf8'));
    const offset = new Date(clock.fake_now).getTime() - new Date(clock.real_at).getTime();
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const O = ${offset}; const R = Date; const now = R.now.bind(R);
      class D extends R { constructor(...a) { if (a.length) super(...a); else super(now() + O); } static now() { return now() + O; } }
      window.Date = D; })();` });
  } catch { /* không có đồng hồ giả lập: dùng giờ thật */ }
  await page.send('Emulation.setDeviceMetricsOverride', { width: size.w, height: size.h, deviceScaleFactor: size.scale, mobile: size.mobile });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }] });
  await page.send('Page.navigate', { url: `${WEB}/#/login` });
  await sleep(1500);
  const user = await evaluate(page, `fetch('/api/auth/login', {method:'POST', credentials:'include', headers:{'Content-Type':'application/json'}, body: JSON.stringify(${JSON.stringify(account)})}).then(r => r.json())`);
  if (!user.id) throw new Error(`${name}: đăng nhập lỗi ${JSON.stringify(user)}`);
  // Tắt lời nhắc của linh vật để không che màn hình (chỉ trong trình duyệt chụp này).
  await evaluate(page, `localStorage.setItem('tronvo:muted:${user.id}', '1'); localStorage.setItem('smartbilliard.theme', 'light'); true`);
  await page.send('Page.reload');  // đổi hash không tải lại trang: tải lại để ứng dụng đọc phiên đăng nhập mới
  await sleep(2000);
  for (const shot of shots) {
    await evaluate(page, `location.hash = ${JSON.stringify(shot.hash.slice(1))}; true`);
    await sleep(shot.wait ?? 2500);
    await evaluate(page, `document.querySelectorAll('.ai-alert-stack, .mascot-dock').forEach(e => e.remove()); window.scrollTo(0, ${shot.scroll ?? 0}); true`);
    if (shot.action) { await evaluate(page, shot.action); await sleep(shot.after ?? 1500); }
    const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    writeFileSync(join(OUT, `${shot.file}.png`), Buffer.from(data, 'base64'));
    console.log('đã chụp', shot.file);
  }
  page.close();
}

const DESKTOP = { w: 1600, h: 900, scale: 1.2, mobile: false };
const PHONE = { w: 390, h: 844, scale: 3, mobile: true };

mkdirSync(OUT, { recursive: true });
const launch = () => spawn(CHROME, [`--remote-debugging-port=${PORT}`, '--headless=new', '--no-first-run', '--hide-scrollbars',
  `--user-data-dir=${mkdtempSync(join(tmpdir(), 'sb-cap-'))}`, 'about:blank'], { stdio: 'ignore' });
async function withChrome(fn) {
  const chrome = launch();
  try { await sleep(2000); await fn(); } finally { chrome.kill(); await sleep(1000); }
}
await withChrome(async () => {
  await session('owner', DESKTOP, OWNER, [
    { file: 'owner-dashboard', hash: '#/' },
    { file: 'owner-dashboard-tables', hash: '#/', scroll: 260 },
    { file: 'owner-checkout', hash: '#/', action: "[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Tính tiền')?.click(); true", after: 2500 },
    { file: 'owner-reports', hash: '#/reports', wait: 3500 },
    { file: 'owner-reports-detail', hash: '#/reports', wait: 3500, scroll: 650 },
    { file: 'owner-history', hash: '#/history' },
    { file: 'owner-bookings', hash: '#/bookings' },
    { file: 'owner-customers', hash: '#/customers' },
    { file: 'owner-game', hash: '#/game' },
    { file: 'owner-matches', hash: '#/matches' },
    { file: 'owner-menu', hash: '#/menu' },
    { file: 'owner-tables', hash: '#/tables' },
  ]);
});
await withChrome(async () => {
  if (CUSTOMER.login) {
    await session('customer', PHONE, CUSTOMER, [
      { file: 'cust-home', hash: '#/c/sao-mai' },
      { file: 'cust-spin', hash: '#/c/sao-mai/my/spin' },
      { file: 'cust-wallet', hash: '#/c/sao-mai/my/wallet' },
      { file: 'cust-book', hash: '#/c/sao-mai/my/book' },
      { file: 'cust-bookings', hash: '#/c/sao-mai/my/bookings' },
      { file: 'cust-rank', hash: '#/c/sao-mai/my/rank' },
      { file: 'cust-matches', hash: '#/c/sao-mai/my/matches' },
      { file: 'cust-history', hash: '#/c/sao-mai/my/history' },
      { file: 'cust-profile', hash: '#/c/sao-mai/my/profile' },
    ]);
  }
});
