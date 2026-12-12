import type {
  AiCalibrationConfig,
  AiPoint2D,
  AiTableZoneConfig,
  AiZoneOverlapWarning,
} from '../../cameraAi';

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function clamp01(value: number): number {
  return Math.max(0, Math.min(1, round3(value)));
}

function ccw(a: AiPoint2D, b: AiPoint2D, c: AiPoint2D): boolean {
  return (c[1] - a[1]) * (b[0] - a[0]) > (b[1] - a[1]) * (c[0] - a[0]);
}

function segmentsIntersect(p1: AiPoint2D, p2: AiPoint2D, p3: AiPoint2D, p4: AiPoint2D): boolean {
  if (
    (p1[0] === p3[0] && p1[1] === p3[1]) ||
    (p1[0] === p4[0] && p1[1] === p4[1]) ||
    (p2[0] === p3[0] && p2[1] === p3[1]) ||
    (p2[0] === p4[0] && p2[1] === p4[1])
  ) {
    return false;
  }
  return ccw(p1, p3, p4) !== ccw(p2, p3, p4) && ccw(p1, p2, p3) !== ccw(p1, p2, p4);
}

export function pointInPolygon(point: AiPoint2D, poly: AiPoint2D[]): boolean {
  const [x, y] = point;
  const n = poly.length;
  if (n < 3) return false;
  let inside = false;
  let [p1x, p1y] = poly[0];
  for (let i = 1; i <= n; i += 1) {
    const [p2x, p2y] = poly[i % n];
    if (y > Math.min(p1y, p2y) && y <= Math.max(p1y, p2y) && x <= Math.max(p1x, p2x)) {
      const xints = p1y !== p2y ? ((y - p1y) * (p2x - p1x)) / (p2y - p1y) + p1x : x;
      if (p1x === p2x || x <= xints) {
        inside = !inside;
      }
    }
    p1x = p2x;
    p1y = p2y;
  }
  return inside;
}

export function polygonsOverlap(polyA: AiPoint2D[], polyB: AiPoint2D[]): boolean {
  if (polyA.length < 3 || polyB.length < 3) return false;
  for (let i = 0; i < polyA.length; i += 1) {
    const a1 = polyA[i];
    const a2 = polyA[(i + 1) % polyA.length];
    for (let j = 0; j < polyB.length; j += 1) {
      const b1 = polyB[j];
      const b2 = polyB[(j + 1) % polyB.length];
      if (segmentsIntersect(a1, a2, b1, b2)) return true;
    }
  }
  for (const p of polyA) {
    if (pointInPolygon(p, polyB)) return true;
  }
  for (const p of polyB) {
    if (pointInPolygon(p, polyA)) return true;
  }
  return false;
}

export function detectLocalOverlaps(tables: AiTableZoneConfig[]): AiZoneOverlapWarning[] {
  const enabled = tables.filter(t => t.enabled);
  const warnings: AiZoneOverlapWarning[] = [];
  for (let i = 0; i < enabled.length; i += 1) {
    for (let j = i + 1; j < enabled.length; j += 1) {
      const a = enabled[i];
      const b = enabled[j];
      if (polygonsOverlap(a.standing_polygon, b.standing_polygon)) {
        warnings.push({
          table_a: a.table_id,
          table_b: b.table_id,
          message: `Vùng đứng của Bàn ${a.table_id} và Bàn ${b.table_id} bị giao nhau. Vùng giao này sẽ kích hoạt trạng thái AMBIGUOUS khi có người xuất hiện.`,
        });
      }
    }
  }
  return warnings;
}

