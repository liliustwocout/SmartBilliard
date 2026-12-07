import { Fragment } from 'react';

/**
 * Tách chữ thành từng ký tự để làm hiệu ứng nảy chữ, nhưng gom theo từ: mỗi từ không bị ngắt giữa chừng,
 * chỉ xuống dòng ở khoảng trắng giữa các từ.
 */
export function Letters({ text, className }: { text: string; className: string }) {
  // Ký hiệu tiền dính với số trước nó ("10.000 ₫" không bị tách dòng).
  const words = text.replace(/ (₫|đ)(?=\s|$)/g, ' $1').split(/ +/).filter(Boolean);
  return (
    <>
      {words.map((word, w) => (
        <Fragment key={w}>
          {w > 0 && ' '}
          <span className="word-keep">{Array.from(word).map((ch, i) => <span key={i} className={className}>{ch}</span>)}</span>
        </Fragment>
      ))}
    </>
  );
}
