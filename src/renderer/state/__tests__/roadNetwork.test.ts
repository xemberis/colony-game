import { describe, expect, it } from 'vitest';
import type { WorldMap } from '../../data/mapSchema';
import type { BuildingInstance } from '../../data/schema';
import { computeRoadNetwork, getSettlementAnchor } from '../roadNetwork';

function map(width = 80, height = 20): WorldMap {
  return { width, height, seed: 1, resourceNodes: [],
    tiles: Array.from({ length: width * height }, () => ({ terrain: 'plain', buildable: true })),
    roads: Array<number>(width * height).fill(0) };
}
function building(defId: string, x: number, y: number, status: BuildingInstance['status'] = 'working'): BuildingInstance {
  return { defId, position: { x, y }, status, tier: 1, constructionProgress: 100, modifiers: [] };
}
function road(world: WorldMap, x: number, y: number, kind = 1): void {
  world.roads![y * world.width + x] = kind;
}

describe('roadNetwork weighted logistics', () => {
  it('preserves old worlds with no roads, including absent road data', () => {
    const world = map(); delete world.roads;
    expect(computeRoadNetwork(world, [building('bld_farm', 2, 2)]).buildings[0])
      .toEqual({ distance: null, logisticsFactor: 1, roadStatus: 'unrestricted' });
  });

  it('uses full footprint edges, never diagonal corners or roads beneath buildings', () => {
    const world = map();
    const hub = building('bld_granary', 0, 0);
    road(world, 3, 2); road(world, 4, 2); road(world, 5, 2);
    const targets = [building('bld_farm', 5, 3), building('bld_farm', 6, 3), building('bld_farm', 4, 1)];
    const result = computeRoadNetwork(world, [hub, ...targets]);
    expect(result.buildings[1]!.distance).toBe(3);
    expect(result.buildings[2]!.roadStatus).toBe('disconnected');
    // The target also touches an edge road: ignore road tiles inside its footprint.
    expect(result.buildings[3]!.distance).toBe(1);
  });

  it('applies exact distance bands and story relief to remote and disconnected buildings', () => {
    const world = map();
    for (let x = 3; x <= 40; x++) road(world, x, 1);
    const bs = [building('bld_granary', 0, 0), ...[20, 21, 32, 33].map(x => building('bld_farm', x, 2)), building('bld_farm', 60, 10)];
    const rows = computeRoadNetwork(world, bs).buildings.slice(1);
    expect(rows.map(r => r.distance)).toEqual([18, 19, 30, 31, null]);
    expect(rows.map(r => r.logisticsFactor)).toEqual([1, .85, .85, .65, .65]);
    expect(computeRoadNetwork(world, bs, true).buildings.slice(-2).map(r => r.logisticsFactor)).toEqual([.8, .8]);
  });

  it('finds a cheaper longer stone route rather than breadth-first hop count', () => {
    const world = map();
    // Hub right edge to target left edge: 19 dirt tiles or a 21-tile stone detour.
    for (let x = 3; x <= 21; x++) road(world, x, 1);
    for (let x = 3; x <= 21; x++) road(world, x, 3, 2);
    road(world, 3, 2, 2); road(world, 21, 2, 2);
    const target = building('bld_farm', 22, 1);
    const result = computeRoadNetwork(world, [building('bld_market', 0, 0), target]);
    expect(result.buildings[1]!.distance).toBeLessThan(18);
    expect(result.buildings[1]!.logisticsFactor).toBe(1);
    expect(world.roads![3 * world.width + 10]).toBe(2);
  });

  it('takes the closest of multiple working hubs; paused hubs and disconnected islands cannot source routes', () => {
    const world = map();
    for (let x = 3; x <= 60; x++) road(world, x, 1);
    road(world, 70, 8);
    const bs = [building('bld_granary', 0, 0), building('bld_palace', 61, 0), building('bld_farm', 55, 2), building('bld_farm', 70, 9)];
    expect(computeRoadNetwork(world, bs).buildings[2]!.distance).toBe(5);
    bs[1]!.status = 'paused';
    const result = computeRoadNetwork(world, bs);
    expect(result.buildings[2]!.distance).toBe(53);
    expect(result.buildings[3]!.roadStatus).toBe('isolated');
    expect(result.distances[8 * world.width + 70]).toBe(Infinity);
  });

  it('uses settlement center until a working hub exists and recomputes after removal', () => {
    const world = map(20, 20);
    for (let x = 10; x <= 16; x++) road(world, x, 10);
    const farm = building('bld_farm', 16, 11);
    const hub = building('bld_granary', 0, 0, 'constructing');
    expect(computeRoadNetwork(world, [hub, farm]).buildings[1]!.roadStatus).toBe('near');
    hub.status = 'working';
    expect(computeRoadNetwork(world, [hub, farm]).buildings[1]!.roadStatus).toBe('isolated');
    expect(computeRoadNetwork(world, [farm]).buildings[0]!.roadStatus).toBe('near');
    road(world, 14, 10, 0);
    expect(computeRoadNetwork(world, [farm]).buildings[0]!.roadStatus).toBe('isolated');
  });

  it('uses a deterministic nearest buildable settlement anchor when center is impassable', () => {
    const world = map(20, 20);
    for (let y = 9; y <= 11; y++) for (let x = 9; x <= 11; x++) {
      world.tiles[y * world.width + x] = { terrain: 'mountain', buildable: false };
    }
    expect(getSettlementAnchor(world)).toEqual({ x: 10, y: 8 });
    road(world, 10, 8); road(world, 11, 8); road(world, 12, 8);
    expect(computeRoadNetwork(world, [building('bld_farm', 12, 6)]).buildings[0]!.roadStatus).toBe('near');
  });
});
