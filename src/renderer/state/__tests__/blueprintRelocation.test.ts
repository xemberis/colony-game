import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore, STATE_EVENTS, type GameState, type IEventEmitter } from '../gameStore';
import { getBuildingDef } from '../../data/buildingRegistry';
import type { BuildingInstance } from '../../data/schema';
import type { WorldMap } from '../../data/mapSchema';
import { relocationCost } from '../domains/constructionDomain';

const bounds = { width: 20, height: 20 };
const def = (id: string) => getBuildingDef(id)!;
const instance = (id: string, x = 0, status: BuildingInstance['status'] = 'working'): BuildingInstance => ({
  defId: id, position: { x, y: 0 }, status, tier: 1, constructionProgress: status === 'blueprint' ? 0 : 100, modifiers: [],
});
function makeStore(overrides: Partial<GameState> = {}) {
  const worldMap: WorldMap = { ...bounds, seed: 0, resourceNodes: [],
    tiles: Array.from({ length: 400 }, () => ({ terrain: 'plain', buildable: true })) };
  return new GameStore(new EventEmitter() as unknown as IEventEmitter, {
    worldMap, resources: { wood: 100, stone: 100 },
    populationClasses: { farmer: 20, worker: 0, soldier: 0, scholar: 0 }, ...overrides,
  });
}

