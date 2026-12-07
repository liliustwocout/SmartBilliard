import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import QRCode from 'qrcode';
import { api } from '../api';
import type { PublicGuest, WheelPrizePublic } from '../api';
import { Badge } from '../ui/components';
import { BrandBall } from '../ui/FeltTable';
import { AiCard } from '../ui/AiCard';
import { Art } from '../ui/Illustrations';
import { Mascot } from '../ui/Mascot';
import { jumpTo, toTop, useScrollState, useSectionReveal, useSmoothScroll } from '../ui/ScrollAids';
import { PoolBalls } from '../ui/PoolBalls';
import { ThemeToggle } from '../ui/ThemeToggle';
import { LandingWheel } from '../ui/LandingWheel';
import { ShopDemo } from '../ui/ShopDemo';
import { PricingPlans, ScrollStory, TeamBlock, Timeline } from '../ui/LandingParts';
import type { Item } from '../ui/LandingParts';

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
  ['camera', 'Camera nhìn bàn', 'Quay khu vực bàn chơi.'],
  ['box', 'Máy tại quán phân tích', 'Hình được xử lý ngay ở quán.'],
  ['hint', 'Gợi ý cho chủ quán', 'Báo bàn nào có vẻ đang chơi.'],
  ['staff', 'Chủ quán xác nhận', 'Người quyết định mở bàn.'],
];
const MATCH_FLOW: Item[] = [
  ['qr', 'Quét QR tại bàn', 'Hai người chơi quét mã trên bàn để lập trận.'],
  ['versus', 'Quản lý trận đấu', 'Ghi ai đấu với ai, tỷ số và kết quả.'],
  ['rank', 'Bảng xếp hạng', 'Thứ hạng cơ thủ cập nhật sau mỗi trận.'],
  ['profile', 'Hồ sơ cơ thủ', 'Mỗi người xem lại các trận và thành tích của mình.'],
];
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
const SECTIONS = [['thuc-trang', 'Thực trạng'], ['giai-phap', 'Giải pháp'], ['cach-hoat-dong', 'Cách hoạt động'], ['choi-thu', 'Chơi thử'], ['thi-dau', 'Thi đấu'], ['bang-gia', 'Bảng giá'], ['hoi-dap', 'Hỏi đáp']];

const SECTION_IDS = SECTIONS.map(([id]) => id);

const HEADLINE = 'Giải pháp tính giờ, tính tiền cho quán bi-a.';

