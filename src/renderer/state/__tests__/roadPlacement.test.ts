import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore, STATE_EVENTS } from '../gameStore';
import { getBuildingDef } from '../../data/buildingRegistry';
import type { BuildingInstance } from '../../data/schema';

function storeWithFarm(stone = 100) {
  const width = 32, height = 12;
  const buildings: BuildingInstance[] = [
    { defId: 'bld_farm', position: { x: 1, y: 1 }, status: 'working', tier: 1,
      constructionProgress: 100, modifiers: [] },
  ];
  return new GameStore(new EventEmitter(), {
    buildings, mode: 'sandbox', resources: { stone, wood: 100, people: 15 },
    worldMap: { width, height, resourceNodes: [], seed: 3,
      tiles: Array.from({ length: width * height }, () => ({ terrain: 'plain', buildable: true })) },
  });
}

describe('GameStore road batches', () => {
  const cell = { x: 1, y: 3 };
  it('keeps over-cap stone intact, never refunds erasure, blocks an erase undo through a new blueprint', () => {
    const store = storeWithFarm(11000);
    const cells = [cell, { x: 5, y: 3 }];
    store.placeRoadBatch(cells, 2);
    expect(store.getResources().stone).toBe(10996);
    expect(store.undoRoadBatch().ok).toBe(true);
    expect(store.getResources().stone).toBe(11000);
    store.placeRoadBatch(cells, 2);
    store.placeRoadBatch(cells, 0);
    expect(store.undoRoadBatch()).toEqual({ ok: true, changed: 2, refunded: 0 });
    expect(store.getResources().stone).toBe(10996);
    store.placeRoadBatch(cells, 0);
    expect(store.placeBlueprint(getBuildingDef('bld_farm')!, 5, 3, store.getWorldMap().getDimensions()).ok).toBe(true);
    expect(store.undoRoadBatch()).toEqual({ ok: false, reason: 'blocked' });
    expect(store.getWorldMap().getRoad(1, 3)).toBe(0);
    expect(store.getWorldMap().getRoad(5, 3)).toBe(0);
  });

  it('expires across day settlement and same-day save replacement', () => {
    const store = storeWithFarm();
    store.placeRoadBatch([cell], 1);
    expect(store.getRoadUndo()).toMatchObject({ changed: 1, type: 1 });
    store.tickDay();
    expect(store.getRoadUndo()).toBeNull();
    expect(store.undoRoadBatch().ok).toBe(false);
    store.placeRoadBatch([cell], 2);
    store.replaceState(structuredClone(store.getState()));
    expect(store.getRoadUndo()).toBeNull();
    expect(store.undoRoadBatch().ok).toBe(false);
    expect(store.getWorldMap().getRoad(1, 3)).toBe(2);
  });
  it('previews without mutation, upgrades once, preserves stone under a dirt stroke and erases for free', () => {
    const store = storeWithFarm(2);
    const roadChanged = vi.fn(), charged = vi.fn();
    store.on(STATE_EVENTS.ROAD_CHANGED, roadChanged);
    store.on(STATE_EVENTS.RESOURCES_CHANGED, charged);
    expect(store.previewRoadBatch([cell], 1)).toMatchObject({ ok: true, changed: 1, stoneCost: 0 });
    expect(store.getWorldMap().getRoad(1, 3)).toBe(0);
    store.placeRoadBatch([cell], 1);
    expect(store.placeRoadBatch([cell, cell], 2)).toEqual({ ok: true, changed: 1, stoneCost: 2 });
    expect(store.placeRoadBatch([cell], 2)).toMatchObject({ changed: 0, stoneCost: 0 });
    store.placeRoadBatch([cell], 1);
    expect(store.getWorldMap().getRoad(1, 3)).toBe(2);
    expect(roadChanged).toHaveBeenCalledTimes(2);
    expect(charged).toHaveBeenCalledTimes(1);
    expect(store.getResources().stone).toBe(0);
    store.placeRoadBatch([cell], 0);
    expect(store.getWorldMap().getRoad(1, 3)).toBe(0);
    expect(roadChanged).toHaveBeenCalledTimes(3);
    expect(charged).toHaveBeenCalledTimes(1);
  });

  it('rejects a whole batch on a footprint, illegal tile or insufficient stone', () => {
    const store = storeWithFarm(2);
    const state = structuredClone(store.getState());
    state.worldMap.tiles[0]!.buildable = false;
    store.replaceState(state);
    const cached = store.getRoadNetwork();
    for (const [end, reason] of [
      [{ x: 1, y: 1 }, 'overlap'], [{ x: 0, y: 0 }, 'unbuildable_terrain'],
      [{ x: -1, y: 3 }, 'out_of_bounds'], [{ x: 2, y: 3 }, 'insufficient_resources'],
    ] as const) {
      expect(store.placeRoadBatch([cell, end], 2)).toEqual({ ok: false, reason });
    }
    expect(store.getRoadNetwork()).toBe(cached);
    expect(store.getResources().stone).toBe(2);
    expect(store.getWorldMap().getRoad(1, 3)).toBe(0);
  });

  it('reuses the network across ticks and refreshes forecasts after hub construction, relocation, demolition and reload', () => {
    const store = storeWithFarm();
    const bounds = store.getWorldMap().getDimensions();
    const path = Array.from({ length: 8 }, (_, x) => ({ x: x + 1, y: 3 }));
    const forecast = () => store.getProductionForecast().buildingDetails[0]!;
    const baseGrain = forecast().actualOutput.grain!;
    store.placeRoadBatch(path, 1);
    expect(forecast().logisticsFactor).toBe(.65);
    expect(forecast().actualOutput.grain).toBeCloseTo(baseGrain * .65);
    const cached = store.getRoadNetwork();
    store.tickDay();
    expect(store.getRoadNetwork()).toBe(cached);
    const hub = getBuildingDef('bld_granary')!;
    expect(store.placeBuilding(hub, 8, 0, bounds)).toEqual({ ok: true });
    expect(store.getRoadNetwork()).not.toBe(cached);
    expect(forecast().logisticsFactor).toBe(.65);
    store.tickDay(); store.tickDay();
    expect(forecast().roadStatus).toBe('near');
    const nearOutput = forecast().actualOutput.grain!;
    const beforeMove = structuredClone(store.getState());
    expect(store.relocateBuilding(1, 20, 0)).toEqual({ ok: true });
    expect(forecast().actualOutput.grain).toBeCloseTo(nearOutput * .65);
    store.replaceState(beforeMove);
    expect(forecast().logisticsFactor).toBe(1);
    expect(store.removeBuilding(store.getBuildings()[1]!)).toBe(true);
    expect(forecast().logisticsFactor).toBe(.65);
  });
});