export function alignPerspectivePolygon(poly: AiPoint2D[]): AiPoint2D[] {
  if (poly.length !== 4) return poly;
  const [p0, p1, p2, p3] = poly;

  const midTop: AiPoint2D = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
  const midBottom: AiPoint2D = [(p3[0] + p2[0]) / 2, (p3[1] + p2[1]) / 2];
  const midLeft: AiPoint2D = [(p0[0] + p3[0]) / 2, (p0[1] + p3[1]) / 2];
  const midRight: AiPoint2D = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];

  const lenTop = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  const lenBottom = Math.hypot(p2[0] - p3[0], p2[1] - p3[1]);
  const lenLeft = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
  const lenRight = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);

  const isHorizontal = lenTop + lenBottom >= lenLeft + lenRight;

  if (isHorizontal) {
    const axisV = [midBottom[0] - midTop[0], midBottom[1] - midTop[1]];
    const axisLen = Math.hypot(axisV[0], axisV[1]) || 1;
    const normX = axisV[1] / axisLen;
    const normY = -axisV[0] / axisLen;

    const avgTop = (lenTop + lenBottom * 0.9) / 2;
    const avgBottom = (lenBottom + lenTop * 1.1) / 2;
    const halfTop = avgTop / 2;
    const halfBottom = avgBottom / 2;

    return [
      [clamp01(midTop[0] - normX * halfTop), clamp01(midTop[1] - normY * halfTop)],
      [clamp01(midTop[0] + normX * halfTop), clamp01(midTop[1] + normY * halfTop)],
      [clamp01(midBottom[0] + normX * halfBottom), clamp01(midBottom[1] + normY * halfBottom)],
      [clamp01(midBottom[0] - normX * halfBottom), clamp01(midBottom[1] - normY * halfBottom)],
    ];
  }

  const axisH = [midRight[0] - midLeft[0], midRight[1] - midLeft[1]];
  const axisLen = Math.hypot(axisH[0], axisH[1]) || 1;
  const normX = -axisH[1] / axisLen;
  const normY = axisH[0] / axisLen;

  const avgLeft = (lenLeft + lenRight * 0.9) / 2;
  const avgRight = (lenRight + lenLeft * 1.1) / 2;
  const halfLeft = avgLeft / 2;
  const halfRight = avgRight / 2;

  return [
    [clamp01(midLeft[0] - normX * halfLeft), clamp01(midLeft[1] - normY * halfLeft)],
    [clamp01(midRight[0] - normX * halfRight), clamp01(midRight[1] - normY * halfRight)],
    [clamp01(midRight[0] + normX * halfRight), clamp01(midRight[1] + normY * halfRight)],
    [clamp01(midLeft[0] + normX * halfLeft), clamp01(midLeft[1] + normY * halfLeft)],
  ];
}

export function buildNonOverlappingStandingPolygon(
  playPolygon: AiPoint2D[],
  otherStandingPolygons: AiPoint2D[][],
  defaultScale = 1.35,
): AiPoint2D[] {
  if (playPolygon.length < 3) return playPolygon;
  const cx = playPolygon.reduce((acc, p) => acc + p[0], 0) / playPolygon.length;
  const cy = playPolygon.reduce((acc, p) => acc + p[1], 0) / playPolygon.length;
  const xs = playPolygon.map(p => p[0]);
  const ys = playPolygon.map(p => p[1]);
  const tableWidth = Math.max(0.05, Math.max(...xs) - Math.min(...xs));
  const tableHeight = Math.max(0.02, Math.max(...ys) - Math.min(...ys));
  const aspectFlatness = Math.min(2.2, Math.max(1.0, tableWidth / tableHeight));
  const baseScale = Math.max(1.05, Math.min(1.8, defaultScale));
  const scaleSteps = [baseScale, baseScale * 0.94, baseScale * 0.88, baseScale * 0.82, 1.12, 1.05, 1.03].filter(
    (v, i, arr) => v >= 1.03 && arr.indexOf(v) === i,
  );

  const scalePt = (x: number, y: number, s: number): AiPoint2D => {
    const persp = 1.0 + (y - cy) * 0.15;
    const clampedS = 1.0 + (s - 1.0) * Math.max(0.85, Math.min(1.25, persp));
    const floorDrop = y > cy ? (s - 1.0) * 0.12 * tableWidth * Math.min(1.6, aspectFlatness * 0.7) : 0;
    return [
      clamp01(cx + (x - cx) * clampedS),
      clamp01(cy + (y - cy) * clampedS + floorDrop),
    ];
  };

  const vertexScales = playPolygon.map(([x, y]) => {
    for (const s of scaleSteps) {
      const candidate = scalePt(x, y, s);
      if (!otherStandingPolygons.some(other => pointInPolygon(candidate, other))) {
        return s;
      }
    }
    return 1.03;
  });

  for (const maxScale of scaleSteps) {
    const candidatePoly = playPolygon.map(([x, y], idx) =>
      scalePt(x, y, Math.min(vertexScales[idx], maxScale)),
    );
    if (!otherStandingPolygons.some(other => polygonsOverlap(candidatePoly, other))) {
      return candidatePoly;
    }
  }

  return playPolygon.map(([x, y]) => scalePt(x, y, 1.03));
}

