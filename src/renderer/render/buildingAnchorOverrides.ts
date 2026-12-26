// Building anchor pipeline — manual overrides + merge helper.
//
// Source of truth is layered:
//   1. buildingAnchors.generated.ts  (auto-measured from art pixels by scripts/gen_building_anchors.py)
//   2. BUILDING_ANCHOR_OVERRIDES below (hand-tuned corrections for art the auto-pass gets wrong:
//      buildings whose footprint is skewed by a protruding tree / signboard / shadow, or whose
//      drawn ground diamond does not match the engine's 2:1 projection).
//   3. ANCHOR_FALLBACK (used when an assetKey has no generated entry at all).
//
// To re-measure after changing art:  python scripts/gen_building_anchors.py
// Then tweak only the offenders here. Override merges field-by-field over the generated values.

import { BUILDING_ANCHORS } from './buildingAnchors.generated';

export interface BuildingAnchor {
  /** Horizontal position of the footprint centre, as a fraction of image width (0..1). */
  anchorXFrac: number;
  /** Vertical position of the footprint front-bottom vertex, as a fraction of image height (0..1). */
  anchorYFrac: number;
  /** Drawn ground-footprint width as a fraction of image width (0..1); maps to the tile iso-width. */
  footprintWidthFrac: number;
  /** This verified illustration already contains its own finished ground surface. */
  paintedGround?: true;
  /** Inset the illustrated footprint around its centre (never changes occupancy). */
  footprintInsetFrac?: number;
  /** The measured image X is the painted front tip, rather than the full pad midpoint. */
  anchorAtFrontTip?: true;
  /** Small art calibration around the ground origin (never rotates occupancy). */
  rotationDegrees?: number;
  /** Asset-only vertical correction to match the 2:1 ground edge slope. */
  verticalCalibration?: number;
}

const ANCHOR_FALLBACK: BuildingAnchor = {
  anchorXFrac: 0.5,
  anchorYFrac: 1.0,
  footprintWidthFrac: 1.0,
};

