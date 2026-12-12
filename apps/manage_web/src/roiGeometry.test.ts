import { describe, expect, it } from 'vitest';
import type { AiCalibrationConfig } from './cameraAi';
import {
  addTableZoneToConfig,
  alignPerspectivePolygon,
  buildNonOverlappingStandingPolygon,
  createDefaultTableZone,
  detectLocalOverlaps,
  getNextUncalibratedTableId,
  pointInPolygon,
  polygonsOverlap,
  removeTableZoneFromConfig,
  shouldRefreshRoiPreview,
  toggleTableEnabledInConfig,
} from './ui/camera/roiGeometry';

describe('roiGeometry helpers', () => {
  it('checks point-in-polygon and polygon overlaps cleanly', () => {
    const sqA: Array<[number, number]> = [[0.1, 0.1], [0.3, 0.1], [0.3, 0.3], [0.1, 0.3]];
    const sqB: Array<[number, number]> = [[0.2, 0.2], [0.4, 0.2], [0.4, 0.4], [0.2, 0.4]];
    const sqC: Array<[number, number]> = [[0.6, 0.6], [0.8, 0.6], [0.8, 0.8], [0.6, 0.8]];

    expect(pointInPolygon([0.2, 0.2], sqA)).toBe(true);
    expect(pointInPolygon([0.5, 0.5], sqA)).toBe(false);
    expect(polygonsOverlap(sqA, sqB)).toBe(true);
    expect(polygonsOverlap(sqA, sqC)).toBe(false);
  });

  it('detects overlaps only for enabled tables and aligns perspective quads', () => {
    const z1 = createDefaultTableZone(1, []);
    const z2 = { ...z1, table_id: 2, enabled: false };
    expect(detectLocalOverlaps([z1, z2])).toHaveLength(0);
    expect(detectLocalOverlaps([z1, { ...z2, enabled: true }])).toHaveLength(1);

    const skewed: Array<[number, number]> = [[0.12, 0.2], [0.52, 0.22], [0.58, 0.6], [0.08, 0.58]];
    const aligned = alignPerspectivePolygon(skewed);
    expect(aligned).toHaveLength(4);
    const standing = buildNonOverlappingStandingPolygon(aligned, [z1.standing_polygon], 1.28);
    expect(standing).toHaveLength(4);
  });

  it('adds, toggles, removes zones and computes preview refresh decisions', () => {
    let cfg: AiCalibrationConfig = {
      camera_id: 'cam1',
      calibration_status: 'calibrated',
      coordinate_system: 'normalized',
      tables: [],
    };
    expect(getNextUncalibratedTableId(cfg.tables, 4)).toBe(1);
    cfg = addTableZoneToConfig(cfg, 1, 4);
    expect(cfg.tables).toHaveLength(1);
    expect(getNextUncalibratedTableId(cfg.tables, 4)).toBe(2);

    cfg = toggleTableEnabledInConfig(cfg, 1, false);
    expect(cfg.tables[0].enabled).toBe(false);

    cfg = removeTableZoneFromConfig(cfg, 1);
    expect(cfg.tables).toHaveLength(0);

    expect(shouldRefreshRoiPreview({ active: false, sourceKey: 'a' }, { active: true, sourceKey: 'a' }, false)).toEqual({
      clearAutoPreview: false,
      refreshPreview: true,
    });
    expect(shouldRefreshRoiPreview({ active: true, sourceKey: 'a' }, { active: true, sourceKey: 'b' }, true)).toEqual({
      clearAutoPreview: true,
      refreshPreview: true,
    });
  });
});
