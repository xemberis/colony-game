import { describe, expect, it } from 'vitest';
import { computeAmbientMix } from '../ambientMix';
import type { BuildingInstance } from '../../data/schema';
import type { WorldMap } from '../../data/mapSchema';

const map: WorldMap = { width: 30, height: 30, tiles: Array.from({ length: 900 }, () => ({ terrain: 'plain', buildable: true })), resourceNodes: [], seed: 1 };
const building = (defId: string, status: BuildingInstance['status'] = 'working', x = 15): BuildingInstance => ({ defId, position: { x, y: 15 }, status, tier: 1, constructionProgress: 100, modifiers: [] });
const center = { x: 15, y: 15 };
describe('camera-local ambient density', () => {
  it('fades out at distant zoom and excludes inactive or distant buildings', () => {
    const bs = [building('bld_market'), building('bld_smithy', 'constructing'), building('bld_iron_forge', 'working', 29)];
    expect(computeAmbientMix(center, 0.65, bs, map)).toEqual({ market: 0, forge: 0, river: 0 });
    expect(computeAmbientMix(center, 1.5, bs, map)).toEqual({ market: 1 / 3, forge: 0, river: 0 });
  });
  it('density saturates; all three forges and river are audible', () => {
    const wet = { ...map, tiles: map.tiles.map(() => ({ terrain: 'river' as const, buildable: false })) };
    const bs = ['bld_smithy', 'bld_iron_forge', 'bld_pottery_kiln'].map(id => building(id));
    expect(computeAmbientMix(center, 1.5, bs, wet)).toEqual({ market: 0, forge: 0.75, river: 1 });
    expect(computeAmbientMix(center, 8, Array.from({ length: 50 }, () => building('bld_market')), map).market).toBe(1);
  });
  it('keeps the copper forge silent until production has resumed', () => {
    const bs = [building('bld_smithy')];
    const stopped = {
      buildingIndex: 0, logisticsFactor: 1, roadStatus: 'unrestricted' as const,
      inputSupplyRatio: 0, shortageResource: 'tin' as const, limitingResource: 'tin' as const,
      actualOutput: {}, actualConsumption: {},
    };
    expect(computeAmbientMix(center, 1.5, bs, map, [stopped]).forge).toBe(0);
    expect(computeAmbientMix(center, 1.5, bs, map, [
      { ...stopped, inputSupplyRatio: 1, actualOutput: { bronze: 3 } },
    ]).forge).toBe(0.25);
  });
  it('invalid camera input is silent and leaves input data intact', () => {
    const before = JSON.stringify(map);
    expect(computeAmbientMix({ x: NaN, y: 1 }, Infinity, [], map)).toEqual({ market: 0, forge: 0, river: 0 });
    expect(JSON.stringify(map)).toBe(before);
  });
});
