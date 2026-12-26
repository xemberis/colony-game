import { describe, expect, it, vi } from 'vitest';
import type Phaser from 'phaser';
import { WorldMapAccessor } from '../../state/worldMap';
import type { WorldMap } from '../../data/mapSchema';
import type { BuildingInstance } from '../../data/schema';
import { AmbientTrafficLayer, ambientRoutePosition, ambientRouteFacing, buildAmbientRoutes, findAmbientPath, AMBIENT_POOL_LIMIT } from '../AmbientTrafficLayer';

function world(): WorldMap {
  return { width: 20, height: 12, seed: 3, tiles: Array.from({ length: 240 }, () => ({ terrain: 'plain', buildable: true })), roads: Array(240).fill(0), resourceNodes: [] };
}
function building(defId: string, x: number, y: number): BuildingInstance {
  return { defId, position: { x, y }, status: 'working', tier: 1, modifiers: [], constructionProgress: 100 };
}
function graphics() {
  const g = { clear: vi.fn(), fillStyle: vi.fn(), fillRect: vi.fn(), fillCircle: vi.fn(), fillTriangle: vi.fn(), lineStyle: vi.fn(), lineBetween: vi.fn(), setPosition: vi.fn(), setAlpha: vi.fn(), setDepth: vi.fn(), setMask: vi.fn(), setVisible: vi.fn(), destroy: vi.fn() };
  for (const method of Object.values(g)) method.mockReturnValue(g);
  return g;
}
describe('ambient routes', () => {
  it('follows orthogonal roads and selects reachable rather than geometric nearest destinations', () => {
    const w = world();
    for (let x = 0; x < 12; x++) w.roads![2 * 20 + x] = 1;
    w.roads![4 * 20] = 1;
    const map = new WorldMapAccessor(w);
    const path = findAmbientPath(map, [{ x: 0, y: 2 }], [{ x: 0, y: 4 }, { x: 11, y: 2 }]);
    expect(path).toHaveLength(12);
    expect(path.at(-1)).toEqual({ x: 11, y: 2 });
    w.roads![2 * 20 + 5] = 0;
    expect(findAmbientPath(map, [{ x: 0, y: 2 }], [{ x: 11, y: 2 }])).toEqual([]);
  });
  it('routes working workshops and homes without mutating snapshots, respects hard capacity', () => {
    const w = world();
    for (let x = 0; x < 20; x++) w.roads![2 * 20 + x] = 1;
    const buildings = [building('bld_pottery_kiln', 0, 3), building('bld_house', 4, 3), building('bld_market', 12, 3)];
    const before = JSON.stringify({ w, buildings });
    const routes = buildAmbientRoutes(new WorldMapAccessor(w), buildings);
    expect(routes.map(r => r.kind)).toEqual(['cart', 'walker']);
    expect(JSON.stringify({ w, buildings })).toBe(before);
    const many = [...Array.from({ length: 100 }, () => buildings[0]!), buildings[2]!];
    expect(buildAmbientRoutes(new WorldMapAccessor(w), many).length).toBeGreaterThan(AMBIENT_POOL_LIMIT);
    const created: unknown[] = [];
    const scene = { add: { graphics: () => { const g = graphics(); created.push(g); return g; } } };
    const layer = new AmbientTrafficLayer(scene as unknown as Phaser.Scene, new WorldMapAccessor(w), (x, y) => ({ x, y }));
    layer.sync(many); layer.update(16, { x: 0, y: 0, w: 100, h: 100 }, 1, false);
    expect(created.length).toBe(AMBIENT_POOL_LIMIT);
    layer.destroy();
  });
  it('only creates boats on a connected river reaching distinct boundaries', () => {
    const w = world();
    for (let y = 0; y < 12; y++) w.tiles[y * 20 + 8] = { terrain: 'river', buildable: false };
    const map = new WorldMapAccessor(w);
    expect(buildAmbientRoutes(map, []).filter(r => r.kind === 'boat')).toHaveLength(4);
    w.tiles[6 * 20 + 8] = { terrain: 'plain', buildable: true };
    expect(buildAmbientRoutes(map, [])).toEqual([]);
  });
  it('interpolates continuous ping-pong return trips', () => {
    const points = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }];
    expect(ambientRoutePosition(points, .5)).toEqual({ x: .5, y: 0 });
    expect(ambientRoutePosition(points, 2.5)).toEqual({ x: 1, y: .5 });
    expect(ambientRoutePosition(points, 4)).toEqual(points[0]);
  });
  it('accepts diagonal river joins but never diagonal road shortcuts', () => {
    const w = world();
    for (let y = 0; y < 12; y++) { w.tiles[y * 20 + y] = { terrain: 'river', buildable: false }; w.roads![y * 20 + y] = 1; }
    const map = new WorldMapAccessor(w);
    expect(buildAmbientRoutes(map, []).filter(r => r.kind === 'boat')).toHaveLength(4);
    expect(findAmbientPath(map, [{ x: 0, y: 0 }], [{ x: 11, y: 11 }])).toEqual([]);
  });
  it('faces horizontally along the outward and return legs', () => {
    const east = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }];
    expect(ambientRouteFacing(east, .5)).toBe(1);
    expect(ambientRouteFacing(east, 2.5)).toBe(-1);
    const south = [{ x: 0, y: 0 }, { x: 0, y: 1 }];
    expect(ambientRouteFacing(south, .5)).toBe(-1);
    expect(ambientRouteFacing(south, 1.5)).toBe(1);
  });
});

