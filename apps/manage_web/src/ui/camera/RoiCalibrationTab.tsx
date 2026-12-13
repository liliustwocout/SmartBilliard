import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, CSSProperties } from 'react';
import {
  aiAutoDetectZones,
  aiGetZones,
  aiSaveZones,
  calibrationPreviewUrl,
  rawStreamUrl,
  resolveCameraTableMapping,
} from '../../cameraAi';
import type {
  AiCalibrationConfig,
  AiPoint2D,
  AiTableZoneConfig,
  AiZoneOverlapWarning,
} from '../../cameraAi';
import { useCameraAiContext } from '../../cameraAiContext';
import { Badge, Button, Card, ConfirmDialog, SelectField, Skeleton, Switch, useToast } from '../components';
import {
  addTableZoneToConfig,
  alignPerspectivePolygon,
  buildNonOverlappingStandingPolygon,
  clamp01,
  detectLocalOverlaps,
  getNextUncalibratedTableId,
  removeTableZoneFromConfig,
  round3,
  shouldRefreshRoiPreview,
  toggleTableEnabledInConfig,
} from './roiGeometry';

const DEFAULT_VIEW_WIDTH = 960;
const DEFAULT_VIEW_HEIGHT = 540;

type LayerMode = 'play' | 'standing';
type ToolMode = 'select' | 'add';

const CORNER_NAMES = [
  'Góc 1: Trên - Trái (Top-Left)',
  'Góc 2: Trên - Phải (Top-Right)',
  'Góc 3: Dưới - Phải (Bottom-Right)',
  'Góc 4: Dưới - Trái (Bottom-Left)',
];

