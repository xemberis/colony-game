import { describe, it, expect } from 'vitest';
import { getBuildingAnchor, BUILDING_ANCHOR_OVERRIDES } from '../buildingAnchorOverrides';
import { BUILDING_ANCHORS } from '../buildingAnchors.generated';

describe('getBuildingAnchor', () => {
  it.each(['bld_village_school', 'bld_envoy_lodge', 'bld_granary'])(
    'keeps the anchor and scale of %s while suppressing its duplicate foundation',
    key => expect(getBuildingAnchor(key)).toEqual({ ...BUILDING_ANCHORS[key], paintedGround: true }),
  );

  it.each([
    'bld_hemp_field', 'bld_mulberry_grove', 'bld_woodcutter', 'bld_quarry', 'bld_tin_mine',
    'bld_pottery_kiln', 'bld_loom_house', 'bld_smithy', 'bld_well', 'bld_academy', 'bld_ancestor_shrine',
    'bld_stele_yard', 'bld_censor', 'bld_observatory',
    'bld_palace', 'bld_grand_temple', 'bld_nine_cauldrons',
    'bld_barracks', 'bld_stable', 'bld_iron_forge',
    'bld_beacon_tower', 'bld_watchtower', 'bld_imperial_guard',
  ])(
    'retains the painted ground of %s without stretching the art',
    key => {
      const anchor = getBuildingAnchor(key);
      expect(anchor.paintedGround).toBe(true);
      expect(anchor.footprintInsetFrac).toBeGreaterThan(0);
      expect(anchor.verticalCalibration).toBeUndefined();
    },
  );

  it('uses a calibrated painted front tip for the 2x3 relay art', () => {
    const relay = getBuildingAnchor('bld_relay_station');
    expect(relay).toMatchObject({ paintedGround: true, anchorAtFrontTip: true, rotationDegrees: -2.5 });
    expect(relay.anchorXFrac).toBeCloseTo(0.4154);
    expect(relay.anchorYFrac).toBeCloseTo(0.9727);
    expect(getBuildingAnchor('bld_village_school').rotationDegrees).toBeUndefined();
  });

  it('未知 assetKey 回退到 (0.5, 1.0, 1.0)', () => {
    const a = getBuildingAnchor('bld_does_not_exist_xyz');
    expect(a).toEqual({ anchorXFrac: 0.5, anchorYFrac: 1.0, footprintWidthFrac: 1.0 });
  });

  it('已知 assetKey 返回生成的元数据，三字段齐全且在 [0,1.x] 合理区间', () => {
    const keys = Object.keys(BUILDING_ANCHORS);
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      const a = getBuildingAnchor(k);
      expect(Number.isFinite(a.anchorXFrac)).toBe(true);
      expect(Number.isFinite(a.anchorYFrac)).toBe(true);
      expect(a.footprintWidthFrac).toBeGreaterThan(0); // 不为 0 → 渲染缩放不会除零/爆炸
      expect(a.anchorXFrac).toBeGreaterThanOrEqual(0);
      expect(a.anchorXFrac).toBeLessThanOrEqual(1);
      expect(a.anchorYFrac).toBeGreaterThanOrEqual(0);
      expect(a.anchorYFrac).toBeLessThanOrEqual(1);
    }
  });

  it('覆写表按字段浅合并到生成值之上（若存在覆写）', () => {
    const overrideKeys = Object.keys(BUILDING_ANCHOR_OVERRIDES);
    for (const k of overrideKeys) {
      const merged = getBuildingAnchor(k);
      const ov = BUILDING_ANCHOR_OVERRIDES[k];
      if (!ov) continue;
      for (const [field, val] of Object.entries(ov)) {
        expect(merged[field as keyof typeof merged]).toBe(val);
      }
    }
  });

  it('同一 key 多次调用返回稳定结果（memo 不破坏正确性）', () => {
    const a1 = getBuildingAnchor('bld_house');
    const a2 = getBuildingAnchor('bld_house');
    expect(a1).toEqual(a2);
  });
});
