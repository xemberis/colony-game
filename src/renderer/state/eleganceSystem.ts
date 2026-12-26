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
  const footprints = instances.map(b => ({ ...b.position, ...(getBuildingDef(b.defId)?.size ?? { width: 1, height: 1 }) }));
  let total = 0;
  for (const [i, instance] of instances.entries()) {
    const source = getEleganceSource(instance.defId);
    if (!source || instance.status !== 'working') continue;
    const area = footprints[i]!;
    const { radius, value } = source;
    total += value;
    for (let y = Math.max(0, area.y - radius); y < Math.min(height, area.y + area.height + radius); y++) {
      const horizontalReach = radius - Math.max(0, area.y - y, y - area.y - area.height + 1);
      const left = Math.max(0, area.x - horizontalReach);
      const right = Math.min(width, area.x + area.width + horizontalReach);
      for (let x = left; x < right; x++) tiles[y * width + x]! += value;
    }
    for (const [j, target] of footprints.entries()) {
      if (footprintDistance(area, target) <= radius) buildings[j]! += value;
    }
  }
  const influencePerTenDays = Number(total >= 10) + Number(total >= 30) + Number(total >= 60);
  return { width, height, tiles, buildings, summary: Object.freeze({ total, influencePerTenDays }) };
}
