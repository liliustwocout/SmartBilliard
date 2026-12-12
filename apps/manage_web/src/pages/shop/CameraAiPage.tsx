import { useEffect, useState } from 'react';
import { useCameraAiContext } from '../../cameraAiContext';
import { Badge, Button, Card, EmptyState, Tabs } from '../../ui/components';
import { CameraLiveTab } from '../../ui/camera/CameraLiveTab';
import { CameraSettingsTab } from '../../ui/camera/CameraSettingsTab';
import { RoiCalibrationTab } from '../../ui/camera/RoiCalibrationTab';

export type CameraHubTab = 'live' | 'roi' | 'settings';

export function CameraAiPage({ initialTab = 'live' }: { initialTab?: CameraHubTab }) {
  const ctx = useCameraAiContext();
  const [tab, setTab] = useState<CameraHubTab>(initialTab);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  if (!ctx) {
    return (
      <div className="stack">
        <div className="page-head">
          <h1>Camera AI</h1>
        </div>
        <Card>
          <EmptyState
            title="Trang này dùng trên máy tính đặt tại quán"
            description="Cấu hình Camera AI và vẽ vùng bàn cần màn hình máy tính (từ 900 px trở lên) kết nối trực tiếp với máy chạy AI tại quán. Trên điện thoại, bạn vẫn quản lý bàn, nhân viên và nhận cảnh báo bình thường."
          />
        </Card>
      </div>
    );
  }

  const phaseBadge = ctx.phase === 'on'
    ? <Badge tone="ok">Đã nối máy AI</Badge>
    : ctx.phase === 'connecting'
      ? <Badge tone="info">Đang kết nối…</Badge>
      : ctx.phase === 'lost'
        ? <Badge tone="warn">Mất kết nối</Badge>
        : <Badge tone="neutral">Chưa bật</Badge>;

  return (
    <div className="stack">
      <div className="page-head">
        <div className="row" style={{ alignItems: 'center' }}>
          <h1>Camera AI</h1>
          {phaseBadge}
        </div>
        <div className="row">
          {(ctx.phase === 'on' || ctx.phase === 'lost') ? (
            <Button variant="ghost" size="sm" onClick={() => void ctx.stop()}>Dừng máy AI</Button>
          ) : (
            <Button variant="primary" size="sm" loading={ctx.phase === 'connecting'} onClick={() => void ctx.start()}>
              Kết nối Camera AI
            </Button>
          )}
        </div>
      </div>

      {ctx.phase !== 'on' ? (
        <Card>
          <div className="stack">
            <h2>Kết nối dịch vụ Camera AI tại máy quán</h2>
            <p className="muted">
              Video và nhận diện AI chạy trực tiếp trên máy tính tại quán (127.0.0.1:8000), không đẩy luồng video thô lên máy chủ cloud. Nếu trình duyệt hỏi quyền truy cập mạng cục bộ, hãy bấm <strong>Cho phép</strong>.
            </p>
            {ctx.error && <p className="field-error" role="alert">{ctx.error}</p>}
            <div>
              <Button variant="primary" loading={ctx.phase === 'connecting'} onClick={() => void ctx.start()}>
                Kết nối Camera AI
              </Button>
            </div>
          </div>
        </Card>
      ) : (
        <>
          <Tabs<CameraHubTab>
            label="Mục Camera AI"
            value={tab}
            onChange={setTab}
            tabs={[
              { id: 'live', label: 'Giám sát & Nguồn camera' },
              { id: 'roi', label: 'Vùng bàn (ROI) & Ghép bàn' },
              { id: 'settings', label: 'Cài đặt & Kiểm tra máy AI' },
            ]}
          />
          {tab === 'live' && <CameraLiveTab onOpenRoi={() => setTab('roi')} />}
          {tab === 'roi' && <RoiCalibrationTab active={tab === 'roi'} />}
          {tab === 'settings' && <CameraSettingsTab />}
        </>
      )}
    </div>
  );
}
