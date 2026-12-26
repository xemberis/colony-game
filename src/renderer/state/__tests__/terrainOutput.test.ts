import { describe, expect, it } from 'vitest';
import type { Terrain, WorldMap } from '../../data/mapSchema';
import { getBuildingDef } from '../../data/buildingRegistry';
import { computeTerrainOutputMul, meetsTerrainPlacement } from '../terrainOutput';
import { canPlace } from '../placementSystem';
import { WorldMapAccessor } from '../worldMap';
import { EventEmitter } from 'eventemitter3';
import { GameStore, type IEventEmitter } from '../gameStore';

function map(): WorldMap {
  return { width: 16, height: 16, seed: 0, resourceNodes: [],
    tiles: Array.from({ length: 256 }, () => ({ terrain: 'plain', buildable: true })) };
}
function tile(world: WorldMap, x: number, y: number, terrain: Terrain): void {
  world.tiles[y * world.width + x] = { terrain, buildable: terrain !== 'river' && terrain !== 'mountain' };
}
const def = (id: string) => getBuildingDef(id)!;

describe('terrain output', () => {
  it.each(['bld_farm', 'bld_hemp_field', 'bld_mulberry_grove'])('%s uses river distance from its full footprint', id => {
    const world = map();
    const building = def(id);
    const edge = 2 + building.size.width - 1;
    expect(computeTerrainOutputMul(building, 2, 2, world)).toBe(1);
    tile(world, edge + 3, 2, 'river');
    expect(computeTerrainOutputMul(building, 2, 2, world)).toBe(1.35);
    tile(world, edge + 3, 2, 'plain');
    tile(world, edge + 4, 2, 'river');
    expect(computeTerrainOutputMul(building, 2, 2, world)).toBe(1);
    tile(world, 2, 2, 'hills');
    expect(computeTerrainOutputMul(building, 2, 2, world)).toBe(.75);
    tile(world, 2, 2, 'forest');
    expect(computeTerrainOutputMul(building, 2, 2, world)).toBe(.75);
    tile(world, edge + 3, 2, 'river');
    expect(computeTerrainOutputMul(building, 2, 2, world)).toBe(1.35);
  });

  it.each([
    ['bld_woodcutter', 'forest', 'forest_node', .7],
    ['bld_quarry', 'hills', 'stone_node', .75],
  ] as const)('%s rewards terrain or a live neighboring resource node', (id, terrain, kind, penalty) => {
    const world = map();
    const building = def(id);
    expect(computeTerrainOutputMul(building, 2, 2, world)).toBe(penalty);
    tile(world, 2, 2, terrain);
    expect(computeTerrainOutputMul(building, 2, 2, world)).toBe(1.4);
    tile(world, 2, 2, 'plain');
    world.resourceNodes.push({ kind, position: { x: 2 + building.size.width, y: 2 }, remaining: 100 });
    expect(computeTerrainOutputMul(building, 2, 2, world)).toBe(1.4);
    world.resourceNodes[0]!.remaining = 0;
    expect(computeTerrainOutputMul(building, 2, 2, world)).toBe(penalty);
  });

  it('leaves unrelated output unchanged and does not mutate maps', () => {
    const world = map();
    const before = structuredClone(world);
    expect(computeTerrainOutputMul(def('bld_market'), 2, 2, new WorldMapAccessor(world))).toBe(1);
    expect(world).toEqual(before);
  });
});

describe('terrain placement constraints', () => {
  it('checks the site again when upgrading a woodcutter to a water mill before charging resources', () => {
    const world = map();
    const makeStore = () => new GameStore(new EventEmitter() as unknown as IEventEmitter, {
      worldMap: world, resources: { wood: 200, stone: 200, people: 30 },
      policies: [{ id: 'pol_water_works', adopted: true }],
      buildings: [{ defId: 'bld_woodcutter', position: { x: 2, y: 2 }, tier: 1,
        status: 'working', constructionProgress: 100, modifiers: [] }],
    });
    const dry = makeStore();
    const before = dry.getResources().wood;
    expect(dry.upgradeBuilding(2, 2)).toEqual({ ok: false, reason: 'unbuildable_terrain' });
    expect(dry.getResources().wood).toBe(before);
    expect(dry.getBuildings()[0]!.status).toBe('working');
    tile(world, 4, 2, 'river');
    expect(makeStore().upgradeBuilding(2, 2)).toEqual({ ok: true });
  });

  it('requires a water mill to touch a river by Manhattan distance', () => {
    const world = map();
    const mill = def('bld_water_mill');
    const edge = 2 + mill.size.width - 1;
    expect(meetsTerrainPlacement(mill, 2, 2, world)).toBe(false);
    tile(world, edge + 1, 1, 'river');
    expect(meetsTerrainPlacement(mill, 2, 2, world)).toBe(false);
    tile(world, edge + 1, 2, 'river');
    expect(meetsTerrainPlacement(mill, 2, 2, world)).toBe(true);
    expect(canPlace({ wood: 10000, stone: 10000 }, [], mill, 2, 2, world, new WorldMapAccessor(world))).toEqual({ ok: true });
    tile(world, edge + 1, 2, 'plain');
    expect(canPlace({}, [], mill, 2, 2, world, new WorldMapAccessor(world))).toEqual({ ok: false, reason: 'unbuildable_terrain' });
  });

  it('allows tin on hills or within two tiles of stone, but not exhausted or distant nodes', () => {
    const world = map();
    const mine = def('bld_tin_mine');
    expect(meetsTerrainPlacement(mine, 2, 2, world)).toBe(false);
    tile(world, 2, 2, 'hills');
    expect(meetsTerrainPlacement(mine, 2, 2, world)).toBe(true);
    tile(world, 2, 2, 'plain');
    const node = { kind: 'stone_node' as const, position: { x: 2 + mine.size.width + 1, y: 2 }, remaining: 50 };
    world.resourceNodes.push(node);
    expect(meetsTerrainPlacement(mine, 2, 2, world)).toBe(true);
    node.position.x++;
    expect(meetsTerrainPlacement(mine, 2, 2, world)).toBe(false);
    node.position.x--;
    node.remaining = 0;
    expect(meetsTerrainPlacement(mine, 2, 2, world)).toBe(false);
  });
});