export function LandingPage() {
  const [guest, setGuest] = useState<PublicGuest | null>(null);
  const [qr, setQr] = useState('');
  useSmoothScroll();
  const mainRef = useRef<HTMLElement>(null);
  useSectionReveal(mainRef);
  const { progress, active, far } = useScrollState(SECTION_IDS);
  const nearTop = !far;
  const [prizes, setPrizes] = useState<WheelPrizePublic[]>([]);
  const pageUrl = `${window.location.origin}/`;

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
    <main className="landing" ref={mainRef}>
      <header className="landing-top">
        <div className="landing-top-in">
          <div className="brand"><BrandBall /><span>SmartBilliard</span></div>
          <nav className="landing-nav" aria-label="Các phần của trang">
            {SECTIONS.map(([id, label]) => <button key={id} type="button" aria-current={active === id ? 'true' : undefined} onClick={() => jumpTo(id)}>{label}</button>)}
          </nav>
          <div className="landing-top-actions">
            <a className="btn btn-secondary btn-sm" href="#/login">Quán đăng nhập</a>
            <ThemeToggle />
          </div>
        </div>
        <div className="landing-progress" aria-hidden="true" style={{ transform: `scaleX(${progress})` }} />
      </header>

      <section className="landing-hero">
        <PoolBalls />
        <div className="landing-hero-in">
          <div className="landing-hero-copy">
            <h1 aria-label={HEADLINE}>
              {HEADLINE.split(' ').map((word, i) => (
                <span key={i} aria-hidden="true"><span className="landing-word" style={{ animationDelay: `${i * 60}ms` }}>{word}</span>{' '}</span>
              ))}
            </h1>
            <p className="landing-hero-sub">Mở bàn, tính giờ, cộng đồ uống và in hoá đơn ngay trên điện thoại. Khách quen thì được tích điểm và quay thưởng mỗi lần ghé quán.</p>
            <div className="landing-hero-action">
              <Mascot mood="wave" size="head" />
              <div className="stack" style={{ gap: 'var(--space-2)' }}>
                <div className="landing-hero-btns">
                  <a className="btn btn-primary btn-lg" href={guest?.enabled ? '#/play' : '#/quay-thu'}>Chơi thử</a>
                  <button type="button" className="btn btn-lg btn-ghost-light" onClick={() => jumpTo('cach-hoat-dong')}>Xem cách hoạt động</button>
                </div>
                <p className="landing-hero-note">{guest?.enabled
                  ? 'Chỉ cần tên. Dùng thử mọi tính năng của khách; đối thủ, quầy và camera là mô phỏng.'
                  : 'Quay thử vòng may mắn ngay trên trình duyệt, không cần đăng ký.'}</p>
              </div>
            </div>
          </div>

          <AiCard />
        </div>
      </section>

      <section className="landing-section landing-story" id="thuc-trang">
        <ScrollStory id="problem" listLabel="Các vấn đề thường gặp" items={PROBLEMS} onDone={() => jumpTo('giai-phap')} doneLabel="Xem giải pháp →">
          <h2>Cuối ngày, sổ giấy không khớp tiền</h2>
        </ScrollStory>
      </section>

      <section className="landing-section landing-band landing-split" id="giai-phap">
        <div className="landing-head">
          <h2>Giải pháp của SmartBilliard</h2>
          <ul className="menu">
            {FEATURES.map(([art, title, text]) => <li key={title}><Art name={art} /><div><strong>{title}</strong><span>{text}</span></div></li>)}
          </ul>
        </div>
        <div className="landing-demo"><ShopDemo /></div>
      </section>

      <section className="landing-section landing-story" id="camera">
        <ScrollStory id="camera" variant="stage" listLabel="Các bước nhận diện bằng camera" items={CAMERA_FLOW} onDone={() => jumpTo('cach-hoat-dong')} doneLabel="Xem cả lượt chơi →">
          <h2>Nhận diện bằng camera</h2>
        </ScrollStory>
      </section>

      <section className="landing-section landing-band landing-split" id="cach-hoat-dong">
        <div className="landing-head">
          <h2>Một lượt chơi tại quầy</h2>
          <ul className="facts">
            <li>Giá giờ được chốt ngay lúc mở bàn, đổi bảng giá sau đó không ảnh hưởng bàn đang chơi.</li>
            <li>Máy chủ giữ giờ và tính tiền, điện thoại chỉ hiển thị kết quả.</li>
            <li>Mỗi bàn chỉ có một lượt chơi đang mở, không lo mở trùng.</li>
          </ul>
        </div>
        <Timeline items={SHOP_FLOW} label="Các bước tại quầy" />
      </section>

      <section className="landing-section landing-split" id="choi-thu">
        <div className="landing-head">
          <h2>Thử ngay, không cần đăng ký</h2>
          <ol className="landing-steps">
            {STEPS.map(([art, title, text]) => <li key={title}><Art name={art} /><div><strong>{title}</strong><span>{text}</span></div></li>)}
          </ol>
          <a className="btn btn-primary btn-lg" href={guest?.enabled ? '#/play' : '#/quay-thu'}>{guest?.enabled ? 'Chơi thử ngay' : 'Quay thử ngay'}</a>
        </div>
        {prizes.length > 0 ? (
          <div className="landing-prizes">
            <LandingWheel prizes={prizes} />
            <h3>Quà đang có trên vòng quay</h3>
            <ul className="landing-prize-list">
              {prizes.filter(p => p.kind !== 'nothing').map(p => <li key={p.id}>{p.name}</li>)}
            </ul>
            <p>Quà do quán tự cài. Phần thưởng chỉ dùng tại quán, không đổi thành tiền.</p>
          </div>
        ) : (
          <figure className="landing-figure">
            <Art name="wheel" />
          </figure>
        )}
      </section>

      <section className="landing-section landing-band landing-split" id="thi-dau">
        <div className="landing-head">
          <h2>Thi đấu QR và quản lý trận đấu</h2>
          <div><Badge tone="ok">Đã hỗ trợ</Badge></div>
        </div>
        <ul className="plan">
          {MATCH_FLOW.map(([art, title, text]) => <li key={title}><Art name={art} /><div><strong>{title}</strong><span>{text}</span></div></li>)}
        </ul>
      </section>

      <section className="landing-section" id="bang-gia">
        <div className="landing-head">
          <h2>Bảng giá các gói</h2>
        </div>
        <PricingPlans />
      </section>

      <section className="landing-section landing-band landing-split" id="hoi-dap">
        <div className="landing-head landing-ask">
          <h2>Câu hỏi thường gặp</h2>
          <Mascot mood="guide" />
        </div>
        <div className="landing-faq">
          {FAQS.map(([question, answer]) => (
            <details key={question}><summary>{question}</summary>{typeof answer === 'string' ? <p>{answer}</p> : answer}</details>
          ))}
        </div>
      </section>

      <footer className="landing-foot">
        <div className="landing-foot-in">
          <div className="foot-brand">
            <div className="brand"><BrandBall /><span>SmartBilliard</span></div>
            <p>Tính giờ, tính tiền, đặt lịch và tích điểm cho quán bi‑a nhỏ.</p>
            <a className="btn btn-secondary" href="#/login">Đăng nhập cho quán</a>
          </div>
          <TeamBlock />
          <div className="landing-qr">
            {qr && <img className="landing-qr-img" src={qr} alt="Mã QR mở trang giới thiệu SmartBilliard" width={120} height={120} />}
            <div className="stack" style={{ gap: 'var(--space-1)' }}>
              <p>Quét mã để mở trên điện thoại.</p>
              <p className="landing-url">{pageUrl}</p>
            </div>
          </div>
        </div>
        <p className="foot-note">© {new Date().getFullYear()} SmartBilliard, PSI 2026.</p>
      </footer>
      {!nearTop && <a className="landing-cta" href={guest?.enabled ? '#/play' : '#/quay-thu'}>{guest?.enabled ? 'Chơi thử' : 'Quay thử'}</a>}
      {far && <button type="button" className="landing-up" onClick={toTop} aria-label="Lên đầu trang">↑</button>}
    </main>
  );
}
