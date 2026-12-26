import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore, STATE_EVENTS } from '../gameStore';
import { SETTLEMENT_DEFS, type SettlementId, type SettlementState } from '../../data/settlements';
import type { BuildingInstance, BuildingDef } from '../../data/schema';
import { getBuildingDef } from '../../data/buildingRegistry';
import { deserialize, serialize } from '../saveLoad';
import type { WorldMap } from '../../data/mapSchema';

const map = (): WorldMap => ({ width: 16, height: 16, seed: 42, resourceNodes: [],
  tiles: Array.from({ length: 256 }, () => ({ terrain: 'plain', buildable: true })) });
const building = (defId: string, status: BuildingInstance['status'] = 'working'): BuildingInstance => ({
  defId, position: { x: 1, y: 1 }, status, tier: 1,
  constructionProgress: status === 'working' ? 100 : 0, modifiers: [],
});
function storeAll() {
  const settlements: SettlementState[] = Object.values(SETTLEMENT_DEFS).map(def => ({
    id: def.id, name: def.name, biome: def.biome, unlocked: true, worldMap: map(),
    buildings: [], localStockpile: def.id === 'capital' ? {} : { wood: 7, grain: 50 },
    productionCarry: {},
  }));
  return new GameStore(new EventEmitter(), { mode: 'sandbox', grade: 3, gradeReached: 3,
    rngSeed: 42, resources: { wood: 100, stone: 100, gold: 100, grain: 500, people: 0 },
    settlements, worldMap: settlements[0]!.worldMap, buildings: settlements[0]!.buildings,
  });
}
const town = (store: GameStore, id: SettlementId) => store.getSettlements().find(s => s.id === id)!;

