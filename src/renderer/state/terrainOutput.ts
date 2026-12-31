import type { BuildingDef } from '../data/schema';
import type { ResourceNodeKind, Terrain, WorldMap } from '../data/mapSchema';
import { WorldMapAccessor } from './worldMap';

type TerrainMap = WorldMapAccessor | Readonly<WorldMap>;

function rawMap(map: TerrainMap): Readonly<WorldMap> {
  return map instanceof WorldMapAccessor ? map.toRaw() : map;
}

/** Minimum Manhattan tile distance from the entire footprint. */
function footprintDistance(def: BuildingDef, x: number, y: number, tx: number, ty: number): number {
  return Math.max(0, x - tx, tx - (x + def.size.width - 1))
    + Math.max(0, y - ty, ty - (y + def.size.height - 1));
}

function hasFootprintTerrain(def: BuildingDef, x: number, y: number, map: Readonly<WorldMap>, terrain: Terrain): boolean {
  const width = map.width;
  const tiles = map.tiles;
  const yStart = Math.max(0, y);
  const yEnd = Math.min(map.height, y + def.size.height);
  const xStart = Math.max(0, x);
  const xEnd = Math.min(width, x + def.size.width);
  for (let ty = yStart; ty < yEnd; ty++) {
    const rowOffset = ty * width;
    for (let tx = xStart; tx < xEnd; tx++) {
      if (tiles[rowOffset + tx]?.terrain === terrain) return true;
    }
  }
  return false;
}

function hasFootprintTerrain2(
  def: BuildingDef,
  x: number,
  y: number,
  map: Readonly<WorldMap>,
  t1: Terrain,
  t2: Terrain,
): boolean {
  const width = map.width;
  const tiles = map.tiles;
  const yStart = Math.max(0, y);
  const yEnd = Math.min(map.height, y + def.size.height);
  const xStart = Math.max(0, x);
  const xEnd = Math.min(width, x + def.size.width);
  for (let ty = yStart; ty < yEnd; ty++) {
    const rowOffset = ty * width;
    for (let tx = xStart; tx < xEnd; tx++) {
      const tr = tiles[rowOffset + tx]?.terrain;
      if (tr === t1 || tr === t2) return true;
    }
  }
  return false;
}

function nearTerrain(def: BuildingDef, x: number, y: number, map: Readonly<WorldMap>, terrain: Terrain, range: number): boolean {
  if (range === 0) return hasFootprintTerrain(def, x, y, map, terrain);
  const width = map.width;
  const height = map.height;
  const tiles = map.tiles;
  const bw = def.size.width;
  const bh = def.size.height;
  const ay1 = y + bh - 1;
  const yStart = Math.max(0, y - range);
  const yEnd = Math.min(height, y + bh + range);
  for (let ty = yStart; ty < yEnd; ty++) {
    const dy = ty < y ? y - ty : (ty > ay1 ? ty - ay1 : 0);
    const rem = range - dy;
    const xStart = Math.max(0, x - rem);
    const xEnd = Math.min(width, x + bw + rem);
    const rowOffset = ty * width;
    for (let tx = xStart; tx < xEnd; tx++) {
      if (tiles[rowOffset + tx]?.terrain === terrain) return true;
    }
  }
  return false;
}

function nearNode(def: BuildingDef, x: number, y: number, map: Readonly<WorldMap>, kind: ResourceNodeKind, range: number): boolean {
  const nodes = map.resourceNodes;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (node.kind === kind && node.remaining > 0
      && footprintDistance(def, x, y, node.position.x, node.position.y) <= range) {
      return true;
    }
  }
  return false;
}

/** Site restrictions apply to new placement; existing saves keep their buildings. */
export function meetsTerrainPlacement(def: BuildingDef, x: number, y: number, worldMap: TerrainMap): boolean {
  if (def.id === 'bld_water_mill') return nearTerrain(def, x, y, rawMap(worldMap), 'river', 1);
  if (def.id === 'bld_tin_mine') {
    const map = rawMap(worldMap);
    return hasFootprintTerrain(def, x, y, map, 'hills') || nearNode(def, x, y, map, 'stone_node', 2);
  }
  return true;
}

/** Pure terrain yield factor, independent of labor, inputs, and building adjacency. */
export function computeTerrainOutputMul(def: BuildingDef, x: number, y: number, worldMap: TerrainMap): number {
  const id = def.id;
  if (id === 'bld_farm' || id === 'bld_hemp_field' || id === 'bld_mulberry_grove') {
    const map = rawMap(worldMap);
    if (nearTerrain(def, x, y, map, 'river', 3)) return 1.35;
    return hasFootprintTerrain2(def, x, y, map, 'hills', 'forest') ? 0.75 : 1;
  }
  if (id === 'bld_woodcutter') {
    const map = rawMap(worldMap);
    if (hasFootprintTerrain(def, x, y, map, 'forest') || nearNode(def, x, y, map, 'forest_node', 1)) return 1.4;
    return hasFootprintTerrain(def, x, y, map, 'plain') ? 0.7 : 1;
  }
  if (id === 'bld_quarry') {
    const map = rawMap(worldMap);
    if (hasFootprintTerrain(def, x, y, map, 'hills') || nearNode(def, x, y, map, 'stone_node', 1)) return 1.4;
    return hasFootprintTerrain(def, x, y, map, 'plain') ? 0.75 : 1;
  }
  return 1;
}
