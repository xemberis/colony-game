import { getBuildingDef } from '../data/buildingRegistry';
import type { BuildingInstance } from '../data/schema';

interface Footprint { x: number; y: number; width: number; height: number }
interface Dimensions { width: number; height: number }

export function footprintDistance(a: Footprint, b: Footprint): number {
  const dx = Math.max(0, a.x - b.x - b.width + 1, b.x - a.x - a.width + 1);
  const dy = Math.max(0, a.y - b.y - b.height + 1, b.y - a.y - a.height + 1);
  return dx + dy;
}

export function getEleganceSource(buildingId: string) {
  return getBuildingDef(buildingId)?.elegance;
}

export function tileElegance(field: Dimensions & { tiles: Int32Array }, x: number, y: number): number {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= field.width || y < 0 || y >= field.height) return 0;
  return field.tiles[y * field.width + x]!;
}

/** Radius is inclusive. A source contributes once per touched footprint and once to the city. */
export function computeElegance({ width, height }: Dimensions, instances: readonly BuildingInstance[]) {
  const tiles = new Int32Array(width * height);
  const buildings = new Int32Array(instances.length);
  let hasSource = false;
  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i]!;
    if (inst.status === 'working' && getEleganceSource(inst.defId)) { hasSource = true; break; }
  }
  if (!hasSource) {
    return { width, height, tiles, buildings, summary: Object.freeze({ total: 0, influencePerTenDays: 0 }) };
  }
  const n = instances.length;
  const footprints: Footprint[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const b = instances[i]!;
    const sz = getBuildingDef(b.defId)?.size;
    footprints[i] = { x: b.position.x, y: b.position.y, width: sz ? sz.width : 1, height: sz ? sz.height : 1 };
  }
  let total = 0;
  for (let i = 0; i < n; i++) {
    const instance = instances[i]!;
    if (instance.status !== 'working') continue;
    const source = getEleganceSource(instance.defId);
    if (!source) continue;
    const area = footprints[i]!;
    const { radius, value } = source;
    total += value;
    const yStart = Math.max(0, area.y - radius);
    const yEnd = Math.min(height, area.y + area.height + radius);
    for (let y = yStart; y < yEnd; y++) {
      const horizontalReach = radius - Math.max(0, area.y - y, y - area.y - area.height + 1);
      const left = Math.max(0, area.x - horizontalReach);
      const right = Math.min(width, area.x + area.width + horizontalReach);
      const rowOff = y * width;
      for (let x = left; x < right; x++) tiles[rowOff + x]! += value;
    }
    const ax = area.x, ay = area.y, aw = area.width, ah = area.height;
    for (let j = 0; j < n; j++) {
      const t = footprints[j]!;
      const dx = Math.max(0, ax - t.x - t.width + 1, t.x - ax - aw + 1);
      if (dx > radius) continue;
      const dy = Math.max(0, ay - t.y - t.height + 1, t.y - ay - ah + 1);
      if (dx + dy <= radius) buildings[j]! += value;
    }
  }
  const influencePerTenDays = Number(total >= 10) + Number(total >= 30) + Number(total >= 60);
  return { width, height, tiles, buildings, summary: Object.freeze({ total, influencePerTenDays }) };
}