describe('multi-settlement store regression', () => {
  it('rejects a different town’s original and snapshot at the same site, including an identical building', () => {
    const store = storeAll();
    const farm = getBuildingDef('bld_farm')!;
    const place = () => expect(store.placeBlueprint(farm, 3, 3, { width: 16, height: 16 }).ok).toBe(true);
    place();
    const original = store.getBuildings()[0]!;
    const snapshot = store.getState().buildings[0]!;
    store.switchSettlement('mining_town');
    place();
    const removed = vi.fn();
    store.on(STATE_EVENTS.BUILDING_REMOVED, removed);
    expect(store.removeBuilding(original)).toBe(false);
    expect(store.removeBuilding(snapshot)).toBe(false);
    expect(store.getBuildings()).toHaveLength(1);
    expect(removed).not.toHaveBeenCalled();
    store.switchSettlement('capital');
    expect(store.removeBuilding(snapshot)).toBe(true);
    place();
    expect(store.removeBuilding(snapshot)).toBe(false);
    expect(store.removeBuilding(original)).toBe(false);
    expect(store.getBuildings()).toHaveLength(1);
    expect(removed).toHaveBeenCalledOnce();
  });

  it('rejects a stale snapshot after moving, replacing the state or committing the blueprint', () => {
    const store = storeAll();
    const state = structuredClone(store.getState());
    state.resources.people = state.populationClasses.farmer = 20;
    store.replaceState(state);
    store.placeBlueprint(getBuildingDef('bld_farm')!, 3, 3, { width: 16, height: 16 });
    const beforeMove = store.getState().buildings[0]!;
    expect(store.relocateBuilding(0, 7, 7).ok).toBe(true);
    expect(store.removeBuilding(beforeMove)).toBe(false);
    const beforeReload = store.getState().buildings[0]!;
    store.replaceState(structuredClone(store.getState()));
    expect(store.removeBuilding(beforeReload)).toBe(false);
    const beforeWork = store.getState().buildings[0]!;
    expect(store.commitBlueprint(0).ok).toBe(true);
    expect(store.removeBuilding(beforeWork)).toBe(false);
    expect(store.removeBuilding(store.getState().buildings[0]!)).toBe(true);
  });

  it('undoes one actual stroke per town, restoring mixed roads and both stone balances once', () => {
    const store = storeAll();
    const cells = [1, 2, 3, 4].map(x => ({ x, y: 5 }));
    const local = town(store, 'mining_town').localStockpile;
    const capital = town(store, 'capital').localStockpile;
    const roads = () => cells.map(({ x, y }) => store.getWorldMap().getRoad(x, y));
    store.switchSettlement('mining_town');
    store.placeRoadBatch([cells[0]!], 1);
    store.placeRoadBatch([cells[1]!], 2);
    local.stone = 3.25;
    capital.stone = 2;
    expect(store.previewRoadBatch(cells, 2)).toEqual({
      ok: false, reason: 'insufficient_resources', changed: 3, stoneCost: 6, local: 3.25, treasury: 2, missing: .75,
    });
    capital.stone = 20;
    expect(store.previewRoadBatch([...cells, cells[3]!], 2)).toEqual({
      ok: true, changed: 3, stoneCost: 6, local: 3.25, treasury: 2.75, missing: 0,
    });
    expect(store.placeRoadBatch(cells, 2).ok).toBe(true);
    expect([local.stone, capital.stone]).toEqual([0, 17.25]);
    const after = store.getRoadNetwork();
    expect(store.placeRoadBatch(cells, 2)).toMatchObject({ changed: 0 });
    expect(store.placeRoadBatch([{ x: -1, y: 0 }], 0).ok).toBe(false);
    store.switchSettlement('capital');
    expect(store.undoRoadBatch()).toEqual({ ok: false, reason: 'expired' });
    store.placeRoadBatch(cells, 2);
    store.switchSettlement('mining_town');
    const changes = vi.fn();
    store.on(STATE_EVENTS.RESOURCES_CHANGED, changes);
    expect(store.undoRoadBatch()).toEqual({ ok: true, changed: 3, refunded: 6 });
    expect(store.getRoadNetwork()).not.toBe(after);
    expect(roads()).toEqual([1, 2, 0, 0]);
    expect(store.undoRoadBatch().ok).toBe(false);
    expect(changes).toHaveBeenCalledExactlyOnceWith({ deltas: { stone: 6 }, reason: 'road_undo' });
    expect([local.stone, capital.stone]).toEqual([3.25, 12]);
    store.switchSettlement('capital');
    expect(roads()).toEqual([2, 2, 2, 2]);
    expect(store.undoRoadBatch()).toEqual({ ok: true, changed: 4, refunded: 8 });
    expect(roads()).toEqual([0, 0, 0, 0]);
    expect([local.stone, capital.stone]).toEqual([3.25, 20]);
  });

  it('never partially undoes if either warehouse has refilled, and allows retry after freeing space', () => {
    const store = storeAll();
    const capital = town(store, 'capital').localStockpile;
    const local = town(store, 'mining_town').localStockpile;
    store.switchSettlement('mining_town');
    local.stone = 1;
    store.placeRoadBatch([{ x: 4, y: 4 }], 2);
    for (const inventory of [local, capital]) {
      const before = inventory.stone;
      inventory.stone = store.getResourceCap('stone');
      const balances = [local.stone, capital.stone];
      expect(store.undoRoadBatch()).toEqual({ ok: false, reason: 'storage' });
      expect([local.stone, capital.stone]).toEqual(balances);
      expect(store.getWorldMap().getRoad(4, 4)).toBe(2);
      inventory.stone = before;
    }
    expect(store.undoRoadBatch().ok).toBe(true);
    expect([local.stone, capital.stone]).toEqual([1, 100]);
  });

  it('rejects locked destinations and unlocks both suburbs on actual daily grade ascensions', () => {
    const store = new GameStore(new EventEmitter(), { mode: 'sandbox', grade: 1, gradeReached: 1,
      worldMap: map(), resources: { people: 200, gold: 1000, cloth: 100, rite: 30, grain: 1000 },
      buildings: [building('bld_ancestor_shrine'), { ...building('bld_palace'), position: { x: 8, y: 8 } }],
    });
    const unlocked = vi.fn();
    store.on(STATE_EVENTS.SETTLEMENT_UNLOCKED, unlocked);
    expect(store.switchSettlement('mining_town')).toBe(false);
    expect(store.switchSettlement('jiangnan_town')).toBe(false);
    store.tickDay();
    expect(store.getState().grade).toBe(2);
    expect(unlocked).toHaveBeenCalledWith({ id: 'mining_town' });
    expect(store.switchSettlement('mining_town')).toBe(true);
    expect(store.switchSettlement('jiangnan_town')).toBe(false);
    store.tickDay();
    expect(store.getState().grade).toBe(3);
    expect(unlocked).toHaveBeenCalledWith({ id: 'jiangnan_town' });
    expect(unlocked).toHaveBeenCalledTimes(2);
  });

  it('keeps roads, caches, buildings and local inventory attached to their own town', () => {
    const store = storeAll();
    store.switchSettlement('mining_town');
    const network = store.getRoadNetwork();
    expect(store.placeRoadBatch([{ x: 5, y: 5 }], 1).ok).toBe(true);
    const miningNetwork = store.getRoadNetwork();
    expect(miningNetwork).not.toBe(network);
    expect(store.getResources().wood).toBe(7);
    store.switchSettlement('jiangnan_town');
    expect(store.getWorldMap().getRoad(5, 5)).toBe(0);
    expect(store.getRoadNetwork()).not.toBe(miningNetwork);
    store.switchSettlement('capital');
    expect(store.getResources().wood).toBe(100);
    store.switchSettlement('mining_town');
    expect(store.getWorldMap().getRoad(5, 5)).toBe(1);
    expect(store.getRoadNetwork()).toBe(miningNetwork);
  });

  it('pays construction from local stock first then covers the shortage from treasury', () => {
    const store = storeAll();
    store.switchSettlement('mining_town');
    const def: BuildingDef = { id: 'test_local_cost', name: 'test', category: '民生', tier: 1,
      cost: { wood: 12 }, constructionTime: 2, output: [], upkeep: {}, size: { width: 1, height: 1 },
      assetKey: 'test', upgradeRequires: [], badgeRules: [], description: '', descPlain: '' };
    expect(store.placeBuilding(def, 2, 2, { width: 16, height: 16 }).ok).toBe(true);
    expect(store.getResources().wood).toBe(0);
    expect(store.getTreasuryResources().wood).toBe(95);
    expect(town(store, 'jiangnan_town').localStockpile.wood).toBe(7);
    expect(town(store, 'mining_town').buildings).toHaveLength(1);
    expect(town(store, 'capital').buildings).toHaveLength(0);
  });

  it('keeps a local-first farm payment and actual refund consistent across a JSON reload', () => {
    const store = storeAll();
    const snapshot = structuredClone(store.getState());
    snapshot.resources.people = snapshot.populationClasses.farmer = 20;
    store.replaceState(snapshot);
    store.switchSettlement('mining_town');
    const farm = getBuildingDef('bld_farm')!;
    expect(store.getConstructionSplit('wood', 20)).toEqual({ local: 7, treasury: 13, missing: 0 });
    expect(store.getConstructionSplit('wood', 120)).toEqual({ local: 7, treasury: 100, missing: 13 });
    expect(store.getConstructionSplit('people', 4)).toEqual({ local: 0, treasury: 0, missing: 0 });
    expect(store.placeBuilding(farm, 2, 2, { width: 16, height: 16 })).toEqual({ ok: true });
    expect(store.getResources().wood).toBe(0);
    expect(store.getTreasuryResources().wood).toBe(87);
    const seen = vi.fn();
    store.on(STATE_EVENTS.RESOURCES_CHANGED, payload => seen(payload, store.getResources().wood, store.getBuildings().length));
    const instance = store.getState().buildings[0]!;
    const removal = vi.fn();
    store.on(STATE_EVENTS.BUILDING_REMOVED, removal);
    expect(store.removeBuilding(instance)).toBe(true);
    expect(removal).toHaveBeenCalledWith({ instance, receipt: { id: 'mining_town', received: { wood: 10 }, overflow: {} } });
    expect(seen).toHaveBeenCalledWith({ reason: 'building_refund', deltas: { wood: 10 } }, 10, 0);
    expect(store.removeBuilding(instance)).toBe(false);
    expect(seen).toHaveBeenCalledOnce();
    store.replaceState(deserialize(JSON.parse(JSON.stringify(serialize(store.getState())))));
    expect(store.getActiveSettlementId()).toBe('mining_town');
    expect(store.getResources().wood).toBe(10);
    expect(store.getTreasuryResources().wood).toBe(87);
    expect(store.getTreasuryResources().people).toBe(20);
    expect(town(store, 'jiangnan_town').localStockpile.wood).toBe(7);
  });

  it('completes and settles both background towns with independent fractional carry', () => {
    const store = storeAll();
    for (const id of ['mining_town', 'jiangnan_town'] as const) {
      const target = town(store, id);
      target.buildings.push({ ...building('bld_farm', 'constructing'), constructionProgress: 99.99 });
      target.productionCarry.grain = id === 'mining_town' ? 0.3 : 0.7;
    }
    store.tickDay();
    for (const id of ['mining_town', 'jiangnan_town'] as const) {
      const target = town(store, id);
      expect(target.buildings[0]!.status).toBe('working');
      expect(target.localStockpile.grain).toBeGreaterThan(50);
      expect(Math.abs(target.productionCarry.grain ?? 0)).toBeLessThan(1);
    }
    expect(town(store, 'mining_town').productionCarry).not.toBe(town(store, 'jiangnan_town').productionCarry);
    expect(store.getActiveSettlementId()).toBe('capital');
    const next = (['mining_town', 'jiangnan_town'] as const).map(id => {
      store.switchSettlement(id);
      return { id, opening: store.getResources().grain ?? 0, forecast: store.getProductionForecast() };
    });
    store.switchSettlement('capital');
    store.tickDay();
    for (const { id, opening, forecast } of next) {
      expect(town(store, id).localStockpile.grain).toBe(opening + (forecast.deltas.grain ?? 0));
      expect(town(store, id).productionCarry).toEqual(forecast.fractionalCarry);
    }
  });

  it('produces the same national day result from every active view', () => {
    const stores = ['capital', 'mining_town', 'jiangnan_town'].map(id => {
      const store = storeAll();
      for (const target of store.getSettlements()) target.buildings.push(building('bld_farm'));
      store.switchSettlement(id as SettlementId);
      return store;
    });
    for (let day = 0; day < 4; day++) for (const store of stores) store.tickDay();
    const national = (store: GameStore) => ({ resources: store.getTreasuryResources(),
      population: store.getPopulationClasses(), grade: store.getState().grade,
      settlements: store.getSettlements().map(s => ({ id: s.id, stock: s.localStockpile,
        carry: s.productionCarry, buildings: s.buildings, roads: s.worldMap.roads })),
    });
    expect(national(stores[1]!)).toEqual(national(stores[0]!));
    expect(national(stores[2]!)).toEqual(national(stores[0]!));
  });
});
