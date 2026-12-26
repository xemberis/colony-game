import type { BuildingDef, BuildingInstance } from '../data/schema';
import { canAfford } from '../data/resourceRegistry';
import type { ResourceId } from '../data/resourceRegistry';
import { getBuildingDef } from '../data/buildingRegistry';
import type { WorldMapAccessor } from './worldMap';
import { meetsTerrainPlacement } from './terrainOutput';
import { isAdvancedHousing } from './housingEvolution';

export interface MapBounds {
  width: number;
  height: number;
}

export type PlacementFailReason =
  | 'upgrade_only'
  | 'insufficient_resources'
  | 'insufficient_labor'
  | 'out_of_bounds'
  | 'overlap'
  | 'unbuildable_terrain';

export type PlacementResult =
  | { ok: true }
  | { ok: false; reason: PlacementFailReason };

function isOutOfBounds(x: number, y: number, w: number, h: number, bounds: MapBounds): boolean {
  // NaN/Infinity make every comparison false → would silently look "in-bounds" without this guard.
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) {
    return true;
  }
  return x < 0 || y < 0 || x + w > bounds.width || y + h > bounds.height;
}

export function aabbOverlap(
  ax: number, ay: number, aw: number, ah: number,
  bx: number, by: number, bw: number, bh: number,
): boolean {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

/**
 * 放置可行性检查。Slice E Critical 修复后：仅依赖必要的轻量数据
 * （resources / buildings），不再要求传入完整的 GameState，因此可在
 * pointermove 等热路径每帧安全调用，无 structuredClone 开销。
 */
export function canPlace(
  resources: Readonly<Partial<Record<ResourceId, number>>>,
  buildings: readonly BuildingInstance[],
  def: BuildingDef,
  x: number,
  y: number,
  bounds: MapBounds,
  worldMap: WorldMapAccessor,
): PlacementResult {
  if (isAdvancedHousing(def.id)) return { ok: false, reason: 'upgrade_only' };
  const spatial = canPlaceFootprint(buildings, def, x, y, bounds, worldMap);
  if (!spatial.ok) return spatial;
  // Population is reserved as labor by GameStore, never charged as material.
  const matCost = { ...def.cost };
  delete matCost.people;
  if (!canAfford(resources, matCost)) return { ok: false, reason: 'insufficient_resources' };
  return { ok: true };
}

/** Spatial rules shared by paid placement, blueprints and relocation. */
export function canPlaceFootprint(
  buildings: readonly BuildingInstance[],
  def: BuildingDef,
  x: number,
  y: number,
  bounds: MapBounds,
  worldMap: WorldMapAccessor,
  ignoreIndex?: number,
): PlacementResult {
  if (isOutOfBounds(x, y, def.size.width, def.size.height, bounds)) {
    return { ok: false, reason: 'out_of_bounds' };
  }

  if (!worldMap.isBuildable(x, y, def.size.width, def.size.height)
    || !meetsTerrainPlacement(def, x, y, worldMap)) {
    return { ok: false, reason: 'unbuildable_terrain' };
  }

  if (worldMap.hasRoad(x, y, def.size.width, def.size.height)) {
    return { ok: false, reason: 'overlap' };
  }

  if (overlapsBuilding(buildings, x, y, def.size.width, def.size.height, ignoreIndex)) {
    return { ok: false, reason: 'overlap' };
  }

  return { ok: true };
}

/** Building occupancy includes reserved upgrade footprints and uncommitted blueprints. */
export function overlapsBuilding(
  buildings: readonly BuildingInstance[], x: number, y: number,
  width: number, height: number, ignoreIndex?: number,
): boolean {
  for (const [index, existing] of buildings.entries()) {
    if (index === ignoreIndex) continue;
    const existingDef = getBuildingDef(existing.defId);
    // pessimistic: if any existing building has unknown def, refuse placement.
    // beats silently using 1x1 fallback that would let new buildings overlap a corrupted footprint.
    if (!existingDef) {
      return true;
    }
    const targetDef = existing.upgradingTo ? getBuildingDef(existing.upgradingTo) : undefined;
    const sz = {
      width: Math.max(existingDef.size.width, targetDef?.size.width ?? 0),
      height: Math.max(existingDef.size.height, targetDef?.size.height ?? 0),
    };
    if (aabbOverlap(
      x, y, width, height,
      existing.position.x, existing.position.y, sz.width, sz.height,
    )) {
      return true;
    }
  }

  return false;
}