describe('ambient presentation lifecycle', () => {
  function setup() {
    const w = world();
    for (let y = 0; y < 12; y++) w.tiles[y * 20 + 8] = { terrain: 'river', buildable: false };
    const created: ReturnType<typeof graphics>[] = [];
    const scene = { add: { graphics: vi.fn(() => { const g = graphics(); created.push(g); return g; }) } };
    const map = new WorldMapAccessor(w);
    const mask = {} as Phaser.Display.Masks.GeometryMask;
    const layer = new AmbientTrafficLayer(scene as unknown as Phaser.Scene, map, (x, y) => ({ x: x * 10, y: y * 10 }), mask);
    return { layer, map, scene, created, mask };
  }
  const view = { x: 0, y: 0, w: 500, h: 500 };
  it('defers expensive scans at far zoom, masks visible actors, freezes time while paused', () => {
    const { layer, map, created, mask } = setup();
    const scan = vi.spyOn(map, 'getTile');
    layer.sync([]);
    layer.update(16, view, .2, false);
    expect(scan).not.toHaveBeenCalled();
    layer.update(16, view, 1, false);
    expect(created).toHaveLength(4);
    expect(created[0]!.setMask).toHaveBeenCalledWith(mask);
    const lastPosition = created[0]!.setPosition.mock.lastCall;
    layer.update(200, view, 1, true);
    expect(created[0]!.setPosition.mock.lastCall).toEqual(lastPosition);
    layer.update(16, view, .275, true);
    expect(created[0]!.setAlpha).toHaveBeenLastCalledWith(expect.closeTo(.5));
    layer.destroy(); layer.destroy();
    expect(created[0]!.destroy).toHaveBeenCalledTimes(1);
    layer.update(200, view, 1, false);
    expect(created).toHaveLength(4);
  });
  it('culls before allocating and accepts headless scenes', () => {
    const { layer, created, map } = setup();
    layer.update(16, { x: 10000, y: 10000, w: 10, h: 10 }, 1, false);
    expect(created).toHaveLength(0);
    const headless = new AmbientTrafficLayer({} as Phaser.Scene, map, (x, y) => ({ x, y }));
    expect(() => { headless.sync([]); headless.update(16, view, 1, false); headless.destroy(); }).not.toThrow();
  });
  it('distributes initial boats and hides invalidated routes without scanning at far zoom', () => {
    const { layer, map, created } = setup();
    layer.update(0, view, 1, true);
    const initial = created.map(g => JSON.stringify(g.setPosition.mock.lastCall));
    expect(new Set(initial).size).toBe(4);
    layer.sync([]);
    for (const g of created) expect(g.setVisible).toHaveBeenLastCalledWith(false);
    const scan = vi.spyOn(map, 'getTile');
    layer.update(220, view, .3, false);
    expect(scan).not.toHaveBeenCalled();
    for (const g of created) expect(g.setVisible).toHaveBeenLastCalledWith(false);
    layer.destroy();
  });
});
