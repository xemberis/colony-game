import type { BuildingInstance } from '../data/schema';
import type { SettlementState } from '../data/settlements';
import { overlapsBuilding } from './placementSystem';
import { resourceCapFor } from './domains/resourceDomain';
import type { WorldMapAccessor } from './worldMap';

import type { RoadCell } from './roadPath';

export const STONE_ROAD_COST = 2;

type RoadFailure = { ok: false; reason: 'out_of_bounds' | 'unbuildable_terrain' | 'overlap' | 'invalid_road' };
type RoadSummary = { changed: number; stoneCost: number };
type RoadSplit = { local: number; treasury: number; missing: number };
export type RoadBatchResult = RoadFailure | { ok: false; reason: 'insufficient_resources' } | ({ ok: true } & RoadSummary);
export type RoadBatchPreview = RoadFailure | (RoadSummary & RoadSplit & (
  { ok: true } | { ok: false; reason: 'insufficient_resources' }
));

/** One stroke per town. Never included in a save or a day settlement. */
export interface RoadEdit extends RoadSummary {
  day: number;
  type: 0 | 1 | 2;
  previous: Map<number, number>;
  debits: Array<{ owner: SettlementState; amount: number; priorOverflow: number }>;
}

export function stoneDebit(owner: SettlementState, amount: number): RoadEdit['debits'][number] {
  const before = owner.localStockpile.stone ?? 0;
  // A pre-existing excess after losing storage may be restored, but not enlarged.
  return { owner, amount, priorOverflow: before > resourceCapFor('stone', owner.buildings) ? before : 0 };
}

/** Before mutating any tile, check every owner has room and no building took an erased tile. */
export function roadUndoBlocker(edit: RoadEdit, town: SettlementState): 'blocked' | 'storage' | null {
  const { roads, width } = town.worldMap;
  for (const index of edit.previous.keys()) {
    if (roads?.[index] !== edit.type) return 'blocked';
    if (!edit.type && overlapsBuilding(town.buildings, index % width, Math.floor(index / width), 1, 1)) return 'blocked';
  }
  for (const { owner, amount, priorOverflow } of edit.debits) {
    const cap = Math.max(priorOverflow, resourceCapFor('stone', owner.buildings));
    if ((owner.localStockpile.stone ?? 0) + amount > cap) return 'storage';
  }
  return null;
}

/** Validate the entire stroke before charging or writing any cells. */
export function planRoadBatch(
  map: WorldMapAccessor,
  buildings: readonly BuildingInstance[],
  cells: readonly RoadCell[],
  type: 0 | 1 | 2,
): RoadFailure | { ok: true; changed: number; stoneCost: number; indices: Set<number> } {
  if (type !== 0 && type !== 1 && type !== 2) return { ok: false, reason: 'invalid_road' };
  const indices = new Set<number>();
  const { width } = map.getDimensions();
  for (const { x, y } of cells) {
    if (!map.inBounds(x, y)) return { ok: false, reason: 'out_of_bounds' };
    const existing = map.getRoad(x, y);
    if (existing === type || (existing === 2 && type === 1)) continue;
    if (type !== 0) {
      if (!map.isBuildable(x, y, 1, 1)) return { ok: false, reason: 'unbuildable_terrain' };
      if (overlapsBuilding(buildings, x, y, 1, 1)) return { ok: false, reason: 'overlap' };
    }
    indices.add(y * width + x);
  }
  const stoneCost = type === 2 ? indices.size * STONE_ROAD_COST : 0;
  return { ok: true, indices, changed: indices.size, stoneCost };
}
