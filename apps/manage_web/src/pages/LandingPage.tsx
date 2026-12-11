import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { AnimatePresence } from 'motion/react';
import QRCode from 'qrcode';
import { api } from '../api';
import type { PublicGuest, WheelPrizePublic } from '../api';
import { useNow } from '../useNow';
import { Badge } from '../ui/components';
import { BrandBall } from '../ui/FeltTable';
import { Art } from '../ui/Illustrations';
import { Mascot } from '../ui/Mascot';
import { jumpTo, toTop, useScrollState, useSmoothScroll } from '../ui/ScrollAids';
import { PoolBalls } from '../ui/PoolBalls';
import { LandingWheel } from '../ui/LandingWheel';
import { ShopDemo } from '../ui/ShopDemo';
import { PricingPlans, TeamBlock } from '../ui/LandingParts';
import type { Item } from '../ui/LandingParts';
import { LandingNav } from '../ui/landing/LandingNav';
import { ClockDock, TableClock } from '../ui/landing/TableClock';
import { BigWord, Magnetic, Marquee, RiseWords, ScrollWords, spot } from '../ui/landing/Effects';
import { CameraStory, CueTimeline, StackCards } from '../ui/landing/Stories';
import { MatchDemo } from '../ui/landing/MatchDemo';
import cameraShot from '../assets/hero/camera.webp';
import hintShot from '../assets/hero/hint.webp';
import confirmShot from '../assets/hero/confirm.webp';
import boxShot from '../assets/art/box.webp';
import './landing.css';