function sameConfig(a: AiCalibrationConfig | null, b: AiCalibrationConfig | null): boolean {
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function RoiCalibrationTab({ active }: { active: boolean }) {
  const ctx = useCameraAiContext();
  const toast = useToast();

  const [config, setConfig] = useState<AiCalibrationConfig | null>(null);
  const [savedConfig, setSavedConfig] = useState<AiCalibrationConfig | null>(null);
  const [overlaps, setOverlaps] = useState<AiZoneOverlapWarning[]>([]);
  const [selectedTable, setSelectedTable] = useState<number>(1);
  const [activeMode, setActiveMode] = useState<LayerMode>('play');
  const [toolMode, setToolMode] = useState<ToolMode>('select');
  const [syncStanding, setSyncStanding] = useState(true);
  const [hideOtherTables, setHideOtherTables] = useState(false);
  const [selectedVertex, setSelectedVertex] = useState<number | null>(null);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [isTranslating, setIsTranslating] = useState(false);
  const [dragStartCoords, setDragStartCoords] = useState<AiPoint2D | null>(null);
  const [saving, setSaving] = useState(false);
  const [autoDetecting, setAutoDetecting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [previewKey, setPreviewKey] = useState(Date.now());
  const [useLiveStream, setUseLiveStream] = useState(false);
  const [autoPreviewUrl, setAutoPreviewUrl] = useState<string | null>(null);
  const [autoWarnings, setAutoWarnings] = useState<string[]>([]);
  const [imgSize, setImgSize] = useState({ width: DEFAULT_VIEW_WIDTH, height: DEFAULT_VIEW_HEIGHT });

  const [loupeEnabled, setLoupeEnabled] = useState(true);
  const [cursorCoords, setCursorCoords] = useState<AiPoint2D | null>(null);
  const [isCornerMode, setIsCornerMode] = useState(false);
  const [cornerPoints, setCornerPoints] = useState<AiPoint2D[]>([]);
  const [standingMargin, setStandingMargin] = useState(28);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const svgRef = useRef<SVGSVGElement>(null);
  const configRef = useRef<AiCalibrationConfig | null>(null);
  const prevStateRef = useRef({ active: false, sourceKey: '' });
  configRef.current = config;

  const VIEW_WIDTH = imgSize.width;
  const VIEW_HEIGHT = imgSize.height;

  const snapshotTableCount = ctx?.snapshot?.tables.length ?? 0;
  const fallbackCount = Math.max(ctx?.activeTables.length ?? 0, 4);
  const maxTables = Math.max(1, Math.min(8, snapshotTableCount > 0 ? snapshotTableCount : fallbackCount));
  const sourceKey = `${ctx?.snapshot?.camera_source ?? ''}|${ctx?.snapshot?.camera_status ?? ''}|${ctx?.snapshot?.camera_ready ? '1' : '0'}`;

  const fetchZones = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await aiGetZones();
      setConfig(res.config);
      setSavedConfig(res.config);
      setOverlaps(res.overlaps);
      if (res.config.tables.length > 0 && !res.config.tables.some(t => t.table_id === selectedTable)) {
        setSelectedTable(res.config.tables[0].table_id);
      }
    } catch (failure) {
      setLoadError((failure as Error).message || 'Không tải được cấu hình ROI.');
    } finally {
      setLoading(false);
    }
  }, [selectedTable]);

  useEffect(() => {
    void fetchZones();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const decision = shouldRefreshRoiPreview(prevStateRef.current, { active, sourceKey }, autoPreviewUrl !== null);
    prevStateRef.current = { active, sourceKey };
    if (decision.clearAutoPreview) setAutoPreviewUrl(null);
    if (decision.refreshPreview) setPreviewKey(Date.now());
  }, [active, sourceKey, autoPreviewUrl]);

  const currentTable = config?.tables.find(t => t.table_id === selectedTable) ?? null;
  const hasUnsavedChanges = !sameConfig(config, savedConfig);
  const localOverlaps = config ? detectLocalOverlaps(config.tables) : [];
  const displayedOverlaps = hasUnsavedChanges ? localOverlaps : overlaps;

  const configuredIds = (config?.tables.map(t => t.table_id) ?? []).filter(id => id >= 1 && id <= maxTables);
  const tableIds = Array.from(new Set([...Array.from({ length: maxTables }, (_, i) => i + 1), ...configuredIds])).sort(
    (a, b) => a - b,
  );
  const nextMissingId = config ? getNextUncalibratedTableId(config.tables, maxTables) : null;

  const activeVenueTables = ctx?.activeTables ?? [];
  const activeVenueIds = useMemo(() => activeVenueTables.map(t => t.id), [activeVenueTables]);
  const effectiveMapping = useMemo(
    () => resolveCameraTableMapping(activeVenueIds, ctx?.tableMap),
    [activeVenueIds, ctx?.tableMap],
  );
  const mappedVenueId = effectiveMapping.get(selectedTable);
  const mappedVenueTable = activeVenueTables.find(t => t.id === mappedVenueId) ?? null;
  const customAssignedVenueId = ctx?.tableMap?.[selectedTable];
  const hasCustomMapping = Boolean(ctx?.tableMap && Object.keys(ctx.tableMap).length > 0);

  function updateVenueMapping(value: string) {
    if (!ctx) return;
    const next = { ...ctx.tableMap };
    if (!value) {
      delete next[selectedTable];
      ctx.setTableMap(next);
      toast('info', `Bàn camera ${selectedTable} chuyển về ghép tự động.`);
      return;
    }
    const targetVenueId = Number(value);
    if (!Number.isInteger(targetVenueId) || targetVenueId <= 0) return;
    for (const [camKey, mappedId] of Object.entries(next)) {
      if (mappedId === targetVenueId) delete next[Number(camKey)];
    }
    next[selectedTable] = targetVenueId;
    ctx.setTableMap(next);
    const targetName = activeVenueTables.find(t => t.id === targetVenueId)?.name ?? `Bàn ${targetVenueId}`;
    toast('success', `Đã ghép Bàn camera ${selectedTable} → ${targetName}.`);
  }

  function handleImageLoad(e: React.SyntheticEvent<HTMLImageElement>) {
    const img = e.currentTarget;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      setImgSize({ width: img.naturalWidth, height: img.naturalHeight });
    }
  }

  function getPoints(t: AiTableZoneConfig, mode: LayerMode): AiPoint2D[] {
    return mode === 'play' ? t.play_polygon : t.standing_polygon;
  }

  const updatePoints = useCallback((points: AiPoint2D[], mode: LayerMode) => {
    setConfig(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        tables: prev.tables.map(t =>
          t.table_id === selectedTable
            ? { ...t, [mode === 'play' ? 'play_polygon' : 'standing_polygon']: points }
            : t,
        ),
      };
    });
  }, [selectedTable]);

  const deleteSelectedVertex = useCallback(() => {
    if (selectedVertex === null || !currentTable) return;
    const pts = activeMode === 'play' ? currentTable.play_polygon : currentTable.standing_polygon;
    if (pts.length <= 3) {
      toast('error', 'Mỗi vùng cần tối thiểu 3 đỉnh.');
      return;
    }
    const filtered = pts.filter((_, i) => i !== selectedVertex);
    updatePoints(filtered, activeMode);
    setSelectedVertex(null);
  }, [selectedVertex, currentTable, activeMode, updatePoints, toast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isCornerMode) {
        setIsCornerMode(false);
        setCornerPoints([]);
        setNotice('Đã huỷ chế độ chấm 4 góc.');
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedVertex !== null && currentTable) {
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
        e.preventDefault();
        deleteSelectedVertex();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedVertex, currentTable, isCornerMode, deleteSelectedVertex]);

  function getNormalizedCoords(e: ReactMouseEvent<SVGSVGElement | SVGElement>): AiPoint2D {
    const svg = svgRef.current;
    if (!svg) return [0.5, 0.5];
    const rect = svg.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return [round3(x), round3(y)];
  }

  function finishCornerMode(points: AiPoint2D[]) {
    if (!config || !currentTable || points.length !== 4) return;
    const otherStanding = config.tables
      .filter(t => t.table_id !== selectedTable && t.enabled)
      .map(t => t.standing_polygon);
    const standing = buildNonOverlappingStandingPolygon(points, otherStanding, 1 + standingMargin / 100);
    setConfig({
      ...config,
      tables: config.tables.map(t =>
        t.table_id === selectedTable ? { ...t, play_polygon: points, standing_polygon: standing } : t,
      ),
    });
    setIsCornerMode(false);
    setCornerPoints([]);
    setSelectedVertex(null);
    setActiveMode('play');
    setNotice(`Đã tạo ROI 4 góc cho Bàn camera ${selectedTable}. Bấm "Lưu cấu hình ROI" để áp dụng.`);
  }

  function handleVertexMouseDown(e: ReactMouseEvent, idx: number) {
    if (isCornerMode) return;
    e.stopPropagation();
    setSelectedVertex(idx);
    setDraggingIdx(idx);
    setIsTranslating(false);
  }

  function handlePolygonMouseDown(e: ReactMouseEvent) {
    if (isCornerMode || !currentTable) return;
    e.stopPropagation();
    setIsTranslating(true);
    setDragStartCoords(getNormalizedCoords(e as ReactMouseEvent<SVGSVGElement>));
    setSelectedVertex(null);
  }

  function handleSvgMouseMove(e: ReactMouseEvent<SVGSVGElement>) {
    const coords = getNormalizedCoords(e);
    setCursorCoords(coords);
    if (isCornerMode || !currentTable) return;

    if (draggingIdx !== null) {
      const pts = getPoints(currentTable, activeMode);
      const updated = pts.map((p, i) => (i === draggingIdx ? coords : p));
      updatePoints(updated, activeMode);
    } else if (isTranslating && dragStartCoords) {
      const dx = coords[0] - dragStartCoords[0];
      const dy = coords[1] - dragStartCoords[1];
      const pts = getPoints(currentTable, activeMode);
      const canMove = pts.every(([x, y]) => x + dx >= 0 && x + dx <= 1 && y + dy >= 0 && y + dy <= 1);
      if (canMove) {
        const movedPts = pts.map(([x, y]) => [round3(x + dx), round3(y + dy)] as AiPoint2D);
        if (activeMode === 'play' && syncStanding) {
          const standPts = currentTable.standing_polygon;
          const canMoveStand = standPts.every(([x, y]) => x + dx >= 0 && x + dx <= 1 && y + dy >= 0 && y + dy <= 1);
          setConfig(prev =>
            prev
              ? {
                  ...prev,
                  tables: prev.tables.map(t =>
                    t.table_id === selectedTable
                      ? {
                          ...t,
                          play_polygon: movedPts,
                          standing_polygon: canMoveStand
                            ? standPts.map(([x, y]) => [round3(x + dx), round3(y + dy)] as AiPoint2D)
                            : standPts,
                        }
                      : t,
                  ),
                }
              : prev,
          );
        } else {
          updatePoints(movedPts, activeMode);
        }
        setDragStartCoords(coords);
      }
    }
  }

  function handleSvgMouseUp() {
    setDraggingIdx(null);
    setIsTranslating(false);
    setDragStartCoords(null);
  }

  function handleSvgClick(e: ReactMouseEvent<SVGSVGElement>) {
    if (isCornerMode) {
      const [nx, ny] = getNormalizedCoords(e);
      const nextCorners = [...cornerPoints, [nx, ny] as AiPoint2D];
      setCornerPoints(nextCorners);
      if (nextCorners.length === 4) {
        finishCornerMode(nextCorners);
      }
      return;
    }
    if (toolMode !== 'add' || draggingIdx !== null || isTranslating || !currentTable) return;
    const [nx, ny] = getNormalizedCoords(e);
    const pts = getPoints(currentTable, activeMode);
    updatePoints([...pts, [nx, ny]], activeMode);
    setToolMode('select');
    setNotice('Đã thêm đỉnh mới. Bấm "Lưu cấu hình ROI" để áp dụng.');
  }

  function handleAddTable(tableId: number) {
    if (!config) return;
    const nextConfig = addTableZoneToConfig(config, tableId, maxTables);
    if (nextConfig === config) return;
    setConfig(nextConfig);
    setSelectedTable(tableId);
    setSelectedVertex(null);
    setNotice(`Đã tạo vùng ROI mặc định cho Bàn camera ${tableId}. Hãy kéo khớp mặt bàn rồi bấm Lưu.`);
  }

  function handleToggleEnabled(tableId: number, enabled: boolean) {
    if (!config) return;
    setConfig(toggleTableEnabledInConfig(config, tableId, enabled));
    setNotice(enabled ? `Đã bật theo dõi AI cho Bàn camera ${tableId}.` : `Đã tạm tắt AI cho Bàn camera ${tableId}.`);
  }

  function confirmDeleteTable(tableId: number) {
    if (!config) return;
    const nextConfig = removeTableZoneFromConfig(config, tableId);
    setConfig(nextConfig);
    setConfirmDeleteId(null);
    setSelectedVertex(null);
    if (nextConfig.tables.length > 0 && !nextConfig.tables.some(t => t.table_id === selectedTable)) {
      setSelectedTable(nextConfig.tables[0].table_id);
    }
    setNotice(`Đã xoá vùng ROI Bàn camera ${tableId}. Bấm "Lưu cấu hình ROI" để áp dụng.`);
  }

  function generateStandingFromPlay() {
    if (!currentTable || !config) return;
    const otherStanding = config.tables
      .filter(t => t.table_id !== selectedTable && t.enabled)
      .map(t => t.standing_polygon);
    const standing = buildNonOverlappingStandingPolygon(currentTable.play_polygon, otherStanding, 1 + standingMargin / 100);
    updatePoints(standing, 'standing');
    setActiveMode('standing');
    setNotice(`Đã sinh vùng đứng bao quanh Bàn camera ${selectedTable}.`);
  }

  function createStandardRectangle() {
    if (!currentTable || !config) return;
    const pts = activeMode === 'play' ? currentTable.play_polygon : currentTable.standing_polygon;
    const xs = pts.map(p => p[0]);
    const ys = pts.map(p => p[1]);
    const minX = clamp01(Math.min(...xs));
    const maxX = clamp01(Math.max(...xs));
    const minY = clamp01(Math.min(...ys));
    const maxY = clamp01(Math.max(...ys));
    const rect: AiPoint2D[] = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]];
    updatePoints(rect, activeMode);
    setSelectedVertex(null);
    setNotice('Đã tạo hình chữ nhật 4 đỉnh chuẩn.');
  }

  function scalePolygon(factor: number) {
    if (!currentTable) return;
    const pts = getPoints(currentTable, activeMode);
    if (pts.length < 3) return;
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
    const cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const scaled = pts.map(([x, y]) => [clamp01(cx + (x - cx) * factor), clamp01(cy + (y - cy) * factor)] as AiPoint2D);
    updatePoints(scaled, activeMode);
  }

  function handleStandingMarginChange(margin: number) {
    setStandingMargin(margin);
    if (!currentTable || !config) return;
    const otherStanding = config.tables
      .filter(t => t.table_id !== selectedTable && t.enabled)
      .map(t => t.standing_polygon);
    const newStanding = buildNonOverlappingStandingPolygon(currentTable.play_polygon, otherStanding, 1 + margin / 100);
    setConfig({
      ...config,
      tables: config.tables.map(t => (t.table_id === selectedTable ? { ...t, standing_polygon: newStanding } : t)),
    });
  }

  function handleAlignPerspective() {
    if (!currentTable || !config) return;
    let poly = currentTable.play_polygon;
    if (poly.length !== 4) {
      if (poly.length < 3) {
        toast('error', 'Cần ít nhất 3 đỉnh để căn chỉnh phối cảnh.');
        return;
      }
      const xs = poly.map(p => p[0]);
      const ys = poly.map(p => p[1]);
      poly = [
        [round3(Math.min(...xs)), round3(Math.min(...ys))],
        [round3(Math.max(...xs)), round3(Math.min(...ys))],
        [round3(Math.max(...xs)), round3(Math.max(...ys))],
        [round3(Math.min(...xs)), round3(Math.max(...ys))],
      ];
    }
    const alignedPlay = alignPerspectivePolygon(poly);
    const otherStanding = config.tables
      .filter(t => t.table_id !== selectedTable && t.enabled)
      .map(t => t.standing_polygon);
    const alignedStanding = buildNonOverlappingStandingPolygon(alignedPlay, otherStanding, 1 + standingMargin / 100);
    setConfig({
      ...config,
      tables: config.tables.map(t =>
        t.table_id === selectedTable ? { ...t, play_polygon: alignedPlay, standing_polygon: alignedStanding } : t,
      ),
    });
    setSelectedVertex(null);
    setNotice(`Đã căn chuẩn phối cảnh Bàn camera ${selectedTable}.`);
  }

  function handleOptimizeStandingZones() {
    if (!config) return;
    const newTables: AiTableZoneConfig[] = [];
    for (let i = 0; i < config.tables.length; i += 1) {
      const current = config.tables[i];
      const otherStandings = newTables
        .filter(t => t.enabled)
        .map(t => t.standing_polygon)
        .concat(config.tables.slice(i + 1).filter(t => t.enabled).map(t => t.standing_polygon));
      const optimizedStanding = buildNonOverlappingStandingPolygon(current.play_polygon, otherStandings, 1.28);
      newTables.push({ ...current, standing_polygon: optimizedStanding });
    }
    setConfig({ ...config, tables: newTables });
    const localOvs = detectLocalOverlaps(newTables);
    setOverlaps(localOvs);
    setNotice(
      localOvs.length === 0
        ? 'Đã tối ưu toàn bộ vùng đứng (0 chồng lấn).'
        : `Đã tối ưu vùng đứng (còn ${localOvs.length} vị trí chồng lấn).`,
    );
  }

  async function handleAutoDetect() {
    if (!config) return;
    setAutoDetecting(true);
    setNotice('');
    try {
      const result = await aiAutoDetectZones(config);
      if (configRef.current !== config) {
        toast('error', 'ROI đã thay đổi trong lúc nhận diện. Vui lòng bấm thử lại.');
        return;
      }
      setAutoPreviewUrl(result.preview_data_url);
      setUseLiveStream(false);
      setAutoWarnings(result.warnings ?? []);
      if (result.updated_table_ids.length === 0) {
        toast('error', result.message || 'Chưa tìm thấy mặt bàn đủ rõ.');
        return;
      }
      setConfig(result.config);
      setOverlaps(result.overlaps);
      setSelectedTable(result.updated_table_ids[0]);
      setSelectedVertex(null);
      toast('success', result.message || 'Đã đề xuất vùng bàn. Kiểm tra lại rồi bấm Lưu.');
    } catch (failure) {
      toast('error', (failure as Error).message || 'Không thể tự nhận diện bàn.');
    } finally {
      setAutoDetecting(false);
    }
  }

  async function handleSave() {
    if (!config) return;
    setSaving(true);
    try {
      const res = await aiSaveZones(config);
      setConfig(res.config);
      setSavedConfig(res.config);
      setOverlaps(res.overlaps);
      toast('success', res.message || 'Đã lưu cấu hình ROI.');
    } catch (failure) {
      toast('error', (failure as Error).message || 'Lỗi lưu cấu hình ROI.');
    } finally {
      setSaving(false);
    }
  }

  function getLoupeStyle(): CSSProperties {
    const bgSrc =
      useLiveStream && active
        ? rawStreamUrl(previewKey)
        : (autoPreviewUrl ?? calibrationPreviewUrl(previewKey));
    return {
      backgroundImage: `url(${bgSrc})`,
      backgroundSize: `${VIEW_WIDTH * 3.5}px ${VIEW_HEIGHT * 3.5}px`,
      backgroundPosition: `${-(cursorCoords?.[0] ?? 0.5) * VIEW_WIDTH * 3.5 + 70}px ${-(cursorCoords?.[1] ?? 0.5) * VIEW_HEIGHT * 3.5 + 70}px`,
    };
  }

  if (loading) {
    return (
      <Card>
        <div className="stack">
          <Skeleton height={44} />
          <Skeleton height={360} />
        </div>
      </Card>
    );
  }

  if (loadError && !config) {
    return (
      <Card>
        <div className="stack">
          <p className="field-error" role="alert">{loadError}</p>
          <div>
            <Button variant="secondary" onClick={() => void fetchZones()}>Thử lại</Button>
          </div>
        </div>
      </Card>
    );
  }

  const activePoints = currentTable ? getPoints(currentTable, activeMode) : [];

  return (
    <div className="stack">
      <Card>
        <div className="roi-head">
          <div>
            <h2>Hiệu chuẩn vùng bàn (ROI)</h2>
            <p className="muted">
              Kéo các góc xanh lá theo mép nỉ bàn và vùng cam cho khu vực người chơi đứng (tối đa {maxTables} bàn).
            </p>
          </div>
          <div className="row">
            <Button variant="secondary" size="sm" loading={autoDetecting} disabled={saving || !config} onClick={() => void handleAutoDetect()}>
              Tự nhận diện bàn
            </Button>
            <Button
              variant={useLiveStream ? 'primary' : 'secondary'}
              size="sm"
              disabled={autoDetecting}
              onClick={() => {
                setAutoPreviewUrl(null);
                setUseLiveStream(v => !v);
              }}
            >
              {useLiveStream ? 'Đang dùng stream trực tiếp' : 'Ảnh nền tĩnh'}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={autoDetecting}
              onClick={() => {
                setAutoPreviewUrl(null);
                setPreviewKey(Date.now());
                setNotice('Đã chụp khung hình mới làm nền.');
              }}
            >
              Chụp lại ảnh nền
            </Button>
            <Button variant="primary" size="sm" loading={saving} disabled={autoDetecting || !config} onClick={() => void handleSave()}>
              Lưu cấu hình ROI
            </Button>
          </div>
        </div>

        {notice && <p className="camera-ai-settings-ok" role="status">{notice}</p>}

        {activeVenueTables.length > maxTables && (
          <div className="roi-alert is-warn" role="status">
            {maxTables < 8
              ? `Máy AI hiện theo dõi tối đa ${maxTables} bàn (TABLE_COUNT=${maxTables}), trong khi quán có ${activeVenueTables.length} bàn hoạt động. Hãy đặt TABLE_COUNT=${Math.min(8, activeVenueTables.length)} rồi khởi động lại máy AI.`
              : `Mỗi máy AI hỗ trợ tối đa 8 bàn/camera (quán hiện có ${activeVenueTables.length} bàn hoạt động). Bạn chỉ cần vẽ và ghép các bàn nằm trong góc quay của camera này.`}
          </div>
        )}

        {hasUnsavedChanges && (
          <div className="roi-alert is-warn" role="status">
            Vùng bàn đang chỉnh chưa được lưu. Bấm <strong>Lưu cấu hình ROI</strong> để áp dụng lên camera.
          </div>
        )}

        {autoWarnings.length > 0 && (
          <div className="roi-alert is-warn" role="status">
            <ul>{autoWarnings.map(w => <li key={w}>{w}</li>)}</ul>
          </div>
        )}

        {displayedOverlaps.length > 0 && (
          <div className="roi-alert is-warn" role="alert">
            <strong>Cảnh báo chồng lấn vùng đứng (AMBIGUOUS):</strong>
            <ul>
              {displayedOverlaps.map((o, idx) => <li key={`${o.table_a}-${o.table_b}-${idx}`}>{o.message}</li>)}
            </ul>
          </div>
        )}

        <div className="roi-table-bar">
          {tableIds.map(id => {
            const zone = config?.tables.find(t => t.table_id === id);
            return (
              <Button
                key={id}
                size="sm"
                variant={selectedTable === id ? 'primary' : 'secondary'}
                onClick={() => {
                  setSelectedTable(id);
                  setSelectedVertex(null);
                }}
              >
                <span>Bàn cam {id}</span>
                {!zone && <Badge tone="warn">Chưa vẽ</Badge>}
                {zone && !zone.enabled && <Badge tone="neutral">Tắt</Badge>}
              </Button>
            );
          })}
          <Button
            size="sm"
            variant="ghost"
            disabled={!config || nextMissingId === null}
            onClick={() => { if (nextMissingId !== null) handleAddTable(nextMissingId); }}
          >
            + Thêm bàn
          </Button>
          <Button
            size="sm"
            variant="danger"
            disabled={!currentTable || saving}
            onClick={() => setConfirmDeleteId(selectedTable)}
          >
            Xoá ROI Bàn {selectedTable}
          </Button>
          <label className="roi-check-inline">
            <input type="checkbox" checked={hideOtherTables} onChange={e => setHideOtherTables(e.target.checked)} />
            Chỉ hiện bàn đang chọn
          </label>
        </div>

        {isCornerMode && (
          <div className="roi-alert is-info" role="status">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <span>
                <strong>Bước {cornerPoints.length + 1}/4:</strong> {CORNER_NAMES[cornerPoints.length]}
              </span>
              <Button size="sm" variant="ghost" onClick={() => { setIsCornerMode(false); setCornerPoints([]); }}>
                Huỷ (ESC)
              </Button>
            </div>
          </div>
        )}

        <div className="roi-layout">
          <div className="roi-viewport">
            <img
              src={useLiveStream && active ? rawStreamUrl(previewKey) : (autoPreviewUrl ?? calibrationPreviewUrl(previewKey))}
              alt={useLiveStream ? 'Camera Stream Live' : 'Camera Calibration Preview'}
              onLoad={handleImageLoad}
              className="roi-bg-img"
            />
            {autoDetecting && (
              <div className="roi-ai-scan-overlay" role="status" aria-live="polite">
                <div className="roi-ai-scan-badge">
                  <span className="spinner" aria-hidden="true" />
                  <span>Đang phân tích mặt bàn…</span>
                </div>
              </div>
            )}
            <svg
              ref={svgRef}
              viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
              preserveAspectRatio="none"
              className="roi-svg-layer"
              style={{
                cursor: isCornerMode ? 'crosshair' : !currentTable ? 'default' : isTranslating ? 'grabbing' : toolMode === 'add' ? 'crosshair' : 'default',
              }}
              onClick={handleSvgClick}
              onMouseMove={handleSvgMouseMove}
              onMouseUp={handleSvgMouseUp}
              onMouseLeave={() => { handleSvgMouseUp(); setCursorCoords(null); }}
            >
              {isCornerMode && (
                <g>
                  {cornerPoints.length >= 2 && (
                    <polyline
                      points={cornerPoints.map(([x, y]) => `${x * VIEW_WIDTH},${y * VIEW_HEIGHT}`).join(' ')}
                      fill="none"
                      stroke="#0284c7"
                      strokeWidth={2.5}
                    />
                  )}
                  {cornerPoints.map(([x, y], idx) => (
                    <g key={`corner-${idx}`}>
                      <circle cx={x * VIEW_WIDTH} cy={y * VIEW_HEIGHT} r={10} fill="#0284c7" stroke="#fff" strokeWidth={2.5} />
                      <text x={x * VIEW_WIDTH} y={y * VIEW_HEIGHT + 4} fill="#fff" fontSize="11" fontWeight="bold" textAnchor="middle">
                        {idx + 1}
                      </text>
                    </g>
                  ))}
                </g>
              )}

              {!hideOtherTables && config?.tables.map(table => {
                if (table.table_id === selectedTable) return null;
                const playPts = table.play_polygon.map(([x, y]) => `${x * VIEW_WIDTH},${y * VIEW_HEIGHT}`).join(' ');
                const standPts = table.standing_polygon.map(([x, y]) => `${x * VIEW_WIDTH},${y * VIEW_HEIGHT}`).join(' ');
                const muted = !table.enabled;
                return (
                  <g
                    key={table.table_id}
                    opacity={muted ? 0.3 : 0.48}
                    style={{ cursor: isCornerMode ? 'crosshair' : 'pointer', pointerEvents: isCornerMode ? 'none' : 'auto' }}
                    onClick={() => !isCornerMode && setSelectedTable(table.table_id)}
                  >
                    <polygon points={standPts} fill={muted ? '#94a3b8' : '#f59e0b'} fillOpacity={0.08} stroke={muted ? '#64748b' : '#f59e0b'} strokeWidth={1} strokeDasharray="3 3" />
                    <polygon points={playPts} fill={muted ? '#94a3b8' : '#10b981'} fillOpacity={0.15} stroke={muted ? '#64748b' : '#10b981'} strokeWidth={1.5} />
                    <text x={table.play_polygon[0][0] * VIEW_WIDTH + 8} y={table.play_polygon[0][1] * VIEW_HEIGHT + 18} fill="#ffffff" fontSize="12" fontWeight="bold">
                      Bàn {table.table_id}{muted ? ' (Tắt)' : ''}
                    </text>
                  </g>
                );
              })}

              {currentTable && (
                <g opacity={currentTable.enabled ? 1 : 0.6}>
                  <polygon
                    points={currentTable.standing_polygon.map(([x, y]) => `${x * VIEW_WIDTH},${y * VIEW_HEIGHT}`).join(' ')}
                    fill={currentTable.enabled ? '#f59e0b' : '#94a3b8'}
                    fillOpacity={activeMode === 'standing' ? 0.28 : 0.08}
                    stroke={currentTable.enabled ? '#f59e0b' : '#64748b'}
                    strokeWidth={activeMode === 'standing' ? 2.5 : 1}
                    strokeDasharray={activeMode === 'standing' && currentTable.enabled ? undefined : '4 4'}
                    style={{ cursor: isCornerMode ? 'crosshair' : activeMode === 'standing' ? (isTranslating ? 'grabbing' : 'grab') : 'pointer' }}
                    onMouseDown={!isCornerMode && activeMode === 'standing' ? handlePolygonMouseDown : undefined}
                  />
                  <polygon
                    points={currentTable.play_polygon.map(([x, y]) => `${x * VIEW_WIDTH},${y * VIEW_HEIGHT}`).join(' ')}
                    fill={currentTable.enabled ? '#10b981' : '#94a3b8'}
                    fillOpacity={activeMode === 'play' ? 0.35 : 0.15}
                    stroke={currentTable.enabled ? '#10b981' : '#64748b'}
                    strokeWidth={activeMode === 'play' ? 3 : 1.5}
                    style={{ cursor: isCornerMode ? 'crosshair' : activeMode === 'play' ? (isTranslating ? 'grabbing' : 'grab') : 'pointer' }}
                    onMouseDown={!isCornerMode && activeMode === 'play' ? handlePolygonMouseDown : undefined}
                  />
                  <text
                    x={currentTable.play_polygon[0][0] * VIEW_WIDTH + 8}
                    y={currentTable.play_polygon[0][1] * VIEW_HEIGHT + 20}
                    fill="#ffffff"
                    fontSize="13"
                    fontWeight="bold"
                    style={{ pointerEvents: 'none' }}
                  >
                    BÀN CAM {currentTable.table_id}{!currentTable.enabled ? ' (TẠM TẮT)' : ''}
                  </text>
                  {!isCornerMode && activePoints.map(([x, y], idx) => {
                    const px = x * VIEW_WIDTH;
                    const py = y * VIEW_HEIGHT;
                    const color = !currentTable.enabled ? '#64748b' : activeMode === 'play' ? '#047857' : '#f59e0b';
                    return (
                      <g key={idx}>
                        {selectedVertex === idx && (
                          <circle cx={px} cy={py} r={15} fill="none" stroke="#38bdf8" strokeWidth={2} strokeDasharray="3 3" />
                        )}
                        <circle
                          cx={px}
                          cy={py}
                          r={draggingIdx === idx ? 12 : 9}
                          fill={color}
                          stroke="#ffffff"
                          strokeWidth={2.5}
                          style={{ cursor: 'pointer' }}
                          onMouseDown={e => handleVertexMouseDown(e, idx)}
                        />
                        <text x={px + 12} y={py + 5} fill="#ffffff" fontSize="12" fontWeight="bold" style={{ pointerEvents: 'none' }}>
                          {idx + 1}
                        </text>
                      </g>
                    );
                  })}
                </g>
              )}
            </svg>

            {loupeEnabled && cursorCoords && (
              <div className="roi-loupe" style={getLoupeStyle()}>
                <div className="roi-loupe-crosshair-h" />
                <div className="roi-loupe-crosshair-v" />
                <div className="roi-loupe-coord">
                  X: {(cursorCoords[0] * 100).toFixed(1)}% | Y: {(cursorCoords[1] * 100).toFixed(1)}%
                </div>
              </div>
            )}
          </div>

          <div className="roi-controls">
            <Card flat className="roi-side-card">
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <strong>Ghép Bàn camera {selectedTable}</strong>
                <Badge tone={mappedVenueTable ? 'ok' : 'neutral'}>
                  {mappedVenueTable ? `→ ${mappedVenueTable.name}` : 'Chưa ghép'}
                </Badge>
              </div>
              {activeVenueTables.length === 0 ? (
                <p className="muted">Quán chưa có bàn hoạt động để ghép.</p>
              ) : (
                <>
                  <SelectField
                    label="Bàn của quán nhận tín hiệu"
                    value={customAssignedVenueId ? String(customAssignedVenueId) : ''}
                    onChange={e => updateVenueMapping(e.target.value)}
                  >
                    <option value="">Tự động theo thứ tự</option>
                    {activeVenueTables.map(t => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                  </SelectField>
                  {hasCustomMapping && (
                    <Button size="sm" variant="ghost" onClick={() => { ctx?.setTableMap({}); toast('info', 'Đã đặt lại ghép bàn mặc định.'); }}>
                      Đặt lại ghép mặc định
                    </Button>
                  )}
                </>
              )}
            </Card>

            {!currentTable ? (
              <Card flat className="roi-side-card">
                <strong>Bàn camera {selectedTable} · Chưa vẽ ROI</strong>
                <p className="muted">Bàn này chưa có vùng theo dõi trên khung hình camera.</p>
                <Button variant="primary" size="sm" onClick={() => handleAddTable(selectedTable)}>
                  + Tạo vùng ROI Bàn {selectedTable}
                </Button>
              </Card>
            ) : (
              <>
                <Card flat className="roi-side-card">
                  <Switch
                    label={`Theo dõi AI cho Bàn cam ${currentTable.table_id}`}
                    checked={currentTable.enabled}
                    onChange={checked => handleToggleEnabled(currentTable.table_id, checked)}
                  />
                  <p className="muted">Tắt khi bàn phủ bạt hoặc tạm ngừng sử dụng.</p>
                </Card>

                <Card flat className="roi-side-card">
                  <strong>Lớp &amp; thao tác vẽ</strong>
                  <div className="roi-btn-grid">
                    <Button size="sm" variant={activeMode === 'play' ? 'primary' : 'secondary'} onClick={() => { setActiveMode('play'); setSelectedVertex(null); }}>
                      Mặt nỉ ({currentTable.play_polygon.length})
                    </Button>
                    <Button size="sm" variant={activeMode === 'standing' ? 'primary' : 'secondary'} onClick={() => { setActiveMode('standing'); setSelectedVertex(null); }}>
                      Vùng đứng ({currentTable.standing_polygon.length})
                    </Button>
                  </div>
                  <div className="roi-btn-grid">
                    <Button size="sm" variant={toolMode === 'select' ? 'primary' : 'secondary'} onClick={() => setToolMode('select')}>
                      Chọn &amp; Kéo
                    </Button>
                    <Button size="sm" variant={toolMode === 'add' ? 'primary' : 'secondary'} onClick={() => setToolMode('add')}>
                      + Thêm đỉnh
                    </Button>
                  </div>
                  {activeMode === 'play' && (
                    <label className="roi-check-inline">
                      <input type="checkbox" checked={syncStanding} onChange={e => setSyncStanding(e.target.checked)} />
                      Kéo cả vùng đứng khi di chuyển mặt nỉ
                    </label>
                  )}
                  <label className="roi-check-inline">
                    <input type="checkbox" checked={loupeEnabled} onChange={e => setLoupeEnabled(e.target.checked)} />
                    Kính lúp phóng to góc (3.5×)
                  </label>
                </Card>

                <Card flat className="roi-side-card">
                  <strong>Căn nhanh vùng bàn</strong>
                  <div className="stack" style={{ gap: 'var(--space-2)' }}>
                    <Button
                      size="sm"
                      variant={isCornerMode ? 'primary' : 'secondary'}
                      onClick={() => {
                        setIsCornerMode(true);
                        setCornerPoints([]);
                        setSelectedVertex(null);
                        setActiveMode('play');
                        setNotice('Click lần lượt 4 góc mép nỉ trên ảnh (trên-trái, trên-phải, dưới-phải, dưới-trái).');
                      }}
                    >
                      {isCornerMode ? 'Đang chờ chấm 4 góc…' : 'Chấm 4 góc vẽ lại bàn'}
                    </Button>
                    <Button size="sm" variant="secondary" onClick={handleAlignPerspective}>
                      Căn chuẩn phối cảnh
                    </Button>
                    <div className="roi-slider-container">
                      <div className="roi-slider-label">
                        <span>Độ rộng vùng đứng</span>
                        <span className="num">+{standingMargin}%</span>
                      </div>
                      <input
                        type="range"
                        min={15}
                        max={60}
                        step={1}
                        value={standingMargin}
                        onChange={e => handleStandingMarginChange(Number(e.target.value))}
                        className="roi-slider"
                      />
                    </div>
                    <Button size="sm" variant="secondary" onClick={handleOptimizeStandingZones}>
                      Tối ưu vùng đứng (tránh chồng lấn)
                    </Button>
                    <Button size="sm" variant="secondary" onClick={createStandardRectangle}>
                      Tạo hình chữ nhật chuẩn
                    </Button>
                    <Button size="sm" variant="secondary" onClick={generateStandingFromPlay}>
                      Sinh vùng đứng bao quanh
                    </Button>
                    <div className="roi-btn-grid">
                      <Button size="sm" variant="secondary" onClick={() => scalePolygon(1.1)}>Mở rộng +10%</Button>
                      <Button size="sm" variant="secondary" onClick={() => scalePolygon(0.9)}>Thu nhỏ -10%</Button>
                    </div>
                    {selectedVertex !== null && (
                      <Button size="sm" variant="danger" onClick={deleteSelectedVertex}>
                        Xoá đỉnh #{selectedVertex + 1}
                      </Button>
                    )}
                  </div>
                </Card>
              </>
            )}
          </div>
        </div>
      </Card>

      {confirmDeleteId !== null && (
        <ConfirmDialog
          open
          title={`Xoá ROI Bàn camera ${confirmDeleteId}?`}
          description="Thao tác xoá vùng mặt nỉ và vùng đứng của bàn này. Bạn cần bấm Lưu cấu hình ROI để áp dụng lên camera."
          confirmLabel="Xoá vùng ROI"
          cancelLabel="Huỷ"
          danger
          onConfirm={() => confirmDeleteTable(confirmDeleteId)}
          onCancel={() => setConfirmDeleteId(null)}
        />
      )}
    </div>
  );
}
