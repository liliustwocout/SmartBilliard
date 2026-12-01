import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api } from '../api';
import type { PublicGuest } from '../api';
import { Badge, Card } from '../ui/components';
import { BrandBall } from '../ui/FeltTable';
import { Mascot } from '../ui/Mascot';
import { ThemeToggle } from '../ui/ThemeToggle';

export function LandingPage() {
  const [guest, setGuest] = useState<PublicGuest | null>(null);
  const [qr, setQr] = useState('');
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
    let cancelled = false;
    QRCode.toDataURL(pageUrl, { width: 280, margin: 2, errorCorrectionLevel: 'M' })
      .then(url => { if (!cancelled) setQr(url); })
      .catch(() => { if (!cancelled) setQr(''); });
    return () => { cancelled = true; };
  }, [pageUrl]);

  return (
    <main className="landing">
      <header className="landing-top">
        <div className="brand"><BrandBall /><span>SmartBilliard</span></div>
        <ThemeToggle />
      </header>

      <section className="landing-hero">
        <div className="landing-hero-head">
          <div>
            <h1>Tính giờ, tính tiền cho quán bi-a.</h1>
            <p className="landing-hero-sub">Quản lý bàn, thu tiền, đặt lịch và tích điểm tại quán.</p>
          </div>
          <Mascot mood="wave" size="head" />
        </div>
        {guest?.enabled && (
          <div className="stack" style={{ gap: 'var(--space-2)' }}>
            <a className="btn btn-primary btn-lg btn-block" href="#/play">Chơi thử</a>
            {guest.venue_name && (
              <p className="landing-hero-note">Chỉ cần gõ biệt danh để thử tại {guest.venue_name}.</p>
            )}
          </div>
        )}
      </section>

      <Card>
        <div className="stack">
          <h2>Chơi thử trong 3 bước</h2>
          <ol className="landing-steps">
            <li>
              <span className="step-ball" aria-hidden="true">1</span>
              <div>
                <strong>Nhập biệt danh</strong>
                <span className="muted">Không cần số điện thoại hay mật khẩu.</span>
              </div>
            </li>
            <li>
              <span className="step-ball" aria-hidden="true">2</span>
              <div>
                <strong>Check-in</strong>
                <span className="muted">Tích điểm và nhận lượt quay mỗi ngày.</span>
              </div>
            </li>
            <li>
              <span className="step-ball" aria-hidden="true">3</span>
              <div>
                <strong>Quay thưởng</strong>
                <span className="muted">Quay nhận điểm hoặc voucher trong ví.</span>
              </div>
            </li>
          </ol>
        </div>
      </Card>

      <Card>
        <div className="stack">
          <h2>Quán dùng được gì</h2>
          <ul className="landing-list">
            <li><strong>Mở bàn và tính tiền:</strong> chốt giá giờ lúc mở, cộng đồ uống, in hoá đơn.</li>
            <li><strong>Đặt lịch online:</strong> chọn ngày, bàn và khung giờ trống. Tiền cọc đặt bàn hiện là giả lập, không thu tiền thật.</li>
            <li><strong>Báo cáo doanh thu:</strong> xem theo ngày, tuần, tháng, từng bàn và xuất CSV.</li>
            <li><strong>Tích điểm và quay thưởng:</strong> check-in hằng ngày, tích chuỗi và dùng voucher khi thanh toán.</li>
          </ul>
        </div>
      </Card>

      <Card flat>
        <div className="stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>Nhận diện bằng camera</h2>
            <Badge tone="warn">Đang thử nghiệm</Badge>
          </div>
          <p className="muted">
            Phần nhận diện hiện demo bằng video trên laptop, chưa dùng để mở bàn hay tính tiền.
          </p>
        </div>
      </Card>

      <Card>
        <div className="stack">
          <h2>Mở trên điện thoại</h2>
          <div className="landing-qr">
            {qr && <img className="landing-qr-img" src={qr} alt="Mã QR mở trang giới thiệu SmartBilliard" width={148} height={148} />}
            <div className="stack" style={{ gap: 'var(--space-2)' }}>
              <p className="muted">Quét mã QR để mở trang này trên điện thoại.</p>
              <p className="muted landing-url">{pageUrl}</p>
            </div>
          </div>
        </div>
      </Card>

      <footer className="landing-foot">
        <a className="btn btn-secondary btn-block" href="#/login">Đăng nhập cho quán</a>
      </footer>
    </main>
  );
}