const STEPS: Item[] = [
  ['name', 'Nhập tên của bạn', 'Chỉ cần nhập tên là vào bản chơi thử, không cần số điện thoại hay mật khẩu.'],
  ['checkin', 'Check-in và vòng quay', 'Check-in tích điểm, giả lập thêm ngày để quay thưởng và nhận voucher vào ví.'],
  ['versus', 'Đủ mọi tính năng khách', 'Ghép trận QR tính Elo, đặt bàn, xem lịch sử chơi và lưu highlight mô phỏng.'],
];
const FEATURES: Item[] = [
  ['bill', 'Mở bàn và tính tiền', 'Chốt giá giờ lúc mở, cộng đồ uống, in hoá đơn.'],
  ['calendar', 'Đặt lịch online', 'Chọn ngày, bàn và khung giờ trống.'],
  ['chart', 'Báo cáo doanh thu', 'Xem theo ngày, tuần, tháng, từng bàn và xuất CSV.'],
  ['gift', 'Tích điểm và quay thưởng', 'Check-in hằng ngày, tích chuỗi và dùng voucher khi thanh toán.'],
];
const PROBLEMS: Item[] = [
  ['clock', 'Giờ chơi ghi bằng tay', 'Chủ quán vừa đứng quầy vừa phục vụ, quên bấm giờ hoặc ghi nhầm là tính sai tiền, khách dễ thắc mắc.'],
  ['ledger', 'Cuối ngày khó đối soát', 'Sổ giấy, tiền mặt và đồ uống nằm mỗi nơi một ít. Chủ quán vắng mặt thì khó biết bàn nào đã chơi bao lâu.'],
  ['watch', 'Cần người trông bàn', 'Chủ quán phải luôn để mắt xem bàn nào đang chơi, bàn nào trống, khó rời quầy.'],
  ['leave', 'Khách chơi xong là đi', 'Quán nhỏ thường không có cách tích điểm hay tặng quà để khách muốn quay lại.'],
];
const SHOP_FLOW: Item[] = [
  ['table', 'Mở bàn', 'Chủ quán bấm mở, giá giờ được chốt tại lúc đó.'],
  ['drink', 'Gọi dịch vụ', 'Đồ uống, đồ ăn gọi thêm được cộng vào đúng bàn đang chơi.'],
  ['cash', 'Thu tiền', 'Máy chủ tính tiền giờ và tiền món, in hoá đơn.'],
  ['report', 'Xem báo cáo', 'Chủ quán xem doanh thu theo ngày, tuần, tháng và từng bàn.'],
];
const CAMERA_FLOW: Item[] = [
  ['camera', 'Camera nhìn bàn', 'Camera IP sẵn có của quán quay khu vực bàn chơi.'],
  ['box', 'Máy tại quán phân tích', 'Hình được xử lý ngay trên máy nhỏ đặt ở quán.'],
  ['hint', 'Gợi ý cho chủ quán', 'Máy báo bàn nào có vẻ đang chơi mà chưa mở giờ.'],
  ['staff', 'Chủ quán xác nhận', 'Chủ quán xem lại rồi bấm mở bàn. Máy chỉ gợi ý, chủ quán quyết định.'],
];
const CAMERA_SHOTS = [
  { src: cameraShot, alt: 'Hình vẽ camera trên trần chiếu xuống bàn, có khung quanh bàn và người chơi' },
  { src: boxShot, alt: 'Hình vẽ chiếc máy nhỏ đặt tại quán để phân tích hình' },
  { src: hintShot, alt: 'Hình vẽ người đứng quầy nhận lời nhắc trên máy tính bảng' },
  { src: confirmShot, alt: 'Hình vẽ người đứng quầy bấm xác nhận mở bàn trên máy tính bảng' },
];
const MATCH_FLOW: Item[] = [
  ['qr', 'Quét QR tại bàn', 'Hai người chơi quét mã trên bàn để lập trận.'],
  ['versus', 'Quản lý trận đấu', 'Ghi ai đấu với ai, tỷ số và kết quả.'],
  ['rank', 'Bảng xếp hạng', 'Thứ hạng cơ thủ cập nhật sau mỗi trận.'],
  ['profile', 'Hồ sơ cơ thủ', 'Mỗi người xem lại các trận và thành tích của mình.'],
];
const TICKER = ['Mở bàn', 'Tính giờ', 'Cộng đồ uống', 'In hoá đơn', 'Đặt lịch', 'Tích điểm', 'Vòng quay', 'Ghép trận QR', 'Bảng xếp hạng', 'Camera AI', 'Cảnh báo Telegram'];
const CAMERA_MODES = (
  <div className="faq-answer">
    <p>Tuỳ quán chọn một trong hai chế độ:</p>
    <div className="faq-modes">
      <div className="faq-mode">
        <span className="faq-mode-icon" aria-hidden="true">✓</span>
        <strong>Chủ quán xác nhận</strong>
        <span>Camera thấy có người chơi thì báo cho chủ quán. Chủ quán bấm mới mở bàn.</span>
      </div>
      <div className="faq-mode faq-mode-ai">
        <span className="faq-mode-icon" aria-hidden="true">AI</span>
        <strong>AI tự mở bàn</strong>
        <span>Camera thấy có người chơi là AI mở bàn ngay, chủ quán không phải bấm.</span>
      </div>
    </div>
    <p className="faq-foot">Giờ chơi tính từ lúc mở bàn. Thu tiền thì chủ quán vẫn tự bấm.</p>
  </div>
);
const FAQS: [string, ReactNode][] = [
  ['Camera có tự mở bàn, tính tiền không?', CAMERA_MODES],
  ['Quán tôi nên chọn gói nào?', 'Quán gia đình, chủ tự đứng quầy thì gói Cơ bản là đủ. Quán có thuê nhân viên, cần chấm công và muốn giữ khách quen bằng tích điểm thì chọn Tiêu chuẩn. Gói Cao cấp dành cho quán muốn camera tự đối soát giờ chơi và báo khi có bàn chơi mà chưa mở giờ.'],
  ['Gói Cao cấp cần mua thêm gì?', 'Một Mini PC đặt tại quán, mua một lần 5.000.000 ₫, cộng phí triển khai 500.000 ₫. Máy dùng luôn camera IP quán đang có, không phải thay bàn hay lắp camera mới.'],
  ['Hình ảnh từ camera có bị gửi đi đâu không?', 'Hình được xử lý ngay trên Mini PC ở quán. Chỉ khi phát hiện sai lệch, ảnh kèm cảnh báo mới được gửi tới Telegram hoặc Zalo của chủ quán.'],
  ['Trả trước 6 hoặc 12 tháng thì được giảm bao nhiêu?', 'Mỗi gói giảm một mức khác nhau. Chọn 6 tháng hoặc 12 tháng ở bảng giá để xem giá mỗi tháng và số tiền tiết kiệm của từng gói.'],
  ['Quán cần mua thiết bị gì để dùng?', 'Phần quản lý chạy trên trình duyệt của điện thoại hoặc máy tính và cần có Internet.'],
  ['Điểm và voucher có đổi ra tiền được không?', 'Không. Điểm và voucher chỉ dùng tại quán.'],
  ['Chơi thử có cần số điện thoại không?', 'Không, chỉ cần nhập tên là vào. Bạn thử được check-in, vòng quay, ghép trận, đặt bàn và highlight (đối thủ, quầy và camera là mô phỏng). Tài khoản chơi thử gắn với trình duyệt này, đăng xuất là mất.'],
];
const SECTIONS: [string, string][] = [
  ['thuc-trang', 'Thực trạng'], ['giai-phap', 'Giải pháp'], ['camera', 'Camera AI'], ['cach-hoat-dong', 'Cách hoạt động'],
  ['choi-thu', 'Chơi thử'], ['thi-dau', 'Thi đấu'], ['bang-gia', 'Bảng giá'], ['hoi-dap', 'Hỏi đáp'],
];
const SECTION_IDS = SECTIONS.map(([id]) => id);

