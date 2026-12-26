import type { Terrain } from '../data/mapSchema';

export interface GroundPoint { x: number; y: number }
interface SurfaceStyle { base: number; opacity: number; scale: number; scaleY?: number }

// At ground scale the terrain art is material grain, not house-sized weeds.
export const surfaceStyle: Record<Terrain, SurfaceStyle> = {
  plain: { base: 0xa8a477, opacity: 0.40, scale: 0.28 },
  hills: { base: 0x9e8057, opacity: 0.45, scale: 0.36 },
  forest: { base: 0x545f3e, opacity: 0.46, scale: 0.29 },
  // Fine stone grain supports the shared slope shading instead of hiding it.
  mountain: { base: 0x858078, opacity: 0.20, scale: 0.24 },
  // Shore geometry is drawn from neighboring tiles; the repeating art is only a faint water grain.
  river: { base: 0x345a59, opacity: 0.04, scale: 0.67, scaleY: 0.41 },
};
export const TERRAIN_NEIGHBORS = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;

/** Follow the known axis of a one-tile straight channel, not a pool or fork.
 * Bit order is TERRAIN_NEIGHBORS. The returned points are local to this tile. */
export function waterStreak(x: number, y: number, index: number, wetNeighbors: number): [GroundPoint, GroundPoint] {
  const u = 0.19 + 0.38 * visualNoise(x, y, 51 + index);
  const v = 0.23 + 0.46 * visualNoise(x, y, 71 + index);
  const span = 0.12 + 0.16 * visualNoise(x, y, 91 + index);
  if (wetNeighbors === 0b0101) return [{ x: u, y: v }, { x: u + span, y: v }];
  if (wetNeighbors === 0b1010) return [{ x: u, y: v }, { x: u, y: v + span }];
  return [{ x: u, y: v }, { x: u + span, y: v - span * 0.25 }];
}

export const FIELD_IDS = new Set(['bld_farm', 'bld_hemp_field', 'bld_mulberry_grove']);
export const FIELD_COLORS = [0x8e9c59, 0x687e40, 0xb99a55, 0x958879] as const;

/** Inset rows stay inside the footprint, so neighboring plots never acquire a grid. */
export function fieldRows(width: number, height: number, kind: string): GroundPoint[][] {
  const count = kind === 'bld_mulberry_grove' ? 3 : kind === 'bld_hemp_field' ? 6 : 5;
  return Array.from({ length: count }, (_, i) => {
    const y = height * (0.17 + 0.66 * i / (count - 1));
    return [{ x: width * 0.12, y }, { x: width * 0.88, y }];
  });
}

export interface VisualFootprint { x: number; y: number; width: number; height: number }
/** Fixed-size wall footprints make this linear in occupied cells, not wall pairs. */
export function wallNeighborPairs(walls: readonly VisualFootprint[]): [number, number][] {
  const occupied = new Map<string, number>();
  const pairs = new Map<string, [number, number]>();
  walls.forEach((wall, index) => {
    for (let y = wall.y; y < wall.y + wall.height; y++) for (let x = wall.x; x < wall.x + wall.width; x++) {
      occupied.set(`${x},${y}`, index);
    }
  });
  for (const [key, index] of occupied) {
    const [x, y] = key.split(',').map(Number);
    for (const next of [`${x! + 1},${y}`, `${x},${y! + 1}`]) {
      const other = occupied.get(next);
      if (other === undefined || other === index) continue;
      const a = Math.min(index, other), b = Math.max(index, other);
      pairs.set(`${a},${b}`, [a, b]);
    }
  }
  return [...pairs.values()];
}
/** Contact segment shared by two wall footprints; point contacts do not join. */
export function wallContact(a: VisualFootprint, b: VisualFootprint): GroundPoint[] | undefined {
  const y0 = Math.max(a.y, b.y), y1 = Math.min(a.y + a.height, b.y + b.height);
  const x0 = Math.max(a.x, b.x), x1 = Math.min(a.x + a.width, b.x + b.width);
  if (y1 > y0 && (a.x + a.width === b.x || b.x + b.width === a.x)) {
    const x = Math.max(a.x, b.x); return [{ x, y: y0 }, { x, y: y1 }];
  }
  if (x1 > x0 && (a.y + a.height === b.y || b.y + b.height === a.y)) {
    const y = Math.max(a.y, b.y); return [{ x: x0, y }, { x: x1, y }];
  }
  return undefined;
}

export function visualNoise(x: number, y: number, salt = 0): number {
  let n = Math.imul(x + 413, 0x1b873593) ^ Math.imul(y + 1723, 0x85ebca6b) ^ Math.imul(salt, 0x27d4eb2d);
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

export function terrainRelief(x: number, y: number, kind: Terrain): number {
  const broad = 0.044 * Math.sin(x * 0.29 + y * 0.17) + 0.028 * Math.cos(x * 0.14 - y * 0.32);
  return 1 + broad + (visualNoise(x, y, 7) - 0.5) * (kind === 'river' ? 0.008 : 0.012);
}

/** The same shared seam from either cell, plus an inset (positive into this cell). */
export function bankProfile(x: number, y: number, dir: number, inset: number): GroundPoint[] {
  const [dx, dy] = TERRAIN_NEIGHBORS[dir]!;
  const ex = x + (dx === 1 ? 1 : 0);
  const ey = y + (dy === 1 ? 1 : 0);
  const points: GroundPoint[] = [];
  for (let i = 0; i <= 4; i++) {
    const t = i / 4;
    const interior = i > 0 && i < 4;
    const wiggle = interior ? (visualNoise(ex, ey, i + (dx ? 11 : 21)) - 0.5) * 0.15 : 0;
    const taper = interior ? 0.76 + visualNoise(ex, ey, i + 41) * 0.32 : 0.72;
    points.push({
      x: ex + (dx ? wiggle - dx * inset * taper : t),
      y: ey + (dy ? wiggle - dy * inset * taper : t),
    });
  }
  return points;
}

