import type { WorldMap } from '../data/mapSchema';
import type { BuildingInstance } from '../data/schema';
import { getBuildingDef } from '../data/buildingRegistry';

export type RoadStatus = 'unrestricted' | 'near' | 'distant' | 'remote' | 'disconnected' | 'isolated';
export const ROAD_STATUS_LABELS: Record<RoadStatus, string> = {
  unrestricted: '尚未修路', near: '运输顺畅', distant: '运输较远', remote: '运输偏远',
  disconnected: '未接道路', isolated: '未通枢纽',
};
export interface BuildingLogistics {
  distance: number | null;
  logisticsFactor: number;
  roadStatus: RoadStatus;
}
export interface RoadNetworkResult {
  hasRoads: boolean;
  /** Same order as the supplied buildings. */
  buildings: BuildingLogistics[];
  /** Weighted distance on each road tile; Infinity means unreachable. */
  distances: Float64Array;
}
const HUBS = new Set(['bld_granary', 'bld_market', 'bld_palace']);

/** 只读已有距离场，选址时不为每个候选格重新寻路。适用于不会新增路网枢纽的建筑。 */
export function roadAccessAt(
  map: Readonly<WorldMap>, network: Pick<RoadNetworkResult, 'hasRoads' | 'distances'>,
  building: BuildingInstance, storyMode: boolean,
): BuildingLogistics {
  if (!network.hasRoads) return { distance: null, logisticsFactor: 1, roadStatus: 'unrestricted' };
  const floor = storyMode ? .8 : .65;
  const def = getBuildingDef(building.defId);
  let hasAdj = false;
  let distance = Infinity;
  if (def && map.roads) {
    const roads = map.roads;
    const dists = network.distances;
    const width = map.width;
    const height = map.height;
    const { x, y } = building.position;
    const bw = def.size.width;
    const bh = def.size.height;
    const topY = y - 1;
    const botY = y + bh;
    for (let dx = 0; dx < bw; dx++) {
      const tx = x + dx;
      if (tx < 0 || tx >= width) continue;
      if (topY >= 0 && topY < height) {
        const idx = topY * width + tx;
        const r = roads[idx];
        if (r === 1 || r === 2) {
          hasAdj = true;
          const d = dists[idx]!;
          if (d < distance) distance = d;
        }
      }
      if (botY >= 0 && botY < height) {
        const idx = botY * width + tx;
        const r = roads[idx];
        if (r === 1 || r === 2) {
          hasAdj = true;
          const d = dists[idx]!;
          if (d < distance) distance = d;
        }
      }
    }
    const leftX = x - 1;
    const rightX = x + bw;
    for (let dy = 0; dy < bh; dy++) {
      const ty = y + dy;
      if (ty < 0 || ty >= height) continue;
      const rowOff = ty * width;
      if (leftX >= 0 && leftX < width) {
        const idx = rowOff + leftX;
        const r = roads[idx];
        if (r === 1 || r === 2) {
          hasAdj = true;
          const d = dists[idx]!;
          if (d < distance) distance = d;
        }
      }
      if (rightX >= 0 && rightX < width) {
        const idx = rowOff + rightX;
        const r = roads[idx];
        if (r === 1 || r === 2) {
          hasAdj = true;
          const d = dists[idx]!;
          if (d < distance) distance = d;
        }
      }
    }
  }
  if (!Number.isFinite(distance)) return { distance: null, logisticsFactor: floor,
    roadStatus: hasAdj ? 'isolated' : 'disconnected' };
  if (distance <= 18 + 1e-9) return { distance, logisticsFactor: 1, roadStatus: 'near' };
  if (distance <= 30 + 1e-9) return { distance, logisticsFactor: .85, roadStatus: 'distant' };
  return { distance, logisticsFactor: floor, roadStatus: 'remote' };
}

/** Stable starting settlement marker. Terrain can make the geometric center unusable. */
export function getSettlementAnchor(worldMap: Readonly<WorldMap>): { x: number; y: number } {
  const cx = Math.floor(worldMap.width / 2), cy = Math.floor(worldMap.height / 2);
  if (worldMap.tiles[cy * worldMap.width + cx]?.buildable) return { x: cx, y: cy };
  let best = { x: cx, y: cy }, bestDistance = Infinity;
  for (let y = 0; y < worldMap.height; y++) for (let x = 0; x < worldMap.width; x++) {
    if (!worldMap.tiles[y * worldMap.width + x]?.buildable) continue;
    const distance = Math.abs(x - cx) + Math.abs(y - cy);
    if (distance < bestDistance) { bestDistance = distance; best = { x, y }; }
  }
  return best;
}

/** Multi-source Dijkstra. Only orthogonal road edges and footprint edges connect.
 * Each traversed dirt tile costs 1, stone costs .65, including the first tile.
 * Before the first functioning hub, the map center is the settlement anchor.
 */