describe('blueprint operations', () => {
  it('keeps a working furnace’s last output through unrelated blueprints but does not assign it to a replacement', () => {
    const store = makeStore({
      buildings: [instance('bld_farm'), instance('bld_smithy', 3)],
      resources: { tin: 10, people: 40, grain: 100, gold: 300, wood: 300 },
      populationClasses: { farmer: 30, worker: 10, soldier: 0, scholar: 0 },
    });
    store.tickDay();
    store.setPaused(true);
    const furnace = store.getLastTownProduction()?.buildingDetails[1];
    expect(furnace?.actualOutput.bronze).toBeGreaterThan(0);
    expect(store.placeBlueprint(def('bld_farm'), 7, 0, bounds)).toEqual({ ok: true });
    expect(store.getLastTownProduction()?.buildingDetails[1]).toBe(furnace);
    expect(store.getLastTownProduction()?.buildingDetails[2]).toBeUndefined();

    expect(store.removeBuilding(store.getBuildings()[0]!)).toBe(true);
    expect(store.getLastTownProduction()?.buildingDetails[0]).toEqual({ ...furnace, buildingIndex: 0 });
    expect(store.removeBuilding(store.getBuildings()[0]!)).toBe(true);
    expect(store.placeBlueprint(def('bld_smithy'), 3, 0, bounds)).toEqual({ ok: true });
    expect(store.getLastTownProduction()?.buildingDetails.every(detail => !detail.actualOutput.bronze)).toBe(true);
  });

  it('reserves space with no money or labor, and removal refunds nothing', () => {
    const store = makeStore({ resources: {} });
    const resourceEvent = vi.fn();
    store.on(STATE_EVENTS.RESOURCES_CHANGED, resourceEvent);
    expect(store.placeBlueprint(def('bld_farm'), 0, 0, bounds)).toEqual({ ok: true });
    expect(store.getState().buildings[0]?.status).toBe('blueprint');
    expect(store.placeBuilding(def('bld_farm'), 0, 0, bounds)).toEqual({ ok: false, reason: 'overlap' });
    expect(store.removeBuilding(store.getState().buildings[0]!)).toBe(true);
    expect(store.getState().resources.wood ?? 0).toBe(0);
    expect(resourceEvent).not.toHaveBeenCalled();
  });

  it('revalidates unlock and current materials without mutating failed blueprints', () => {
    const store = makeStore({ resources: {} });
    store.placeBlueprint(def('bld_market'), 0, 0, bounds);
    expect(store.commitBlueprint(0)).toEqual({ ok: false, reason: 'locked' });
    store.placeBlueprint(def('bld_farm'), 5, 0, bounds);
    const before = store.getState();
    expect(store.commitBlueprint(1)).toEqual({ ok: false, reason: 'insufficient_resources' });
    expect(store.getState()).toEqual(before);
  });

  it('checks current labor and preserves a failed blueprint', () => {
    const store = makeStore({ populationClasses: { farmer: 0, worker: 0, soldier: 0, scholar: 0 } });
    store.placeBlueprint(def('bld_farm'), 0, 0, bounds);
    expect(store.commitBlueprint(0)).toEqual({ ok: false, reason: 'insufficient_labor' });
    expect(store.getState().resources.wood).toBe(100);
  });

  it('commits in placement order, continues after a failure, and charges once', () => {
    const store = makeStore({ resources: { wood: 30 } });
    store.placeBlueprint(def('bld_farm'), 0, 0, bounds);
    store.placeBlueprint(def('bld_farm'), 3, 0, bounds);
    store.placeBlueprint(def('bld_well'), 6, 0, bounds);
    const before = store.getState();
    const clone = vi.spyOn(store, 'getState');
    expect(store.previewBlueprintBatch()).toEqual({
      committed: 2, skipped: 1, locked: 0, invalid: 0, labor: 4, local: {}, treasury: { wood: 30 },
      shortfall: { name: '农田', materials: { wood: 20 }, labor: 0 },
    });
    expect(clone).not.toHaveBeenCalled();
    expect(store.getState()).toEqual(before);
    const events: string[] = [];
    store.on(STATE_EVENTS.RESOURCES_CHANGED, () => events.push('paid'));
    store.on(STATE_EVENTS.BUILDING_PLACED, () => events.push(`placed-${store.committingBlueprints}`));
    store.on(STATE_EVENTS.BLUEPRINT_BATCH_FINISHED, () => events.push(`finished-${store.committingBlueprints}`));
    const summary = store.commitAllBlueprints();
    expect(events).toEqual(['paid', 'placed-true', 'paid', 'placed-true', 'finished-false']);
    expect(summary.committed).toBe(2);
    expect(summary.skipped).toBe(1);
    expect(summary.results.map(r => r.index)).toEqual([0, 1, 2]);
    expect(store.getState().buildings.map(b => b.status)).toEqual(['constructing', 'blueprint', 'constructing']);
    expect(store.getState().resources.wood).toBe(0);
    expect(store.commitBlueprint(0)).toEqual({ ok: false, reason: 'not_blueprint' });
  });

  it('diagnoses simultaneous labor and material deficits without charging blocked blueprints', () => {
    const store = makeStore({ resources: { wood: 35.5, people: 6 }, buildings: [instance('bld_tin_mine', 0, 'blueprint')],
      populationClasses: { farmer: 6, worker: 0, soldier: 0, scholar: 0 } });
    for (const [i, id] of ['bld_market', 'bld_farm', 'bld_farm'].entries()) {
      expect(store.placeBlueprint(def(id), 4 + i * 4, 0, bounds)).toEqual({ ok: true });
    }
    expect(store.previewBlueprintBatch()).toMatchObject({
      committed: 1, skipped: 3, locked: 1, invalid: 1, labor: 4, treasury: { wood: 20 },
      shortfall: { name: '农田', materials: { wood: 4.5 }, labor: 2 },
    });
    expect(store.commitAllBlueprints()).toMatchObject({ committed: 1, skipped: 3 });
    expect(store.getResources().wood).toBe(15.5);
  });

  it('releases the render batch even if a synchronous observer fails', () => {
    const store = makeStore();
    const flush = vi.fn();
    store.placeBlueprint(def('bld_farm'), 0, 0, bounds);
    store.on(STATE_EVENTS.BLUEPRINT_BATCH_FINISHED, flush);
    store.on(STATE_EVENTS.BUILDING_PLACED, () => { throw Error('listener'); });
    expect(() => store.commitAllBlueprints()).toThrow('listener');
    expect(store.committingBlueprints).toBe(false);
    expect(flush).toHaveBeenCalledOnce();
  });

  it('finishes construction mutation before synchronous resource observers run', () => {
    const store = makeStore();
    store.placeBlueprint(def('bld_farm'), 0, 0, bounds);
    store.on(STATE_EVENTS.RESOURCES_CHANGED, () => {
      expect(store.getState().buildings[0]?.status).toBe('constructing');
      expect(store.getState().resources.wood).toBe(80);
    });
    expect(store.commitBlueprint(0)).toEqual({ ok: true });
  });

  it('revalidates terrain at commit and prevents upgrades from absorbing blueprints', () => {
    const store = makeStore({ buildings: [instance('bld_well')] });
    store.placeBlueprint(def('bld_farm'), 2, 0, bounds);
    expect(store.upgradeBuilding(0, 0)).toEqual({ ok: false, reason: 'overlap' });
    const invalid = makeStore({ buildings: [instance('bld_tin_mine', 0, 'blueprint')] });
    expect(invalid.commitBlueprint(0)).toEqual({ ok: false, reason: 'unbuildable_terrain' });
  });
});

