import type { BuildingDef } from '../data/schema';
import type { ResourceNodeKind, Terrain, WorldMap } from '../data/mapSchema';
import { WorldMapAccessor } from './worldMap';

type TerrainMap = WorldMapAccessor | Readonly<WorldMap>;

function accessor(map: TerrainMap): WorldMapAccessor {
  return map instanceof WorldMapAccessor ? map : new WorldMapAccessor(map);
}

/** Minimum Manhattan tile distance from the entire footprint. */
function footprintDistance(def: BuildingDef, x: number, y: number, tx: number, ty: number): number {
  return Math.max(0, x - tx, tx - (x + def.size.width - 1))
    + Math.max(0, y - ty, ty - (y + def.size.height - 1));
}

function nearTerrain(def: BuildingDef, x: number, y: number, map: WorldMapAccessor, terrain: Terrain, range: number): boolean {
  const bounds = map.getDimensions();
  for (let ty = Math.max(0, y - range); ty < Math.min(bounds.height, y + def.size.height + range); ty++) {
    for (let tx = Math.max(0, x - range); tx < Math.min(bounds.width, x + def.size.width + range); tx++) {
      if (footprintDistance(def, x, y, tx, ty) <= range && map.getTile(tx, ty)?.terrain === terrain) return true;
    }
  }
  return false;
}

function nearNode(def: BuildingDef, x: number, y: number, map: WorldMapAccessor, kind: ResourceNodeKind, range: number): boolean {
  return map.toRaw().resourceNodes.some(node => node.kind === kind && node.remaining > 0
    && footprintDistance(def, x, y, node.position.x, node.position.y) <= range);
}

/** Site restrictions apply to new placement; existing saves keep their buildings. */
export function meetsTerrainPlacement(def: BuildingDef, x: number, y: number, worldMap: TerrainMap): boolean {
  const map = accessor(worldMap);
  if (def.id === 'bld_water_mill') return nearTerrain(def, x, y, map, 'river', 1);
  if (def.id === 'bld_tin_mine') {
    return nearTerrain(def, x, y, map, 'hills', 0) || nearNode(def, x, y, map, 'stone_node', 2);
  }
  return true;
}

/** Pure terrain yield factor, independent of labor, inputs, and building adjacency. */
export function computeTerrainOutputMul(def: BuildingDef, x: number, y: number, worldMap: TerrainMap): number {
  const map = accessor(worldMap);
  if (def.id === 'bld_farm' || def.id === 'bld_hemp_field' || def.id === 'bld_mulberry_grove') {
    if (nearTerrain(def, x, y, map, 'river', 3)) return 1.35;
    return nearTerrain(def, x, y, map, 'hills', 0) || nearTerrain(def, x, y, map, 'forest', 0) ? 0.75 : 1;
  }
  if (def.id === 'bld_woodcutter') {
    if (nearTerrain(def, x, y, map, 'forest', 0) || nearNode(def, x, y, map, 'forest_node', 1)) return 1.4;
    return nearTerrain(def, x, y, map, 'plain', 0) ? 0.7 : 1;
  }
  if (def.id === 'bld_quarry') {
    if (nearTerrain(def, x, y, map, 'hills', 0) || nearNode(def, x, y, map, 'stone_node', 1)) return 1.4;
    return nearTerrain(def, x, y, map, 'plain', 0) ? 0.75 : 1;
  }
  return 1;
}