export function computeRoadNetwork(
  worldMap: Readonly<WorldMap>, buildings: readonly BuildingInstance[], storyMode = false,
  serviceSources?: ReadonlySet<string>,
): RoadNetworkResult {
  const { width, height } = worldMap;
  const cellCount = width * height;
  const roads = worldMap.roads;
  const distances = new Float64Array(cellCount).fill(Infinity);
  let hasRoads = false;
  if (roads) {
    const limit = Math.min(roads.length, cellCount);
    for (let i = 0; i < limit; i++) {
      const r = roads[i];
      if (r === 1 || r === 2) { hasRoads = true; break; }
    }
  }
  const field = { distances, hasRoads };
  const finish = (): RoadNetworkResult => {
    const out: BuildingLogistics[] = new Array(buildings.length);
    for (let i = 0; i < buildings.length; i++) out[i] = roadAccessAt(worldMap, field, buildings[i]!, storyMode);
    return { ...field, buildings: out };
  };
  if (!hasRoads || !roads) return finish();

  // Residential service ranges count tiles; freight gets a stone-road discount.
  const stoneWeight = !serviceSources ? .65 : 1;
  // Flat primitive binary min-heap avoids per-edge object allocation in O(R log R).
  const heapTile: number[] = [];
  const heapDist: number[] = [];
  let heapLen = 0;
  const push = (tile: number, distance: number): void => {
    if (distance >= distances[tile]!) return;
    distances[tile] = distance;
    let i = heapLen++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapDist[p]! <= distance) break;
      heapTile[i] = heapTile[p]!;
      heapDist[i] = heapDist[p]!;
      i = p;
    }
    heapTile[i] = tile;
    heapDist[i] = distance;
  };
  const trySeed = (tx: number, ty: number): void => {
    if (tx < 0 || tx >= width || ty < 0 || ty >= height) return;
    const idx = ty * width + tx;
    const r = roads[idx];
    if (r === 1 || r === 2) push(idx, r === 2 ? stoneWeight : 1);
  };
  const sourceSet = serviceSources ?? HUBS;
  let foundHub = false;
  for (let bIdx = 0; bIdx < buildings.length; bIdx++) {
    const b = buildings[bIdx]!;
    if (b.status !== 'working' || !sourceSet.has(b.defId)) continue;
    foundHub = true;
    const def = getBuildingDef(b.defId);
    if (!def) continue;
    const { x, y } = b.position;
    const bw = def.size.width;
    const bh = def.size.height;
    for (let dx = 0; dx < bw; dx++) {
      trySeed(x + dx, y - 1);
      trySeed(x + dx, y + bh);
    }
    for (let dy = 0; dy < bh; dy++) {
      trySeed(x - 1, y + dy);
      trySeed(x + bw, y + dy);
    }
  }
  if (!foundHub && !serviceSources) {
    const { x, y } = getSettlementAnchor(worldMap);
    trySeed(x, y);
    trySeed(x - 1, y);
    trySeed(x + 1, y);
    trySeed(x, y - 1);
    trySeed(x, y + 1);
  }
  while (heapLen > 0) {
    const headTile = heapTile[0]!;
    const headDist = heapDist[0]!;
    heapLen--;
    if (heapLen > 0) {
      const tailTile = heapTile[heapLen]!;
      const tailDist = heapDist[heapLen]!;
      let i = 0;
      while (true) {
        let c = (i << 1) + 1;
        if (c >= heapLen) break;
        if (c + 1 < heapLen && heapDist[c + 1]! < heapDist[c]!) c++;
        if (heapDist[c]! >= tailDist) break;
        heapTile[i] = heapTile[c]!;
        heapDist[i] = heapDist[c]!;
        i = c;
      }
      heapTile[i] = tailTile;
      heapDist[i] = tailDist;
    }
    if (headDist !== distances[headTile]) continue;
    const x = headTile % width;
    if (x > 0) {
      const nb = headTile - 1;
      const r = roads[nb];
      if (r === 1 || r === 2) push(nb, headDist + (r === 2 ? stoneWeight : 1));
    }
    if (x + 1 < width) {
      const nb = headTile + 1;
      const r = roads[nb];
      if (r === 1 || r === 2) push(nb, headDist + (r === 2 ? stoneWeight : 1));
    }
    if (headTile >= width) {
      const nb = headTile - width;
      const r = roads[nb];
      if (r === 1 || r === 2) push(nb, headDist + (r === 2 ? stoneWeight : 1));
    }
    if (headTile + width < cellCount) {
      const nb = headTile + width;
      const r = roads[nb];
      if (r === 1 || r === 2) push(nb, headDist + (r === 2 ? stoneWeight : 1));
    }
  }
  return finish();
}
