import { EventEmitter } from 'eventemitter3';
import { describe, expect, it, vi } from 'vitest';
import { getBuildingDef } from '../../data/buildingRegistry';
import type { WorldMap } from '../../data/mapSchema';
import type { BuildingInstance } from '../../data/schema';
import { GameStore, STATE_EVENTS, type GameState, type IEventEmitter } from '../gameStore';
import { evaluateHousing } from '../housingEvolution';

const bounds = { width: 48, height: 16 };
const working = (defId: string, x: number, y = 2): BuildingInstance => ({
  defId, position: { x, y }, tier: getBuildingDef(defId)!.tier,
  status: 'working', constructionProgress: 100, modifiers: [],
});
function makeStore(buildings: BuildingInstance[], overrides: Partial<GameState> = {}) {
  const worldMap: WorldMap = { ...bounds, seed: 1, resourceNodes: [],
    tiles: Array.from({ length: bounds.width * bounds.height }, () => ({ terrain: 'plain', buildable: true })) };
  return new GameStore(new EventEmitter() as unknown as IEventEmitter, {
    worldMap, buildings, populationClasses: { farmer: 8, worker: 4, soldier: 0, scholar: 0 },
    resources: { wood: 100, stone: 100, cloth: 100, grain: 100, rite: 10, wine: 20 }, ...overrides,
  });
}
const village = () => [working('bld_house', 1), working('bld_market', 11), working('bld_well', 9)];

