import type Phaser from 'phaser';
import type { WorldMapAccessor } from '../state/worldMap';
import type { BuildingInstance } from '../data/schema';
import { getBuildingDef } from '../data/buildingRegistry';
import { isHousing } from '../state/housingEvolution';
import { COLORS } from '../../shared/palette';
import type { Rect } from './cameraMath';
import { gridCenterToIso } from './iso';

export interface TrafficPoint { x: number; y: number; }
export interface AmbientRoute { kind: 'cart' | 'walker' | 'boat'; points: TrafficPoint[]; }
export const AMBIENT_POOL_LIMIT = 60;
const neighbors = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;
const waterNeighbors = [...neighbors, [1, 1], [-1, 1], [1, -1], [-1, -1]] as const;

/** Multi-source BFS over actual cells; deterministic nearest reachable target. */
export function findAmbientPath(map: WorldMapAccessor, starts: readonly TrafficPoint[], targets: readonly TrafficPoint[], water = false): TrafficPoint[] {
  const { width, height } = map.getDimensions();
  const valid = (p: TrafficPoint): boolean => map.inBounds(p.x, p.y) && (water ? map.getTile(p.x, p.y)?.terrain === 'river' : map.getRoad(p.x, p.y) !== 0);
  const key = (p: TrafficPoint): number => p.y * width + p.x;
  const goals = new Set(targets.filter(valid).map(key));
  if (!goals.size) return [];
  const parents = new Int32Array(width * height).fill(-2);
  const queue: number[] = [];
  for (const p of starts) if (valid(p) && parents[key(p)] === -2) { parents[key(p)] = -1; queue.push(key(p)); }
  for (let head = 0; head < queue.length; head++) {
    const cell = queue[head]!;
    if (goals.has(cell)) {
      const path: TrafficPoint[] = [];
      for (let i = cell; i !== -1; i = parents[i]!) path.push({ x: i % width, y: Math.floor(i / width) });
      return path.reverse();
    }
    const x = cell % width, y = Math.floor(cell / width);
    for (const [dx, dy] of water ? waterNeighbors : neighbors) {
      const p = { x: x + dx, y: y + dy };
      if (valid(p) && parents[key(p)] === -2) { parents[key(p)] = cell; queue.push(key(p)); }
    }
  }
  return [];
}

function roadDoors(map: WorldMapAccessor, b: BuildingInstance): TrafficPoint[] {
  const def = getBuildingDef(b.defId);
  if (!def) return [];
  const result: TrafficPoint[] = [];
  const add = (x: number, y: number): void => { if (map.getRoad(x, y)) result.push({ x, y }); };
  const { x, y } = b.position;
  for (let dx = 0; dx < def.size.width; dx++) { add(x + dx, y - 1); add(x + dx, y + def.size.height); }
  for (let dy = 0; dy < def.size.height; dy++) { add(x - 1, y + dy); add(x + def.size.width, y + dy); }
  return result;
}

