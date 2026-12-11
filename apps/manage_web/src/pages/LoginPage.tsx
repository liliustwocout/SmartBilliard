import { useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useAuth } from '../auth';
import { Button, Field } from '../ui/components';
import { BrandBall } from '../ui/FeltTable';
import { Mascot } from '../ui/Mascot';
import { PoolBalls } from '../ui/PoolBalls';
import { shake } from '../ui/motion';
import './login.css';

/** Ngọn đèn treo đi theo con trỏ, giống trang giới thiệu. */
function moveLamp(e: ReactPointerEvent<HTMLElement>) {
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  el.style.setProperty('--lx', `${((e.clientX - r.left) / r.width) * 100}%`);
  el.style.setProperty('--ly', `${((e.clientY - r.top) / r.height) * 100}%`);
}

export function LoginPage({ offline }: { offline?: string }) {
  const { login } = useAuth();
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ account?: string; password?: string }>({});
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const card = useRef<HTMLFormElement>(null);
  const pwId = useId();

  async function submit(event: FormEvent) {
    event.preventDefault();
    const next: typeof errors = {};
    if (!account.trim()) next.account = 'Nhập email hoặc số điện thoại.';
    if (!password) next.password = 'Nhập mật khẩu.';
    setErrors(next);
    setFailure('');
    if (Object.keys(next).length) { shake(card.current); return; }
    setBusy(true);
    try {
      await login(account, password);
    } catch (reason) {
      setFailure((reason as Error).message);
      shake(card.current);
    } finally {
      setBusy(false);
    }
  }

  const checkCaps = (e: KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState?.('CapsLock') ?? false);
  const pwDesc = errors.password ? `${pwId}-err` : `${pwId}-hint`;

  return (
    <div className="lg" onPointerMove={moveLamp}>
      <div className="lg-felt" aria-hidden="true" />
      <PoolBalls />

      <header className="lg-top">
        <a className="lg-brand" href="#/" aria-label="SmartBilliard, về trang giới thiệu">
          <BrandBall /><span><span className="lg-smart">Smart</span><span className="lg-billiard">Billiard</span></span>
        </a>
        <a className="lg-back" href="#/">Về trang giới thiệu</a>
      </header>

      <main className="lg-main">
        <section className="lg-intro">
          <h1>Mở quầy, bắt đầu ca làm.</h1>
          <p>Mở bàn, thu tiền, nhận lịch đặt và xem doanh thu của quán, ngay trên điện thoại.</p>
          <ul className="lg-points">
            <li><span className="lg-ball b1" aria-hidden="true" />Giá giờ chốt ngay lúc mở bàn</li>
            <li><span className="lg-ball b2" aria-hidden="true" />Máy chủ giữ giờ và tính tiền</li>
            <li><span className="lg-ball b3" aria-hidden="true" />Mỗi bàn chỉ một lượt đang mở</li>
          </ul>
        </section>

        <form className="lg-card" ref={card} onSubmit={submit} noValidate>
          <Mascot mood="wave" size="head" className="lg-billy" />
          <div className="lg-card-head">
            <h2>Đăng nhập</h2>
            <p>Dành cho chủ quán, nhân viên quầy và quản trị viên.</p>
          </div>
          {offline && <p className="notice lg-notice" role="alert">{`Chưa kết nối được máy chủ: ${offline}`}</p>}
          <Field label="Email hoặc số điện thoại" autoComplete="username" autoCapitalize="none" spellCheck={false}
            value={account} error={errors.account} onChange={e => setAccount(e.target.value)} />
          <div className="field">
            <label htmlFor={pwId}>Mật khẩu</label>
            <div className="lg-pw">
              <input id={pwId} className="input" type={show ? 'text' : 'password'} autoComplete="current-password" value={password}
                aria-invalid={errors.password ? true : undefined} aria-describedby={pwDesc}
                onChange={e => setPassword(e.target.value)} onKeyUp={checkCaps} onKeyDown={checkCaps} onBlur={() => setCaps(false)} />
              <button type="button" className="lg-eye" aria-pressed={show} aria-label={show ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'} onClick={() => setShow(s => !s)}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
                  <circle cx="12" cy="12" r="3" />
                  {show && <path d="M4 4l16 16" />}
                </svg>
              </button>
            </div>
            {caps && <p className="lg-caps">Đang bật Caps Lock.</p>}
            {errors.password
              ? <p className="field-error" id={`${pwId}-err`} role="alert">{errors.password}</p>
              : <p className="field-hint" id={`${pwId}-hint`}>Quên mật khẩu? Nhân viên hỏi chủ quán, chủ quán hỏi quản trị viên.</p>}
          </div>
          {failure && <p className="field-error lg-failure" role="alert">{failure}</p>}
          <Button type="submit" variant="primary" size="lg" block loading={busy}>Đăng nhập</Button>
        </form>
      </main>
    </div>
  );
}