const DEFAULT_SLOTS: Array<[number, number, number, number]> = [
  [0.08, 0.12, 0.28, 0.34],
  [0.38, 0.12, 0.58, 0.34],
  [0.68, 0.12, 0.88, 0.34],
  [0.08, 0.52, 0.28, 0.74],
  [0.38, 0.52, 0.58, 0.74],
  [0.68, 0.52, 0.88, 0.74],
  [0.23, 0.33, 0.43, 0.54],
  [0.54, 0.33, 0.74, 0.54],
];

export function createDefaultTableZone(tableId: number, existingTables: AiTableZoneConfig[]): AiTableZoneConfig {
  const otherStanding = existingTables.map(t => t.standing_polygon);
  const startIdx = (Math.max(1, tableId) - 1) % DEFAULT_SLOTS.length;

  for (let step = 0; step < DEFAULT_SLOTS.length; step += 1) {
    const [x1, y1, x2, y2] = DEFAULT_SLOTS[(startIdx + step) % DEFAULT_SLOTS.length];
    const play: AiPoint2D[] = [
      [x1, y1],
      [x2, y1],
      [x2, y2],
      [x1, y2],
    ];
    const standing = buildNonOverlappingStandingPolygon(play, otherStanding, 1.3);
    if (!otherStanding.some(other => polygonsOverlap(standing, other))) {
      return {
        table_id: tableId,
        enabled: true,
        play_polygon: play,
        standing_polygon: standing,
      };
    }
  }

  const [x1, y1, x2, y2] = DEFAULT_SLOTS[startIdx];
  const play: AiPoint2D[] = [
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
  ];
  return {
    table_id: tableId,
    enabled: true,
    play_polygon: play,
    standing_polygon: buildNonOverlappingStandingPolygon(play, otherStanding, 1.3),
  };
}

export function getNextUncalibratedTableId(tables: AiTableZoneConfig[], tableCount: number): number | null {
  const maxTables = Math.max(1, Math.min(8, tableCount));
  for (let id = 1; id <= maxTables; id += 1) {
    if (!tables.some(t => t.table_id === id)) return id;
  }
  return null;
}

export function addTableZoneToConfig(
  config: AiCalibrationConfig,
  tableId: number,
  tableCount: number,
): AiCalibrationConfig {
  const maxTables = Math.max(1, Math.min(8, tableCount));
  if (tableId < 1 || tableId > maxTables || config.tables.some(t => t.table_id === tableId)) {
    return config;
  }
  const zone = createDefaultTableZone(tableId, config.tables);
  return {
    ...config,
    tables: [...config.tables, zone].sort((a, b) => a.table_id - b.table_id),
  };
}

export function toggleTableEnabledInConfig(
  config: AiCalibrationConfig,
  tableId: number,
  enabled: boolean,
): AiCalibrationConfig {
  return {
    ...config,
    tables: config.tables.map(t => (t.table_id === tableId ? { ...t, enabled } : t)),
  };
}

export function removeTableZoneFromConfig(config: AiCalibrationConfig, tableId: number): AiCalibrationConfig {
  return {
    ...config,
    tables: config.tables.filter(t => t.table_id !== tableId),
  };
}

export function shouldRefreshRoiPreview(
  prev: { active: boolean; sourceKey: string },
  next: { active: boolean; sourceKey: string },
  hasAutoPreview: boolean,
): { clearAutoPreview: boolean; refreshPreview: boolean } {
  const sourceChanged = prev.sourceKey !== next.sourceKey;
  const becameActive = !prev.active && next.active;
  return {
    clearAutoPreview: sourceChanged,
    refreshPreview: next.active && (sourceChanged || (becameActive && !hasAutoPreview)),
  };
}