describe('relocation operations', () => {
  it('accepts an unchanged legal position without payment or events', () => {
    const store = makeStore({ mode: 'story', currentDay: 51, resources: {}, buildings: [instance('bld_house')] });
    const moved = vi.fn();
    const charged = vi.fn();
    store.on(STATE_EVENTS.BUILDING_RELOCATED, moved);
    store.on(STATE_EVENTS.RESOURCES_CHANGED, charged);
    const before = store.getState();
    expect(store.canRelocateBuilding(0, 0, 0)).toEqual({ ok: true });
    expect(store.relocateBuilding(0, 0, 0)).toEqual({ ok: true });
    expect(store.getState()).toEqual(before);
    expect(moved).not.toHaveBeenCalled();
    expect(charged).not.toHaveBeenCalled();
  });
  it('rounds each original nonpopulation cost up; exempts sandbox, blueprints, and day 50', () => {
    const cost = { wood: 15, stone: 5, people: 99 };
    expect(relocationCost(cost, 'working', 'story', 51)).toEqual({ wood: 3, stone: 1 });
    expect(relocationCost(cost, 'working', 'story', 50)).toEqual({});
    expect(relocationCost(cost, 'working', 'sandbox', 100)).toEqual({});
    expect(relocationCost(cost, 'blueprint', 'story', 100)).toEqual({});
  });

  it('validates without mutation, ignores itself, then charges and emits complete coordinates', () => {
    const store = makeStore({ mode: 'story', currentDay: 51, buildings: [instance('bld_house')] });
    const before = store.getState();
    expect(store.canRelocateBuilding(0, 1, 0)).toEqual({ ok: true });
    expect(store.getState()).toEqual(before);
    const moved = vi.fn();
    store.on(STATE_EVENTS.BUILDING_RELOCATED, moved);
    store.on(STATE_EVENTS.RESOURCES_CHANGED, () => expect(store.getState().buildings[0]?.position).toEqual({ x: 1, y: 0 }));
    expect(store.relocateBuilding(0, 1, 0)).toEqual({ ok: true });
    expect(store.getState().resources).toMatchObject({ wood: 97, stone: 99 });
    expect(moved).toHaveBeenCalledWith(expect.objectContaining({ from: { x: 0, y: 0 }, to: { x: 1, y: 0 } }));
  });

  it('rejects bounds, blocked tiles, occupied footprints and illegal statuses without spending', () => {
    const store = makeStore({ buildings: [instance('bld_house'), instance('bld_farm', 4, 'blueprint'), instance('bld_farm', 8, 'constructing')] });
    const before = store.getState();
    expect(store.relocateBuilding(0, 4, 0)).toEqual({ ok: false, reason: 'overlap' });
    expect(store.relocateBuilding(0, 19, 0)).toEqual({ ok: false, reason: 'out_of_bounds' });
    expect(store.relocateBuilding(0, 10, 0, { width: 10, height: 10 })).toEqual({ ok: false, reason: 'out_of_bounds' });
    expect(store.relocateBuilding(2, 12, 0)).toEqual({ ok: false, reason: 'invalid_status' });
    expect(store.getState()).toEqual(before);
    const blockedMap = structuredClone(before.worldMap);
    blockedMap.tiles[12]!.buildable = false;
    const blocked = makeStore({ worldMap: blockedMap, buildings: [instance('bld_house')] });
    expect(blocked.relocateBuilding(0, 12, 0)).toEqual({ ok: false, reason: 'unbuildable_terrain' });
  });

  it('checks hard terrain restrictions and the reserved target of an ongoing upgrade', () => {
    const upgrading = { ...instance('bld_well'), status: 'constructing' as const, upgradingTo: 'bld_market' };
    const store = makeStore({ buildings: [upgrading, instance('bld_farm', 5, 'blueprint'), instance('bld_water_mill', 10)] });
    expect(store.placeBlueprint(def('bld_farm'), 2, 0, bounds)).toEqual({ ok: false, reason: 'overlap' });
    expect(store.relocateBuilding(1, 2, 0)).toEqual({ ok: false, reason: 'overlap' });
    expect(store.relocateBuilding(2, 10, 5)).toEqual({ ok: false, reason: 'unbuildable_terrain' });
  });

  it('refuses unaffordable paid moves but permits free blueprint and sandbox moves', () => {
    const store = makeStore({ mode: 'story', currentDay: 51, resources: {}, buildings: [instance('bld_house'), instance('bld_farm', 4, 'blueprint')] });
    expect(store.relocateBuilding(0, 0, 3)).toEqual({ ok: false, reason: 'insufficient_resources' });
    expect(store.relocateBuilding(1, 4, 3)).toEqual({ ok: true });
    store.setMode('sandbox');
    expect(store.relocateBuilding(0, 0, 3)).toEqual({ ok: true });
  });
});