const HEADLINE = 'Giải pháp tính giờ, tính tiền cho quán bi-a.';
const RACK_AT: [number, number] = [0.5, 0.5]; // cụm bi đặt giữa hero

/** Ngọn đèn treo trên bàn đi theo con trỏ hoặc ngón tay. */
function moveLamp(e: ReactPointerEvent<HTMLElement>) {
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  el.style.setProperty('--lx', `${((e.clientX - r.left) / r.width) * 100}%`);
  el.style.setProperty('--ly', `${((e.clientY - r.top) / r.height) * 100}%`);
}

export function LandingPage() {
  const [guest, setGuest] = useState<PublicGuest | null>(null);
  const [qr, setQr] = useState('');
  useSmoothScroll();
  const { progress, active, far } = useScrollState(SECTION_IDS);
  const [prizes, setPrizes] = useState<WheelPrizePublic[]>([]);
  const pageUrl = `${window.location.origin}/`;
  const playHref = guest?.enabled ? '#/play' : '#/quay-thu';

  // Đồng hồ bàn của người xem: chạy từ lúc mở trang, bấm Tính tiền thì dừng.
  const [table, setTable] = useState<{ start: number; end: number | null }>(() => ({ start: Date.now(), end: null }));
  const now = useNow(1000);
  const seconds = Math.max(0, Math.floor(((table.end ?? now) - table.start) / 1000));
  const heroRef = useRef<HTMLElement>(null);

  // Vào từ trang khác (ví dụ sau khi đăng xuất) vẫn bắt đầu ở đầu trang.
  useEffect(() => { document.documentElement.scrollTop = 0; }, []);

  useEffect(() => {
    let cancelled = false;
    api<PublicGuest>('/public/guest')
      .then(data => { if (!cancelled) setGuest(data); })
      .catch(() => { if (!cancelled) setGuest(null); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!guest?.enabled) return;
    let cancelled = false;
    api<{ prizes: WheelPrizePublic[] }>('/public/guest/wheel')
      .then(data => { if (!cancelled) setPrizes(data.prizes ?? []); })
      .catch(() => { if (!cancelled) setPrizes([]); });
    return () => { cancelled = true; };
  }, [guest?.enabled]);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(pageUrl, { width: 280, margin: 2, errorCorrectionLevel: 'M' })
      .then(url => { if (!cancelled) setQr(url); })
      .catch(() => { if (!cancelled) setQr(''); });
    return () => { cancelled = true; };
  }, [pageUrl]);

  return (
    <main className="lp">
      <LandingNav sections={SECTIONS} active={active} progress={progress} />

      <section className="lp-hero" ref={heroRef} onPointerMove={moveLamp}>
        <div className="lp-felt" aria-hidden="true" />
        <PoolBalls rack={RACK_AT} />
        <div className="lp-hero-in">
          <div className="lp-hero-copy">
            <h1 aria-label={HEADLINE}>
              {HEADLINE.split(' ').map((word, i) => (
                <span key={i} aria-hidden="true"><span className="lp-hero-mask"><span className="lp-hero-word" style={{ animationDelay: `${120 + i * 70}ms` }}>{word}</span></span>{' '}</span>
              ))}
            </h1>
            <p className="lp-hero-sub">Mở bàn, tính giờ, cộng đồ uống và in hoá đơn ngay trên điện thoại. Khách quen được tích điểm và quay thưởng mỗi lần ghé quán.</p>
            <div className="lp-hero-btns">
              <Magnetic><a className="btn btn-primary btn-lg lp-btn-glow" href={playHref}>Chơi thử</a></Magnetic>
              <button type="button" className="btn btn-lg lp-btn-line" onClick={() => jumpTo('cach-hoat-dong')}>Xem cách hoạt động</button>
            </div>
            <p className="lp-hero-note">{guest?.enabled
              ? 'Chỉ cần tên. Dùng thử mọi tính năng của khách; đối thủ, quầy và camera là mô phỏng.'
              : 'Quay thử vòng may mắn ngay trên trình duyệt, không cần đăng ký.'}</p>
          </div>
          <TableClock start={table.start} end={table.end} seconds={seconds}
            onStop={() => setTable(t => ({ ...t, end: Date.now() }))}
            onReset={() => setTable({ start: Date.now(), end: null })} />
        </div>
      </section>

      <Marquee items={TICKER} />

      <section className="lp-section lp-problem" id="thuc-trang">
        <div className="lp-wrap lp-split">
          <div className="lp-head lp-sticky-head">
            <h2 className="lp-h2"><RiseWords text="Cuối ngày, sổ giấy không khớp tiền." /></h2>
            <ScrollWords className="lp-say" text="Quán nhỏ thường chỉ có một người vừa đứng quầy vừa phục vụ. Giờ chơi ghi tay, đồ uống ghi một nơi, tiền mặt để một nơi, và cuối ngày không ai chắc bàn nào đã chơi bao lâu." />
          </div>
          <StackCards items={PROBLEMS} />
        </div>
      </section>

      <section className="lp-section lp-solution" id="giai-phap">
        <div className="lp-wrap lp-split">
          <div className="lp-head">
            <h2 className="lp-h2"><RiseWords text="Giải pháp của SmartBilliard" /></h2>
            <p className="lp-lead">Cả quầy thu ngân nằm gọn trong chiếc điện thoại. Bấm thử bản mô phỏng bên cạnh: mở bàn, gọi món, thu tiền.</p>
            <ul className="lp-features">
              {FEATURES.map(([art, title, text]) => (
                <li key={title} className="lp-spot" onPointerMove={spot}><Art name={art} /><div><h3>{title}</h3><p>{text}</p></div></li>
              ))}
            </ul>
          </div>
          <div className="lp-device"><div className="lp-device-screen"><ShopDemo /></div></div>
        </div>
      </section>

      <section className="lp-section lp-camera" id="camera">
        <div className="lp-wrap">
          <div className="lp-head lp-head-wide">
            <h2 className="lp-h2"><RiseWords text="Nhận diện bằng camera" /></h2>
            <p className="lp-lead">Máy tại quán nhìn bàn và báo khi có người chơi. Chủ quán vẫn là người quyết định.</p>
          </div>
          <CameraStory items={CAMERA_FLOW} shots={CAMERA_SHOTS} />
        </div>
      </section>

      <section className="lp-section lp-flow" id="cach-hoat-dong">
        <div className="lp-wrap lp-split">
          <div className="lp-head lp-sticky-head">
            <h2 className="lp-h2"><RiseWords text="Một lượt chơi tại quầy" /></h2>
            <ul className="lp-facts">
              <li>Giá giờ được chốt ngay lúc mở bàn, đổi bảng giá sau đó không ảnh hưởng bàn đang chơi.</li>
              <li>Máy chủ giữ giờ và tính tiền, điện thoại chỉ hiển thị kết quả.</li>
              <li>Mỗi bàn chỉ có một lượt chơi đang mở, không lo mở trùng.</li>
            </ul>
          </div>
          <CueTimeline items={SHOP_FLOW} label="Các bước tại quầy" />
        </div>
      </section>

      <section className="lp-section lp-try" id="choi-thu">
        <div className="lp-wrap lp-try-grid">
          <div className="lp-try-head">
            <h2 className="lp-h2"><RiseWords text="Thử ngay, không cần đăng ký" /></h2>
            <p className="lp-try-lead">Ba bước ngay trên điện thoại của bạn. Đối thủ, quầy và camera trong bản thử là mô phỏng.</p>
          </div>
          {prizes.length > 0 ? (
            <div className="lp-try-side lp-prizes">
              <LandingWheel prizes={prizes} />
              <h3>Quà đang có trên vòng quay</h3>
              <ul className="lp-prize-list">
                {prizes.filter(p => p.kind !== 'nothing').map(p => <li key={p.id}>{p.name}</li>)}
              </ul>
              <p>Quà do quán tự cài. Phần thưởng chỉ dùng tại quán, không đổi thành tiền.</p>
            </div>
          ) : (
            <figure className="lp-try-side lp-try-figure"><Art name="wheel" /></figure>
          )}
          <ol className="lp-try-steps">
            {STEPS.map(([art, title, text], i) => (
              <li key={title}>
                <span className={`lp-try-no b${i + 1}`} aria-hidden="true">{i + 1}</span>
                <Art name={art} />
                <h3>{title}</h3>
                <p>{text}</p>
              </li>
            ))}
          </ol>
          <a className="btn btn-lg lp-btn-ink lp-try-cta" href={playHref}>{guest?.enabled ? 'Chơi thử ngay' : 'Quay thử ngay'}</a>
        </div>
      </section>

      <section className="lp-section lp-match" id="thi-dau">
        <div className="lp-wrap lp-match-grid">
          <div className="lp-head">
            <h2 className="lp-h2"><RiseWords text="Thi đấu QR và quản lý trận đấu" /></h2>
            <div><Badge tone="ok">Đã hỗ trợ</Badge></div>
            <p className="lp-lead">Hai người quét mã trên bàn là thành một trận. Nhập tỷ số xong, Elo tự cập nhật và bảng xếp hạng đổi chỗ. Thử ghi điểm ngay ở bảng tỉ số.</p>
            <ol className="lp-match-steps">
              {MATCH_FLOW.map(([art, title, text]) => (
                <li key={title}><Art name={art} /><div><h3>{title}</h3><p>{text}</p></div></li>
              ))}
            </ol>
          </div>
          <MatchDemo />
        </div>
      </section>

      <section className="lp-section lp-price" id="bang-gia">
        <div className="lp-wrap">
          <div className="lp-head lp-head-wide">
            <h2 className="lp-h2"><RiseWords text="Bảng giá các gói" /></h2>
          </div>
          <PricingPlans />
        </div>
      </section>

      <section className="lp-section lp-faq-sec" id="hoi-dap">
        <div className="lp-wrap lp-split">
          <div className="lp-head lp-sticky-head">
            <h2 className="lp-h2"><RiseWords text="Câu hỏi thường gặp" /></h2>
            <Mascot mood="guide" className="lp-faq-billy" />
          </div>
          <div className="lp-faq">
            {FAQS.map(([question, answer]) => (
              <details key={question}><summary>{question}</summary><div className="lp-faq-body">{typeof answer === 'string' ? <p>{answer}</p> : answer}</div></details>
            ))}
          </div>
        </div>
      </section>

      <footer className="lp-foot">
        <div className="lp-wrap lp-foot-grid">
          <div className="lp-foot-brand">
            <div className="brand"><BrandBall /><span>SmartBilliard</span></div>
            <p>Tính giờ, tính tiền, đặt lịch và tích điểm cho quán bi‑a nhỏ.</p>
            <a className="btn btn-primary" href="#/login">Đăng nhập cho quán</a>
          </div>
          <TeamBlock />
          <div className="lp-qr">
            {qr && <img className="lp-qr-img" src={qr} alt="Mã QR mở trang giới thiệu SmartBilliard" width={120} height={120} />}
            <div>
              <p>Quét mã để mở trên điện thoại.</p>
              <p className="lp-url">{pageUrl}</p>
            </div>
          </div>
        </div>
        <BigWord />
        <p className="lp-foot-note">© {new Date().getFullYear()} SmartBilliard, PSI 2026.</p>
      </footer>

      <AnimatePresence>
        {far && <ClockDock key="dock" seconds={seconds} running={table.end === null} href={playHref} label={guest?.enabled ? 'Chơi thử' : 'Quay thử'} onClock={toTop} />}
      </AnimatePresence>
    </main>
  );
}
