import { getBuildingDef } from '../data/buildingRegistry';
import type { BuildingInstance } from '../data/schema';
import type { WorldMap } from '../data/mapSchema';
import { computeClassNeedState } from './classNeeds';
import { dailyRatesSnapshot, type DailyRatesInput } from './domains/resourceDomain';
import { getMulFactor } from './modifierAggregator';
import { residentStockCharges } from './populationClassSystem';
import { computeAdjacencyMul } from './productionSystem';
import { roadAccessAt, type RoadNetworkResult } from './roadNetwork';
import { computeTerrainOutputMul } from './terrainOutput';

const FARM = getBuildingDef('bld_farm')!;
const BASE_GRAIN = FARM.output.reduce((sum, out) => sum + (out.resource === 'grain' ? out.perDay : 0), 0);

/** 普通地、无邻接加成、运输通畅的参考产量。全国固定加减项不能重复计入每一块田。 */
function fieldYield(input: DailyRatesInput) {
  const needs = computeClassNeedState(FARM.classType ?? 'farmer', input.buildings, input.resources);
  const output = BASE_GRAIN * needs.factor * (input.settlementBiomeMul?.grain ?? 1)
    * getMulFactor('country_grain_output', input.activeModifiers);
  return { output, needs };
}

/** 只评估当前格的新增产出，不修改地块、库存、路网或建筑数组。 */
export function farmYieldAt(input: DailyRatesInput & { worldMap: WorldMap }, network: RoadNetworkResult,
  story: boolean, x: number, y: number) {
  const site: BuildingInstance = {
    defId: FARM.id, position: { x, y }, tier: FARM.tier, status: 'working', constructionProgress: 100, modifiers: [],
  };
  const map = input.worldMap;
  const access = roadAccessAt(map, network, site, story);
  const terrain = computeTerrainOutputMul(FARM, x, y, map);
  const adjacency = computeAdjacencyMul(site, FARM, 'grain', input.buildings, getBuildingDef).mul;
  return { output: fieldYield(input).output * terrain * adjacency * access.logisticsFactor, access };
}

/** 固定当前人口和作坊需求，比较不同补建数量。已付款在建田按原址重算，蓝图不计。 */
export function planFarms(input: DailyRatesInput, availableWood: number, idleLabor: number, requested?: number) {
  const current = dailyRatesSnapshot(input).grain;
  const charge = residentStockCharges(input.populationClasses).totalGrain;
  const dailyUse = current?.consumed ?? 0;
  const workshops = dailyUse - charge;
  const produced = current?.produced ?? 0;
  let pending = 0;
  const buildings = input.buildings.map(b => {
    if (b.defId !== FARM.id || b.status !== 'constructing' || b.upgradingTo) return b;
    pending++;
    return { ...b, status: 'working' as const, constructionProgress: 100 };
  });
  const settled = pending ? dailyRatesSnapshot({ ...input, buildings }).grain : current;
  const settledNet = settled?.net ?? 0;
  const { output, needs } = fieldYield(input);
  const needed = settledNet >= -1e-9 ? 0 : output > 1e-9 ? Math.ceil((-settledNet - 1e-9) / output) : null;
  const count = requested !== undefined && Number.isSafeInteger(requested) && requested >= 0
    ? requested : needed ?? 0;
  const wood = count * (FARM.cost.wood ?? 0);
  const labor = count * (FARM.cost.people ?? 0);
  const missingWood = Math.max(0, wood - availableWood);
  const missingLabor = Math.max(0, labor - idleLabor);
  const stock = input.resources.grain ?? 0;
  const net = produced - dailyUse;
  const after = settledNet + count * output;
  return {
    stock, produced, charge, workshops, dailyUse, net, pending, settledNet, output, needs,
    count, needed, wood, labor, missingWood, missingLabor, availableWood, idleLabor, after,
    daysLeft: net < -1e-9 ? Math.ceil(stock / -net) : null,
    daysAfter: after < -1e-9 ? Math.ceil(stock / -after) : null,
  };
}
