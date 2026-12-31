import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore } from '../gameStore';
import { serialize, deserialize } from '../saveLoad';
import { BUILDINGS } from '../../data/buildings';
import { generateMap } from '../mapGen';
import type { SettlementState } from '../../data/settlements';

function state() { return new GameStore(new EventEmitter()).getState(); }

describe('v12 settlements saves', () => {
  it('migrates a v11 map, buildings and fractional production to capital', () => {
    const blob = serialize(state());
    blob.schemaVersion = 11;
    delete blob.state.settlements;
    delete blob.state.activeSettlementId;
    blob.state.productionCarry = { grain: -0.75 };
    const loaded = deserialize(JSON.parse(JSON.stringify(blob)));
    expect(loaded.activeSettlementId).toBe('capital');
    expect(loaded.settlements).toHaveLength(1);
    expect(loaded.settlements![0]!.worldMap).toEqual(loaded.worldMap);
    expect(loaded.settlements![0]!.productionCarry).toEqual({ grain: -0.75 });
    expect(loaded.settlements![0]!.localStockpile).toBe(loaded.resources);
  });

  it('round trips three maps with independent roads and stockpiles', () => {
    const original = state();
    const settlements: SettlementState[] = [
      ['capital', 'heartland'], ['mining_town', 'mining'], ['jiangnan_town', 'jiangnan'],
    ].map(([id, biome], index) => {
      const worldMap = generateMap({ width: 16, height: 16, seed: 100 + index });
      worldMap.roads = new Array(256).fill(0);

      worldMap.tiles = worldMap.tiles.map(() => ({ terrain: 'plain', buildable: true }));
      worldMap.resourceNodes = [];
      return { id: id as SettlementState['id'], biome: biome as SettlementState['biome'],
        name: id!, unlocked: true, worldMap, buildings: [], localStockpile: { grain: index * 10 },
        productionCarry: { grain: index / 10 }, populationCarry: index / 10 };
    });
    const active = settlements[0]!;
    const store = new GameStore(new EventEmitter(), { ...original, settlements, activeSettlementId: active.id,
      worldMap: active.worldMap, buildings: active.buildings,
      productionCarry: active.productionCarry, populationCarry: 0, grade: 3, gradeReached: 3 });
    store.addResource('stone', 10);
    for (const [index, settlement] of settlements.entries()) {
      expect(store.switchSettlement(settlement.id)).toBe(true);
      expect(store.placeRoadBatch([{ x: index, y: 0 }], index === 1 ? 2 : 1).ok).toBe(true);
      const def = BUILDINGS.find(b => b.id === ['bld_farm', 'bld_well', 'bld_house'][index])!;
      expect(store.placeBuilding({ ...def, cost: {} }, 4, 4, { width: 16, height: 16 }).ok).toBe(true);
    }
    expect(store.switchSettlement('mining_town')).toBe(true);
    const blob = serialize(store.getState());
    expect(blob.state.settlements?.every(s => s.worldMap.roadsRle)).toBe(true);
    const loaded = deserialize(JSON.parse(JSON.stringify(blob)));
    expect(loaded.settlements?.slice(1)).toEqual(settlements.slice(1));
    expect(loaded.settlements![0]!.localStockpile).toBe(loaded.resources);
    expect(loaded.activeSettlementId).toBe('mining_town');
    expect(loaded.worldMap).toBe(loaded.settlements![1]!.worldMap);
    expect(loaded.buildings).toBe(loaded.settlements![1]!.buildings);
    for (const version of [12, 13]) {
      const incomplete = JSON.parse(JSON.stringify(blob));
      incomplete.schemaVersion = version;
      delete incomplete.state.resources;
      delete incomplete.state.buildings;
      incomplete.state.worldMap = null;
      if (version === 12) delete incomplete.state.tradeRoutes;
      const repaired = deserialize(incomplete);
      expect(repaired).toEqual(loaded);
      expect(repaired.resources).toBe(repaired.settlements[0]!.localStockpile);
      expect(repaired.buildings).toBe(repaired.settlements[1]!.buildings);
      expect(repaired.worldMap).toBe(repaired.settlements[1]!.worldMap);
      expect(deserialize(JSON.parse(JSON.stringify(serialize(repaired))))).toEqual(loaded);
    }
    const restored = new GameStore(new EventEmitter(), loaded);
    for (const [index, settlement] of settlements.entries()) {
      expect(restored.switchSettlement(settlement.id)).toBe(true);
      expect(restored.getState().buildings[0]!.defId).toBe(['bld_farm', 'bld_well', 'bld_house'][index]);
      expect(restored.getState().worldMap.roads?.[index]).toBe(index === 1 ? 2 : 1);
    }
  });

  it('never guesses which town a surviving active map belongs to or suppresses invalid copies', () => {
    const original = new GameStore(new EventEmitter(), { grade: 2 });
    original.switchSettlement('mining_town');
    const source = JSON.stringify(serialize(original.getState()));
    for (const missing of ['activeSettlementId', 'settlements']) {
      const blob = JSON.parse(source);
      delete blob.state[missing];
      expect(() => deserialize(blob)).toThrow(/activeSettlementId/);
    }
    const malformed = JSON.parse(source);
    malformed.state.buildings = null;
    expect(() => deserialize(malformed)).toThrow(/buildings/);
    const noMap = JSON.parse(source);
    delete noMap.state.worldMap;
    delete noMap.state.settlements[1].worldMap;
    expect(() => deserialize(noMap)).toThrow(/worldMap/);
    const damagedTreasury = JSON.parse(source);
    delete damagedTreasury.state.resources;
    damagedTreasury.state.settlements[0].localStockpile.grain = -1;
    expect(() => deserialize(damagedTreasury)).toThrow(/stockpile/);
  });

  it('rejects corrupted roads in an inactive settlement', () => {
    const blob = serialize(state());
    const inactive = structuredClone(blob.state.settlements![0]!);
    inactive.id = 'mining_town';
    inactive.biome = 'mining';
    inactive.worldMap.roadsRle = [[9, 256]];
    blob.state.settlements!.push(inactive);
    expect(() => deserialize(blob)).toThrow(/roadsRle/);
  });

  it('captureSaveJson stays byte-identical to uncached serialize across empty roads, placed roads, and replaceState', () => {
    const store = new GameStore(new EventEmitter(), state());
    const now = 1_800_000_000_000;
    const expected1 = JSON.stringify(serialize({ ...store.getState(), lastSeenTimestamp: now }, now));
    expect(store.captureSaveJson(now)).toBe(expected1);
    expect(store.captureSaveJson(now)).toBe(expected1);

    // Place a road and verify cache + RLE still match uncached serialize byte-for-byte
    store.placeRoadBatch([{ x: 1, y: 1 }], 1);
    const expected2 = JSON.stringify(serialize({ ...store.getState(), lastSeenTimestamp: now + 1 }, now + 1));
    expect(store.captureSaveJson(now + 1)).toBe(expected2);

    // Replace state with a fresh map and verify cache invalidates cleanly
    const fresh = structuredClone(state());
    fresh.worldMap.seed = 9999;
    store.replaceState(fresh);
    const expected3 = JSON.stringify(serialize({ ...store.getState(), lastSeenTimestamp: now + 2 }, now + 2));
    expect(store.captureSaveJson(now + 2)).toBe(expected3);
  });
});
