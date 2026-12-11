/** Hướng dẫn thêm web vào màn hình chính; ẩn khi đang mở từ biểu tượng đã cài. */
export function InstallGuide() {
  const installed = window.matchMedia?.('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone;
  if (installed) return null;
  return (
    <details className="install-guide">
      <summary>Cài lên màn hình chính</summary>
      <ul>
        <li><strong>Android (Chrome):</strong> mở menu ⋮, chọn “Thêm vào màn hình chính” hoặc “Cài đặt ứng dụng”.</li>
        <li><strong>iPhone (Safari):</strong> bấm nút Chia sẻ, chọn “Thêm vào MH chính”. Lần đầu mở từ biểu tượng có thể phải đăng nhập lại.</li>
      </ul>
    </details>
  );
}
