import type { Terrain } from '../data/mapSchema';

export type SurfaceRead = (x: number, y: number) => Terrain | undefined;
export interface RiverBend { x: number; y: number; dx: -1 | 1 }

/** Local opposite wet corners with two dry shoulders; branches elsewhere are irrelevant. */
export function findRiverBends(width: number, height: number, read: SurfaceRead): RiverBend[] {
  const bends: RiverBend[] = [];
  for (let y = 1; y < height; y++) for (let x = 1; x < width; x++) {
    const nw = read(x - 1, y - 1), ne = read(x, y - 1);
    const sw = read(x - 1, y), se = read(x, y);
    if (!nw || !ne || !sw || !se) continue;
    if (nw === 'river' && se === 'river' && ne !== 'river' && sw !== 'river') bends.push({ x, y, dx: 1 });
    if (ne === 'river' && sw === 'river' && nw !== 'river' && se !== 'river') bends.push({ x, y, dx: -1 });
  }
  return bends;
}

/** Moisture drawn only into the two dry corners. The rounding meets the original
 * banks tangentially and does not stamp an ellipse on the water tiles. */
export function bendShoulder(vertical: boolean, side: -1 | 1, weight: number): { x: number; y: number }[] {
  // The horizontal bend is foreshortened by the isometric projection. Keep
  // its central throat wide enough to cover two pixels at 80×80 overview zoom.
  const reach = vertical ? 14 : 40;
  const slope = vertical ? 2 : 0.5;
  const vertex = (t: number, across: number) => vertical
    ? { x: side * across, y: t } : { x: t, y: side * across };
  const bank = (t: number) => slope * Math.abs(t);
  const points = [];
  for (let i = -4; i <= 4; i++) {
    const t = i * reach / 4;
    const extra = weight * slope * reach * 0.5 * (1 - Math.abs(i) / 4) ** 2;
    points.push(vertex(t, bank(t) + extra));
  }
  // The original diamond banks meet at the common vertex.
  points.push(vertex(0, 0));
  return points;
}

const strength = (terrain: Terrain | undefined): number =>
  terrain === 'mountain' ? 1 : terrain === 'hills' ? 0.47 : 0;

export type SlopeFacets = readonly [number, number, number, number];

export function highlandFacets(width: number, height: number, read: SurfaceRead): Map<number, SlopeFacets> {
  const heights = new Float32Array((width + 1) * (height + 1));
  const k = (x: number, y: number) => y * (width + 1) + x;
  // Shared elevation samples under each vertex, using a smooth neighborhood kernel.
  // No height is exported to simulation. The renderer only uses incident light.
  for (let y = 0; y <= height; y++) for (let x = 0; x <= width; x++) {
    let sum = 0;
    for (let dy = -2; dy <= 1; dy++) for (let dx = -2; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
      const w = (dx === -1 || dx === 0 ? 3 : 1) * (dy === -1 || dy === 0 ? 3 : 1);
      sum += strength(read(xx, yy)) * w;
    }
    heights[k(x, y)] = sum / 64;
  }
  const result = new Map<number, SlopeFacets>();
  // Projection is sx=48(x-y), sy=24(x+y). A screen upper-left
  // light therefore illuminates positive grid gradients on both axes.
  const light = (dx: number, dy: number) => 0.33 * Math.tanh(7.2 * (0.76 * dx + 0.25 * dy));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const t = read(x, y);
    const z = strength(t);
    if (z === 0) continue;
    const a = heights[k(x, y)]!, b = heights[k(x + 1, y)]!;
    const c = heights[k(x + 1, y + 1)]!, d = heights[k(x, y + 1)]!;
    const dome = (a + b + c + d) / 4;
    // Keep the center on the shared surface. A per-cell raised center would
    // turn a broad plateau into a checkerboard of identical little pyramids.
    const at = dome;
    const base = 0.98 + dome * 0.11;
    // The four triangles share the same center and edge vertices.
    result.set(y * width + x, [
      base + light(b - a, 2 * at - a - b),
      base + light(b + c - 2 * at, c - b),
      base + light(c - d, c + d - 2 * at),
      base + light(2 * at - a - d, d - a),
    ]);
  }
  return result;
}

