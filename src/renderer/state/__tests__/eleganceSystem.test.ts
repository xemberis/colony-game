import { EventEmitter } from 'eventemitter3';
import { describe, expect, it } from 'vitest';
import { getBuildingDef } from '../../data/buildingRegistry';
import type { BuildingInstance } from '../../data/schema';
import { GameStore, type GameState } from '../gameStore';
import { deserialize, serialize } from '../saveLoad';
import { computeClassNeedState } from '../classNeeds';

const size = { width: 24, height: 20 };
function building(defId: string, x: number, y: number, status: BuildingInstance['status'] = 'working'): BuildingInstance {
  return { defId, position: { x, y }, status, tier: getBuildingDef(defId)!.tier, constructionProgress: 100, modifiers: [] };
}
function city(buildings: BuildingInstance[], extra: Partial<GameState> = {}) {
  return new GameStore(new EventEmitter(), { buildings, ...extra, worldMap: { ...size, seed: 0, resourceNodes: [],
    tiles: Array.from({ length: size.width * size.height }, () => ({ terrain: 'plain', buildable: true })) } });
}

describe('M2-B 城市清雅度', () => {
  it('includes the Manhattan boundary of the whole footprint and adds each working source once per house', () => {
    const store = city([building('bld_well', 0, 0), building('bld_house', 4, 2),
      building('bld_quarry', 6, 3), building('bld_palace', 2, 3, 'blueprint'),
      building('bld_pottery_kiln', 2, 5, 'derelict'), building('bld_smithy', 1, 5, 'constructing')]);
    expect(store.getEleganceAt(3, 2)).toBe(-6);
    expect(store.getEleganceAt(4, 2)).toBe(-12);
    // The nearest house tile is (4,2), four steps from the well.
    expect(store.getBuildingElegance(1)).toBe(-12);
    expect(store.getEleganceAt(-1, 2)).toBe(0);
    expect(store.getEleganceAt(24, 1)).toBe(0);
    expect(store.getCityEleganceSummary().total).toBe(-6);
  });

  it('reuses the cache on roads and idle ticks, then refreshes on completion, relocation and demolition', () => {
    const store = city([], { resources: { wood: 20 } });
    expect(store.placeBuilding(getBuildingDef('bld_well')!, 0, 0, size)).toEqual({ ok: true });
    expect(store.getEleganceAt(0, 0)).toBe(0);
    store.tickDay();
    const active = store.getCityEleganceSummary();
    expect(active.total).toBe(6);
    store.placeRoadBatch([{ x: 8, y: 8 }], 1);
    store.tickDay();
    expect(store.getCityEleganceSummary()).toBe(active);
    expect(store.relocateBuilding(0, 12, 12).ok).toBe(true);
    expect(store.getEleganceAt(0, 0)).toBe(0);
    expect(store.getEleganceAt(12, 12)).toBe(6);
    store.removeBuilding(store.getBuildings()[0]!);
    expect(store.getCityEleganceSummary().total).toBe(0);
  });

  it('pays a capped influence bonus every ten days according to net source strength', () => {
    const store = city([building('bld_stele_yard', 2, 2), building('bld_stele_yard', 10, 2)], { currentDay: 9 });
    expect(store.getCityEleganceSummary()).toEqual({ total: 36, influencePerTenDays: 2 });
    const before = store.getInfluence();
    store.tickDay();
    expect(store.getInfluence() - before).toBe(3);
    store.replaceState({ ...store.getState(), currentDay: 19, resources: { influence: store.getInfluenceCap() - 1 } });
    store.tickDay();
    expect(store.getInfluence()).toBe(store.getInfluenceCap());
  });

  it('round-trips upgraded houses, all gardens, brewery and wine in v11 and rebuilds local fields', () => {
    const ids = ['tile_house', 'manor', 'stone_plaza', 'willow_pavilion', 'ward_arch', 'bamboo_garden', 'brewery'];
    const houses = ids.map((id, i) => building('bld_' + id, i * 3, 3));
    const store = city(houses, { resources: { wine: 7 } });
    const summary = store.getCityEleganceSummary();
    const blob = serialize(store.getState());
    expect(blob.schemaVersion).toBe(13);
    const restored = city([]);
    expect(restored.getCityEleganceSummary().total).toBe(0);
    restored.replaceState(deserialize(JSON.parse(JSON.stringify(blob))));
    expect(restored.getBuildings()).toEqual(houses);
    expect(restored.getResources().wine).toBe(7);
    expect(restored.getCityEleganceSummary()).toEqual(summary);
    expect(restored.getBuildingElegance(1)).toBe(store.getBuildingElegance(1));
    expect(computeClassNeedState('farmer', restored.getBuildings(), { grain: 5 }).unmet).toEqual([]);
  });
});