// Hand-tuned corrections. Provide only the fields that need fixing.
// Example: bld_house: { anchorXFrac: 0.46, footprintWidthFrac: 0.74 },
export const BUILDING_ANCHOR_OVERRIDES: Record<string, Partial<BuildingAnchor>> = {
  // Measured on the runtime WebPs, not their PNG masters or alpha outliers.
  // Road and field sprites have clear lower padding; the painted front tip is above it.
  bld_post_road: { anchorXFrac: 0.493, anchorYFrac: 0.800, footprintWidthFrac: 0.994, paintedGround: true },
  bld_farm: { anchorXFrac: 0.501, anchorYFrac: 0.819, footprintWidthFrac: 0.957, paintedGround: true, footprintInsetFrac: 0.12 },
  // The field and grove already have painted ground; keep both sprites proportional.
  bld_hemp_field: { anchorXFrac: 513 / 1024, anchorYFrac: 666 / 669, footprintInsetFrac: 0.065, paintedGround: true },
  bld_mulberry_grove: { anchorXFrac: 495 / 991, anchorYFrac: 713 / 716, footprintInsetFrac: 0.08, paintedGround: true },
  // Production yards have finished paving/soil; key off each runtime WebP front tip.
  bld_woodcutter: { anchorXFrac: 488 / 978, anchorYFrac: 805 / 806, footprintInsetFrac: 0.045, paintedGround: true },
  bld_quarry: { anchorXFrac: 485 / 973, anchorYFrac: 815 / 816, footprintInsetFrac: 0.055, paintedGround: true },
  bld_tin_mine: { anchorXFrac: 506 / 1024, anchorYFrac: 669 / 672, footprintInsetFrac: 0.07, paintedGround: true },
  // Finished workshop floors are already painted; preserve the original texture dimensions.
  bld_pottery_kiln: { anchorXFrac: 495 / 992, anchorYFrac: 864 / 865, footprintInsetFrac: 0.04, paintedGround: true },
  bld_loom_house: { anchorXFrac: 498 / 996, anchorYFrac: 815 / 816, footprintInsetFrac: 0.05, paintedGround: true },
  bld_smithy: { anchorXFrac: 497 / 996, anchorYFrac: 893 / 894, footprintInsetFrac: 0.07, paintedGround: true },
  // Public courtyards include their own stone or earth platform.
  bld_well: { anchorXFrac: 508 / 1018, anchorYFrac: 851 / 852, footprintInsetFrac: 0.065, paintedGround: true },
  bld_academy: { anchorXFrac: 488 / 974, anchorYFrac: 770 / 771, footprintInsetFrac: 0.09, paintedGround: true },
  bld_ancestor_shrine: { anchorXFrac: 846 / 1640, anchorYFrac: 1395 / 1396, footprintWidthFrac: 1, footprintInsetFrac: 0.09, paintedGround: true },
  // 3x3 civic sites: leave the sculpted stone steps and earth aprons as the only floor.
  bld_stele_yard: { anchorXFrac: 503 / 1006, anchorYFrac: 756 / 757, footprintInsetFrac: 0.08, paintedGround: true },
  bld_censor: { anchorXFrac: 510 / 1021, anchorYFrac: 841 / 842, footprintInsetFrac: 0.08, paintedGround: true },
  bld_observatory: { anchorXFrac: 512 / 1024, anchorYFrac: 865 / 866, footprintInsetFrac: 0.09, paintedGround: true },
  // Monumental courtyards are already drawn; leave room between adjacent 4x4 footprints.
  bld_palace: { anchorXFrac: 511 / 1022, anchorYFrac: 793 / 794, footprintInsetFrac: 0.075, paintedGround: true },
  bld_grand_temple: { anchorXFrac: 492 / 984, anchorYFrac: 776 / 777, footprintInsetFrac: 0.085, paintedGround: true },
  bld_nine_cauldrons: { anchorXFrac: 499 / 998, anchorYFrac: 732 / 733, footprintInsetFrac: 0.09, paintedGround: true },
  // The barracks apron is asymmetric; use its painted front tip rather than the texture midpoint.
  bld_barracks: { anchorXFrac: 606 / 1575, anchorYFrac: 1558 / 1559, footprintInsetFrac: 0.16, anchorAtFrontTip: true, paintedGround: true },
  bld_stable: { anchorXFrac: 495 / 990, anchorYFrac: 719 / 720, footprintInsetFrac: 0.075, paintedGround: true },
  // The forge floor tip is measured on the repaired runtime WebP, not alpha specks.
  bld_iron_forge: { anchorXFrac: 512 / 1024, anchorYFrac: 950 / 1024, footprintWidthFrac: 1006 / 1024, footprintInsetFrac: 0.075, paintedGround: true },
  // The original military courtyards cover their own ground, without a second plinth.
  bld_beacon_tower: { anchorXFrac: 491 / 983, anchorYFrac: 970 / 971, footprintInsetFrac: 0.07, paintedGround: true },
  bld_watchtower: { anchorXFrac: 475 / 952, anchorYFrac: 913 / 914, footprintInsetFrac: 0.075, paintedGround: true },
  bld_imperial_guard: { anchorXFrac: 493 / 987, anchorYFrac: 647 / 648, footprintInsetFrac: 0.085, paintedGround: true },
  bld_house: { anchorXFrac: 0.464, paintedGround: true },
  bld_market: { paintedGround: true },
  bld_water_mill: { paintedGround: true },
  // These three courtyards already sit on their own painted ground.
  bld_village_school: { paintedGround: true },
  bld_envoy_lodge: { paintedGround: true },
  bld_granary: { paintedGround: true },
  // 4×3: the projected front is right of the midpoint. The art fronts are centered
  // in their own textures, so place them at the actual in-set front point.
  // The 5x1 wall master is projected directly from the real ground polygon.
  bld_city_wall: { anchorXFrac: 720 / 1024, anchorYFrac: 660 / 768, footprintWidthFrac: 720 / 1024, anchorAtFrontTip: true, paintedGround: true },
  // The relay art was composed for 2x3; values measured on its 1536x1024 runtime WebP.
  bld_relay_station: { anchorXFrac: 638 / 1536, anchorYFrac: 996 / 1024, footprintWidthFrac: 1501 / 1536, footprintInsetFrac: 0.04, anchorAtFrontTip: true, paintedGround: true, rotationDegrees: -2.5 },
  bld_charcoal_kiln: { anchorXFrac: 883 / 1774, anchorYFrac: 869 / 887, footprintWidthFrac: 1715 / 1774, footprintInsetFrac: 0.045, paintedGround: true, verticalCalibration: 1.19 },
  // One-tile civic ornaments: measured front paving tips and calibrated edge slopes.
  bld_ward_arch: { anchorXFrac: 724/1448, anchorYFrac: 1057/1086, footprintWidthFrac: 1157/1448, footprintInsetFrac: 0.055, paintedGround: true, verticalCalibration: 1.19 },
  bld_stone_plaza: { anchorXFrac: 888/1774, anchorYFrac: 852/887, footprintWidthFrac: 1699/1774, footprintInsetFrac: 0.025, paintedGround: true, verticalCalibration: 1.12 },
  // Two-tile garden footprints: asset-only ground calibration, not a placement rule.
  bld_willow_pavilion: { anchorXFrac: 762/1536, anchorYFrac: 1015/1024, footprintWidthFrac: 1349/1536, footprintInsetFrac: 0.065, paintedGround: true, verticalCalibration: 1.40 },
  bld_bamboo_garden: { anchorXFrac: 767/1536, anchorYFrac: 991/1024, footprintWidthFrac: 1368/1536, footprintInsetFrac: 0.06, paintedGround: true, verticalCalibration: 1.18 },
  bld_brewery: { anchorXFrac: 887/1774, anchorYFrac: 882/887, footprintWidthFrac: 1691/1774, footprintInsetFrac: 0.06, paintedGround: true, verticalCalibration: 1.36 },
  // Housing upgrades retain the same 2x2 footprint.
  bld_tile_house: { anchorXFrac: 888/1774, anchorYFrac: 884/887, footprintWidthFrac: 1745/1774, footprintInsetFrac: 0.06, paintedGround: true, verticalCalibration: 1.42 },
  bld_manor: { anchorXFrac: 886/1774, anchorYFrac: 884/887, footprintWidthFrac: 1719/1774, footprintInsetFrac: 0.05, paintedGround: true, verticalCalibration: 1.10 },
  bld_training_ground: { anchorAtFrontTip: true, paintedGround: true, footprintInsetFrac: 0.14 },
  bld_chariot_works: { anchorAtFrontTip: true, paintedGround: true, footprintInsetFrac: 0.17 },
};

// Memoise the merged result per assetKey: rerenderBuildings asks for it once per building,
// and the value only changes when the generated data or overrides change (i.e. never at runtime).
const _cache = new Map<string, BuildingAnchor>();

/** Merge generated anchor data with any manual override for the given assetKey. */
export function getBuildingAnchor(assetKey: string): BuildingAnchor {
  const cached = _cache.get(assetKey);
  if (cached) return cached;
  const base: BuildingAnchor = BUILDING_ANCHORS[assetKey] ?? ANCHOR_FALLBACK;
  const override = BUILDING_ANCHOR_OVERRIDES[assetKey];
  const merged: BuildingAnchor = override ? { ...base, ...override } : base;
  _cache.set(assetKey, merged);
  return merged;
}