describe('住宅演化', () => {
  it('汇总逐户晋升条件，排除在建及最高级住宅，一次查询只读取一份库存', () => {
    const store = makeStore([...village(), working('bld_house', 36), working('bld_house', 44),
      { ...working('bld_house', 40), status: 'constructing' }, working('bld_manor', 15)]);
    const funds = vi.spyOn(store, 'getConstructionResources');
    const before = structuredClone(store.getState());
    const summary = store.getHousingUpgradeSummary();
    expect(summary.candidates).toBe(3);
    expect(summary.eligible).toBe(1);
    expect(summary.missing).toEqual([{ reason: 'market', count: 2 }, { reason: 'well', count: 2 }]);
    expect(funds).toHaveBeenCalledOnce();
    expect(store.getState()).toEqual(before);
    store.placeRoadBatch([{ x: 1, y: 1 }], 1);
    expect(store.getHousingUpgradeSummary().missing[0]).toEqual({ reason: 'market', count: 3 });
  });

  it('uses an inclusive walking threshold before roads and only working services', () => {
    expect(makeStore(village()).canUpgradeHousing(0)).toBe(true);
    const buildings = village();
    buildings[1]!.position.x++;
    buildings[2]!.status = 'blueprint';
    expect(makeStore(buildings).evaluateHousingUpgrade(0).missing).toEqual(['market', 'well']);
  });

  it('requires a route to the specific market after the first road and responds to cuts', () => {
    const store = makeStore(village());
    expect(store.canUpgradeHousing(0)).toBe(true);
    store.placeRoadBatch([{ x: 1, y: 1 }], 1);
    expect(store.evaluateHousingUpgrade(0).missing).toEqual(['market']);
    store.placeRoadBatch(Array.from({ length: 10 }, (_, i) => ({ x: i + 2, y: 1 })), 1);
    expect(store.canUpgradeHousing(0)).toBe(true);
    store.placeRoadBatch([{ x: 6, y: 1 }], 0);
    expect(store.evaluateHousingUpgrade(0).missing).toEqual(['market']);
  });

  it('counts service coverage in tiles for both dirt and stone roads', () => {
    const store = makeStore([working('bld_house', 0), working('bld_market', 22), working('bld_well', 6)]);
    const route = Array.from({ length: 23 }, (_, x) => ({ x, y: 1 }));
    store.placeRoadBatch(route, 1);
    expect(store.canUpgradeHousing(0)).toBe(false);
    expect(store.placeRoadBatch(route, 2).ok).toBe(true);
    expect(store.canUpgradeHousing(0)).toBe(false);
  });

  it.each([[16, true], [17, false]])('evaluates the well road limit at x=%i', (wellX, expected) => {
    const store = makeStore([working('bld_house', 1), working('bld_market', 7), working('bld_well', wellX)]);
    store.placeRoadBatch(Array.from({ length: wellX }, (_, i) => ({ x: i + 1, y: 1 })), 1);
    expect(store.canUpgradeHousing(0)).toBe(expected);
  });

  it.each([['bld_house', -10], ['bld_tile_house', 10]] as const)('includes the elegance threshold for %s', (id, minimum) => {
    const buildings = [working(id, 1)];
    const supplies = { grain: 10, cloth: 10, rite: 2, wine: 2 };
    expect(evaluateHousing(buildings, 0, supplies, minimum, () => true).eligible).toBe(true);
    expect(evaluateHousing(buildings, 0, supplies, minimum - 1, () => true).missing).toEqual(['elegance']);
  });

  it('rejects smoke, missing supplies, and missing working culture via both upgrade entry points', () => {
    const store = makeStore([working('bld_tile_house', 0), working('bld_charcoal_kiln', 2)], {
      resources: { wood: 100, stone: 100, cloth: 9, rite: 1, wine: 1 },
    });
    const missing = store.evaluateHousingUpgrade(0).missing;
    expect(missing).toEqual(expect.arrayContaining(['culture', 'elegance', 'cloth', 'rite', 'wine']));
    const before = store.getState();
    expect(store.upgradeHousing(0).ok).toBe(false);
    expect(store.upgradeBuilding(0, 2).ok).toBe(false);
    expect(store.getState()).toEqual(before);
  });

  it('spends supplies once per start and stops a batch when supplies run low', () => {
    const store = makeStore([...village(), working('bld_house', 4)], {
      resources: { wood: 50, stone: 40, cloth: 8, grain: 10 },
    });
    expect(store.upgradeAllEligibleHousing()).toEqual({ upgraded: 1, skipped: 1 });
    const state = store.getState();
    expect(state.resources).toMatchObject({ wood: 50, stone: 40, grain: 0, cloth: 3 });
    expect(state.buildings[0]).toMatchObject({ status: 'constructing', upgradingTo: 'bld_tile_house' });
    expect(state.buildings[3]?.status).toBe('working');
    expect(store.upgradeHousing(0).ok).toBe(false);
    expect(store.getState()).toEqual(state);
  });

  it('offers advanced housing only through upgrade, including previously saved blueprints', () => {
    const blueprint = { ...working('bld_manor', 10), status: 'blueprint' as const };
    const store = makeStore([blueprint]);
    for (const id of ['bld_tile_house', 'bld_manor']) {
      const def = getBuildingDef(id)!;
      expect(store.isBuildingUnlocked(def)).toBe(false);
      expect(store.getBuildingUnlockInfo(def).state).toBe('prereq_locked');
      expect(store.placeBuilding(def, 2, 2, bounds).ok).toBe(false);
      expect(store.placeBlueprint(def, 2, 2, bounds).ok).toBe(false);
    }
    expect(store.commitBlueprint(0).ok).toBe(false);
  });

  it.each([0, 1])('prefers idle workers and falls back to idle farmers on manor completion (%i idle workers)', idle => {
    const store = makeStore([working('bld_tile_house', 1), working('bld_academy', 4), working('bld_market', 9)], {
      populationClasses: { farmer: 8, worker: 4 + idle, soldier: 0, scholar: 4 },
    });
    expect(store.upgradeHousing(0).ok).toBe(true);
    let completed = false;
    store.on(STATE_EVENTS.BUILDING_UPGRADED, () => {
      completed = true;
      expect(store.getPopulationClasses()).toMatchObject({ worker: 4, scholar: 5 });
      expect(store.getBuildings()[0]?.defId).toBe('bld_manor');
    });
    for (let day = 0; day < 5 && !completed; day++) store.tickDay();
    expect(completed).toBe(true);
  });

  it('leaves occupied people at their jobs when there is nobody to convert', () => {
    const store = makeStore([working('bld_tile_house', 1), working('bld_academy', 4),
      working('bld_market', 9), working('bld_farm', 14)], {
      populationClasses: { farmer: 4, worker: 4, soldier: 0, scholar: 4 },
      resources: { grain: 0, cloth: 10, rite: 2, wine: 2 },
    });
    expect(store.upgradeHousing(0).ok).toBe(true);
    let completed = false;
    store.on(STATE_EVENTS.BUILDING_UPGRADED, () => {
      completed = true;
      expect(store.getPopulationClasses()).toMatchObject({ farmer: 4, worker: 4, scholar: 4 });
    });
    for (let day = 0; day < 5 && !completed; day++) store.tickDay();
    expect(completed).toBe(true);
  });
});