/** Read-only presentation routes. No RNG, store dispatch or simulation effects. */
export function buildAmbientRoutes(map: WorldMapAccessor, buildings: readonly BuildingInstance[]): AmbientRoute[] {
  const active = buildings.filter(b => b.status === 'working');
  const doors = new Map(active.map(b => [b, roadDoors(map, b)]));
  const hubs = active.filter(b => b.defId === 'bld_granary' || b.defId === 'bld_market').flatMap(b => doors.get(b)!);
  const services = active.filter(b => b.defId === 'bld_market' || b.defId === 'bld_well').flatMap(b => doors.get(b)!);
  const result: AmbientRoute[] = [];
  // Two reverse multi-source BFS fields amortize routing over all buildings.
  const field = (targets: readonly TrafficPoint[]): Map<number, number> => {
    const { width } = map.getDimensions();
    const next = new Map<number, number>(), queue: TrafficPoint[] = [];
    for (const p of targets) { const key = p.y * width + p.x; if (!next.has(key)) { next.set(key, -1); queue.push(p); } }
    for (let head = 0; head < queue.length; head++) {
      const p = queue[head]!;
      for (const [dx, dy] of neighbors) {
        const x = p.x + dx, y = p.y + dy, key = y * width + x;
        if (map.inBounds(x, y) && map.getRoad(x, y) && !next.has(key)) { next.set(key, p.y * width + p.x); queue.push({ x, y }); }
      }
    }
    return next;
  };
  const freight = field(hubs), walking = field(services);
  const routeFrom = (starts: readonly TrafficPoint[], next: Map<number, number>): TrafficPoint[] => {
    const { width } = map.getDimensions();
    let best: TrafficPoint[] = [];
    for (const p of starts) {
      let cell = p.y * width + p.x;
      if (!next.has(cell)) continue;
      const path: TrafficPoint[] = [];
      while (cell !== -1) { path.push({ x: cell % width, y: Math.floor(cell / width) }); cell = next.get(cell)!; }
      if (!best.length || path.length < best.length) best = path;
    }
    return best;
  };
  for (const b of active) {
    const housing = isHousing(b.defId);
    if (!housing && getBuildingDef(b.defId)?.category !== '工坊') continue;
    const points = routeFrom(doors.get(b)!, housing ? walking : freight);
    if (points.length > 1 && (!housing || points.length <= 17)) result.push({ kind: housing ? 'walker' : 'cart', points });
  }
  const { width, height } = map.getDimensions();
  const boundary: TrafficPoint[] = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if ((x === 0 || y === 0 || x === width - 1 || y === height - 1) && map.getTile(x, y)?.terrain === 'river') boundary.push({ x, y });
  }
  // Distinct boundary endpoints, exclusively connected river cells; ping-pong closes the loop.
  for (const start of boundary) {
    const points = findAmbientPath(map, [start], boundary.filter(p => Math.abs(p.x - start.x) + Math.abs(p.y - start.y) > 3), true);
    if (points.length > 4) { for (let i = 0; i < 4; i++) result.push({ kind: 'boat', points }); break; }
  }
  return result;
}

export function ambientRoutePosition(points: readonly TrafficPoint[], distance: number): TrafficPoint {
  if (points.length < 2) return points[0] ?? { x: 0, y: 0 };
  const length = points.length - 1, loop = length * 2;
  const phase = ((distance % loop) + loop) % loop;
  const at = phase > length ? loop - phase : phase;
  const index = Math.min(length - 1, Math.floor(at)), fraction = at - index;
  const a = points[index]!, b = points[index + 1]!;
  return { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction };
}

/** Facing in projected screen space, including the return half of the trip. */
export function ambientRouteFacing(points: readonly TrafficPoint[], distance: number): 1 | -1 {
  const a = ambientRoutePosition(points, distance), b = ambientRoutePosition(points, distance + .01);
  return b.x - a.x - (b.y - a.y) < 0 ? -1 : 1;
}

const BOAT_PHASES = [.03, .24, .46, .71] as const;

export class AmbientTrafficLayer {
  private buildings: readonly BuildingInstance[] = [];
  private dirty = true;
  private routes: AmbientRoute[] = [];
  private pool: Phaser.GameObjects.Graphics[] = [];
  private poolKinds: AmbientRoute['kind'][] = [];
  private elapsed = 0;
  private farElapsed = 0;
  private destroyed = false;
  constructor(private readonly scene: Phaser.Scene, private readonly map: WorldMapAccessor,
    private readonly project: (x: number, y: number) => TrafficPoint,
    private readonly mask?: Phaser.Display.Masks.GeometryMask) {}

  sync(buildings: readonly BuildingInstance[]): void {
    if (this.destroyed) return;
    this.buildings = buildings.map(b => ({ ...b, position: { ...b.position } }));
    this.dirty = true;
    // Invalidate immediately, without rebuilding at distant zoom. Removed roads
    // must never leave their former traffic visible during the low-rate pass.
    this.routes = [];
    for (const g of this.pool) g?.setVisible(false);
  }

