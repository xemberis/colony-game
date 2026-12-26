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

function adjacentRoads(map: Readonly<WorldMap>, building: BuildingInstance): number[] {
  const def = getBuildingDef(building.defId);
  if (!def) return [];
  const out: number[] = [];
  const { x, y } = building.position;
  const add = (tx: number, ty: number): void => {
    if (tx < 0 || tx >= map.width || ty < 0 || ty >= map.height) return;
    const tile = ty * map.width + tx;
    const road = map.roads?.[tile];
    if (road === 1 || road === 2) out.push(tile);
  };
  for (let dx = 0; dx < def.size.width; dx++) {
    add(x + dx, y - 1); add(x + dx, y + def.size.height);
  }
  for (let dy = 0; dy < def.size.height; dy++) {
    add(x - 1, y + dy); add(x + def.size.width, y + dy);
  }
  return out;
}

/** 只读已有距离场，选址时不为每个候选格重新寻路。适用于不会新增路网枢纽的建筑。 */
export function roadAccessAt(
  map: Readonly<WorldMap>, network: Pick<RoadNetworkResult, 'hasRoads' | 'distances'>,
  building: BuildingInstance, storyMode: boolean,
): BuildingLogistics {
  if (!network.hasRoads) return { distance: null, logisticsFactor: 1, roadStatus: 'unrestricted' };
  const floor = storyMode ? .8 : .65;
  const edges = adjacentRoads(map, building);
  const distance = edges.reduce((best, i) => Math.min(best, network.distances[i]!), Infinity);
  if (!Number.isFinite(distance)) return { distance: null, logisticsFactor: floor,
    roadStatus: edges.length ? 'isolated' : 'disconnected' };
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
  const roads = worldMap.roads ?? [];
  const distances = new Float64Array(width * height).fill(Infinity);
  const valid = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height;
  const isRoad = (i: number): boolean => roads[i] === 1 || roads[i] === 2;
  // Residential service ranges count tiles; freight gets a stone-road discount.
  const weight = (i: number): number => !serviceSources && roads[i] === 2 ? .65 : 1;
  const hasRoads = roads.some((r, i) => i < distances.length && (r === 1 || r === 2));
  const field = { distances, hasRoads };
  const finish = (): RoadNetworkResult => ({
    ...field, buildings: buildings.map(b => roadAccessAt(worldMap, field, b, storyMode)),
  });
  if (!hasRoads) return finish();

  // Binary min heap keeps a full 200×200 network bounded by O(R log R).
  const heap: { tile: number; distance: number }[] = [];
  const push = (tile: number, distance: number): void => {
    if (distance >= distances[tile]!) return;
    distances[tile] = distance;
    let i = heap.length;
    heap.push({ tile, distance });
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p]!.distance <= distance) break;
      heap[i] = heap[p]!; i = p;
    }
    heap[i] = { tile, distance };
  };
  const hubs = buildings.filter(b => b.status === 'working' && (serviceSources ?? HUBS).has(b.defId));
  if (hubs.length) {
    for (const hub of hubs) for (const i of adjacentRoads(worldMap, hub)) push(i, weight(i));
  } else if (!serviceSources) {
    const { x, y } = getSettlementAnchor(worldMap);
    for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const tx = x + dx!, ty = y + dy!;
      if (valid(tx, ty)) {
        const i = ty * width + tx;
        if (isRoad(i)) push(i, weight(i));
      }
    }
  }
  while (heap.length) {
    const head = heap[0]!;
    const tail = heap.pop()!;
    if (heap.length) {
      let i = 0;
      while (i * 2 + 1 < heap.length) {
        let c = i * 2 + 1;
        if (c + 1 < heap.length && heap[c + 1]!.distance < heap[c]!.distance) c++;
        if (heap[c]!.distance >= tail.distance) break;
        heap[i] = heap[c]!; i = c;
      }
      heap[i] = tail;
    }
    if (head.distance !== distances[head.tile]) continue;
    const x = head.tile % width, y = Math.floor(head.tile / width);
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const tx = x + dx!, ty = y + dy!;
      if (!valid(tx, ty)) continue;
      const i = ty * width + tx;
      if (isRoad(i)) push(i, head.distance + weight(i));
    }
  }
  return finish();
}
