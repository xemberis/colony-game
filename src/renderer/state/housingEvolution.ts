import { getBuildingDef } from '../data/buildingRegistry';
import type { WorldMap } from '../data/mapSchema';
import { RESOURCE_IDS, RESOURCE_LABEL, type ResourceId } from '../data/resourceRegistry';
import type { BuildingInstance } from '../data/schema';
import { computeRoadNetwork } from './roadNetwork';

export function housingTarget(id: string): string | null {
  if (id === 'bld_house') return 'bld_tile_house';
  if (id === 'bld_tile_house') return 'bld_manor';
  return null;
}

export function isAdvancedHousing(id: string): boolean {
  return id === 'bld_tile_house' || id === 'bld_manor';
}

export function isHousing(id: string): boolean {
  return id === 'bld_house' || isAdvancedHousing(id);
}

const SOURCES = {
  market: new Set(['bld_market']),
  well: new Set(['bld_well']),
  culture: new Set(['bld_academy', 'bld_ancestor_shrine']),
};
type Service = keyof typeof SOURCES;

/** Each service uses its own working buildings as road sources. */
export function housingCoverage(map: WorldMap, buildings: readonly BuildingInstance[]) {
  let hasRoads = false;
  if (map.roads) {
    for (let i = 0; i < map.roads.length; i++) {
      const tile = map.roads[i];
      if (tile === 1 || tile === 2) { hasRoads = true; break; }
    }
  }
  const distances = new Map<Service, (number | null)[]>();
  const sources = new Map<Service, BuildingInstance[]>();
  return (index: number, service: Service, walkingLimit: number, roadLimit: number): boolean => {
    const sourceIds = SOURCES[service];
    let candidates = sources.get(service);
    if (!candidates) {
      candidates = [];
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i]!;
        if (b.status === 'working' && sourceIds.has(b.defId)) candidates.push(b);
      }
      sources.set(service, candidates);
    }
    if (candidates.length === 0) return false;
    const home = buildings[index]!;
    if (!hasRoads || service === 'well') {
      const hx = home.position.x;
      const hy = home.position.y;
      let near = false;
      for (let i = 0; i < candidates.length; i++) {
        const b = candidates[i]!;
        if (Math.abs(hx - b.position.x) + Math.abs(hy - b.position.y) <= walkingLimit) {
          near = true;
          break;
        }
      }
      if (near || !hasRoads) return near;
    }
    let field = distances.get(service);
    if (!field) {
      field = computeRoadNetwork(map, buildings, false, sourceIds).buildings.map(b => b.distance);
      distances.set(service, field);
    }
    return (field[index] ?? Infinity) <= roadLimit + 1e-9;
  };
}

export interface HousingEvaluation {
  eligible: boolean;
  targetId: string | null;
  requirements: { key: string; label: string; met: boolean }[];
  missing: string[];
}

export function evaluateHousing(
  buildings: readonly BuildingInstance[], index: number, resources: Partial<Record<ResourceId, number>>,
  elegance: number, covered: ReturnType<typeof housingCoverage>,
): HousingEvaluation {
  const home = buildings[index];
  const targetId = housingTarget(home?.defId ?? '');
  const target = targetId && getBuildingDef(targetId);
  const requirements: HousingEvaluation['requirements'] = [];
  const missing: string[] = [];
  const check = (key: string, label: string, met: boolean) => {
    requirements.push({ key, label, met });
    if (!met) missing.push(key);
  };
  if (!target || !home) {
    check('no_upgrade_path', '无后续住宅等级', false);
  } else {
    check('working', '住宅已完工', home.status === 'working' && !home.upgradingTo);
    const basic = home.defId === 'bld_house';
    if (basic) {
      check('market', '市集覆盖（路距≤20，无路时距离≤10）', covered(index, 'market', 10, 20));
      check('well', '水井覆盖（距离≤8或路距≤15）', covered(index, 'well', 8, 15));
    } else {
      check('culture', '学宫或祖庙覆盖（路距≤20，无路时距离≤12）', covered(index, 'culture', 12, 20));
    }
    const minimum = basic ? -10 : 10;
    check('elegance', `清雅度 ${elegance}（需≥${minimum}）`, elegance >= minimum);
    const cost = target.upgradeCost ?? target.cost;
    for (const id of RESOURCE_IDS) {
      const amount = cost[id];
      if (id !== 'people' && amount) check(id, `改建耗${RESOURCE_LABEL[id]}${amount}`, (resources[id] ?? 0) >= amount);
    }
  }
  return { eligible: missing.length === 0, targetId, requirements, missing };
}