  update(deltaMs: number, viewport: Rect, zoom: number, paused: boolean): void {
    if (this.destroyed || !Number.isFinite(deltaMs) || !Number.isFinite(zoom)) return;
    const dt = Math.max(0, Math.min(deltaMs, 250));
    if (!paused) this.elapsed += dt;
    const t = Math.max(0, Math.min(1, (zoom - .2) / .15));
    const alpha = t * t * (3 - 2 * t);
    if (zoom < .35) {
      for (const g of this.pool) g?.setAlpha(alpha);
      this.farElapsed += dt;
      if (this.farElapsed < 200 || alpha === 0) return;
      this.farElapsed = 0;
    } else if (this.dirty) {
      this.routes = buildAmbientRoutes(this.map, this.buildings);
      this.dirty = false;
    }
    let used = 0;
    for (let i = 0; i < this.routes.length && used < AMBIENT_POOL_LIMIT; i++) {
      const route = this.routes[i]!;
      const distance = this.elapsed / 1000 * (route.kind === 'walker' ? .55 : .35)
        + (route.kind === 'boat' ? BOAT_PHASES[i % 4]! * 2 * (route.points.length - 1) : i * 2.73);
      const position = ambientRoutePosition(route.points, distance);
      const p = this.project(position.x, position.y);
      const visible = p.x >= viewport.x - 16 && p.y >= viewport.y - 20 && p.x <= viewport.x + viewport.w + 16 && p.y <= viewport.y + viewport.h + 16;
      if (!visible) continue;
      const slot = used++;
      let g = this.pool[slot];
      if (!g) {
        if (!this.scene.add?.graphics) continue;
        g = this.scene.add.graphics();
        if (this.mask) g.setMask(this.mask);
        this.draw(g, route.kind);
        this.pool[slot] = g;
        this.poolKinds[slot] = route.kind;
      } else if (this.poolKinds[slot] !== route.kind) {
        this.draw(g, route.kind);
        this.poolKinds[slot] = route.kind;
      }
      g.setScale?.(route.kind === 'walker' ? 1 : ambientRouteFacing(route.points, distance), 1);
      g.setVisible(true).setAlpha(alpha).setPosition(p.x, p.y).setDepth(gridCenterToIso(position.x, position.y).sy + 1);
    }
    for (let i = used; i < this.pool.length; i++) this.pool[i]?.setVisible(false);
  }

  private draw(g: Phaser.GameObjects.Graphics, kind: AmbientRoute['kind']): void {
    g.setName?.(`ambient-${kind}`);
    g.clear();
    g.fillStyle(COLORS.WOOD, .95);
    if (kind === 'boat') {
      g.fillTriangle(-11, -1, 12, -1, 5, 5);
      g.fillTriangle(-11, -1, 5, 5, -7, 4);
      g.fillStyle(COLORS.PAPER_DIM, 1).fillTriangle(0, -17, 0, -2, 9, -2);
      g.lineStyle(1, COLORS.WOOD).lineBetween(0, -18, 0, 1);
    } else if (kind === 'cart') {
      // Wooden box, exposed wheel spokes and shafts; a worker pushes behind.
      g.fillRect(-4, -7, 12, 6);
      g.fillCircle(1, 1, 3);
      g.lineStyle(1.5, COLORS.WOOD).lineBetween(-10, -3, -3, -3).lineBetween(-10, -1, -3, -1);
      g.fillStyle(COLORS.GOLD_DIM).fillRect(-2, -10, 8, 3);
      g.lineStyle(1, COLORS.PAPER_DIM).lineBetween(-1, 1, 3, 1).lineBetween(1, -1, 1, 3);
      g.fillStyle(COLORS.ASH).fillTriangle(-13, -7, -9, -7, -10, -1);
      g.fillStyle(COLORS.PAPER_DIM).fillCircle(-11, -10, 2);
      g.lineStyle(1.5, COLORS.WOOD).lineBetween(-10, -1, -14, 2).lineBetween(-10, -1, -8, 2);
    } else {
      g.fillRect(-2, -6, 4, 6);
      g.fillStyle(COLORS.PAPER_DIM).fillCircle(0, -8, 2);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const g of this.pool) g?.destroy();
    this.pool = []; this.poolKinds = []; this.routes = []; this.buildings = [];
  }
}
