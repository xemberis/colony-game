import { BUILDINGS } from '../data/buildings';
import { BUILDING_REGISTRY } from '../data/buildingRegistry';
import { RESOURCE_IDS } from '../data/resourceRegistry';
import type { ResourceId, ResourceBag, ModifierTargetKey } from '../data/resourceRegistry';
import type { BuildingDef, BuildingInstance, ModifierInstance } from '../data/schema';
import type { WorldMap } from '../data/mapSchema';
import type { BuildingLogistics, RoadStatus } from './roadNetwork';
import { computeTerrainOutputMul } from './terrainOutput';

export interface ProductionContext {
  /** Missing resource entries mean zero stock. */
  resources?: Readonly<ResourceBag>;
  worldMap?: WorldMap;
  logistics?: readonly BuildingLogistics[];
  /** Full recipe catalog keeps tiers stable when an upstream building is absent. */
  definitions?: readonly BuildingDef[];
  fractionalCarry?: Readonly<ResourceBag>;
  /** Local biome affects output only; missing resource entries default to one. */
  settlementBiomeMul?: Readonly<ResourceBag>;
}

export interface BuildingProductionDetail {
  buildingIndex: number;
  logisticsFactor: number;
  roadStatus: RoadStatus;
  inputSupplyRatio: number;
  /** Severe shortage badge threshold: supply below 10%. */
  shortageResource: ResourceId | null;
  limitingResource: ResourceId | null;
  actualOutput: ResourceBag;
  actualConsumption: ResourceBag;
}

export interface ProductionTickResult {
  /** Aligned with the input building array; inactive buildings have zero output. */
  buildingDetails: BuildingProductionDetail[];
  /** 当日要应用到 GameState.resources 的 deltas（正/负皆有） */
  deltas: Partial<Record<ResourceId, number>>;
  /** 用于诊断 / UI 显示的明细：每种资源的 raw 总产出 / 总维护 */
  detail: Partial<Record<ResourceId, { rawOutput: number; rawUpkeep: number; net: number }>>;
  /** 取整后剩下的小数残差，caller 在下一 tick 把它加回去（分数累加器） */
  fractionalCarry: Partial<Record<ResourceId, number>>;
}

const OUTPUT_TARGET_MAP: Partial<Record<ResourceId, ModifierTargetKey>> = {
  grain: 'country_grain_output',
  wood: 'country_wood_output',
  stone: 'country_stone_output',
  gold: 'country_gold_output',
  cloth: 'country_cloth_output',
  bronze: 'country_bronze_output',
  rite: 'country_rite_output',
};

const TARGET_TO_OUTPUT_RES: Partial<Record<ModifierTargetKey, ResourceId>> = {
  country_grain_output: 'grain',
  country_wood_output: 'wood',
  country_stone_output: 'stone',
  country_gold_output: 'gold',
  country_cloth_output: 'cloth',
  country_bronze_output: 'bronze',
  country_rite_output: 'rite',
};

interface ProductionModifierTable {
  outputMul: Readonly<Partial<Record<ResourceId, number>>>;
  outputAdd: Readonly<Partial<Record<ResourceId, number>>>;
  consumptionMul: Readonly<Partial<Record<ResourceId, number>>>;
  consumptionAdd: Readonly<Partial<Record<ResourceId, number>>>;
}

const EMPTY_PRODUCTION_MODIFIERS: ProductionModifierTable = (() => {
  const outputMul: Partial<Record<ResourceId, number>> = {};
  const outputAdd: Partial<Record<ResourceId, number>> = {};
  const consumptionMul: Partial<Record<ResourceId, number>> = {};
  const consumptionAdd: Partial<Record<ResourceId, number>> = {};
  for (let i = 0; i < RESOURCE_IDS.length; i++) {
    const r = RESOURCE_IDS[i]!;
    outputMul[r] = 1;
    outputAdd[r] = 0;
    consumptionMul[r] = 1;
    consumptionAdd[r] = 0;
  }
  return Object.freeze({
    outputMul: Object.freeze(outputMul),
    outputAdd: Object.freeze(outputAdd),
    consumptionMul: Object.freeze(consumptionMul),
    consumptionAdd: Object.freeze(consumptionAdd),
  });
})();

function computeProductionModifiers(modifiers: readonly ModifierInstance[]): ProductionModifierTable {
  if (modifiers.length === 0) return EMPTY_PRODUCTION_MODIFIERS;
  const outputMul: Partial<Record<ResourceId, number>> = {};
  const outputAdd: Partial<Record<ResourceId, number>> = {};
  const consumptionMul: Partial<Record<ResourceId, number>> = {};
  const consumptionAdd: Partial<Record<ResourceId, number>> = {};
  for (let i = 0; i < RESOURCE_IDS.length; i++) {
    const r = RESOURCE_IDS[i]!;
    outputMul[r] = 1;
    outputAdd[r] = 0;
    consumptionMul[r] = 1;
    consumptionAdd[r] = 0;
  }
  for (let i = 0; i < modifiers.length; i++) {
    const effects = modifiers[i]!.effects;
    for (let j = 0; j < effects.length; j++) {
      const e = effects[j]!;
      const outRes = TARGET_TO_OUTPUT_RES[e.target];
      if (outRes) {
        if (e.op === 'mul') outputMul[outRes] = outputMul[outRes]! * e.value;
        else if (e.op === 'add') outputAdd[outRes] = outputAdd[outRes]! + e.value;
      } else if (e.target === 'country_grain_consumption') {
        if (e.op === 'mul') consumptionMul.grain = consumptionMul.grain! * e.value;
        else if (e.op === 'add') consumptionAdd.grain = consumptionAdd.grain! + e.value;
      }
    }
  }
  return { outputMul, outputAdd, consumptionMul, consumptionAdd };
}

interface RecipeMeta {
  consumes: [ResourceId, number][];
  costs: [ResourceId, number, number][];
}

function buildRecipeMeta(def: BuildingDef): RecipeMeta {
  const consumes: [ResourceId, number][] = [];
  if (def.consumes) {
    for (const [r, amount] of Object.entries(def.consumes) as [ResourceId, number][]) {
      if (r !== 'people' && amount > 0) consumes.push([r, amount]);
    }
  }
  const costs: [ResourceId, number, number][] = [];
  for (const r of RESOURCE_IDS) {
    if (r === 'people') continue;
    const recipe = Math.max(0, def.consumes?.[r] ?? 0);
    const upkeep = Math.max(0, def.upkeep[r] ?? 0);
    if (recipe > 0 || upkeep > 0) costs.push([r, recipe, upkeep]);
  }
  return { consumes, costs };
}

const standardRecipeMeta = new Map<string, RecipeMeta>();
for (const [id, def] of BUILDING_REGISTRY) {
  standardRecipeMeta.set(id, buildRecipeMeta(def));
}

function recipeMetaFor(def: BuildingDef): RecipeMeta {
  if (BUILDING_REGISTRY.get(def.id) === def) {
    const cached = standardRecipeMeta.get(def.id);
    if (cached) return cached;
  }
  return buildRecipeMeta(def);
}

/**
 * v1.0 #3：算两栋 working building 包围盒的最小 Manhattan 距离。
 * 若包围盒重叠（升级/重叠态——理论不应发生）返回 0。
 */
function tileDistance(a: BuildingInstance, aDef: BuildingDef, b: BuildingInstance, bDef: BuildingDef): number {
  const ax0 = a.position.x, ay0 = a.position.y;
  const ax1 = ax0 + aDef.size.width - 1, ay1 = ay0 + aDef.size.height - 1;
  const bx0 = b.position.x, by0 = b.position.y;
  const bx1 = bx0 + bDef.size.width - 1, by1 = by0 + bDef.size.height - 1;
  const dx = ax1 < bx0 ? bx0 - ax1 : (bx1 < ax0 ? ax0 - bx1 : 0);
  const dy = ay1 < by0 ? by0 - ay1 : (by1 < ay0 ? ay0 - by1 : 0);
  return dx + dy;
}

/**
 * v1.0 #3：算单栋建筑某资源的相邻加成倍率（取所有命中规则中最大的 mul，不叠乘）。
 * 没有规则或没有命中 → 返回 1。export 给 BuildingPopover 复用同一份逻辑显示当前生效加成。
 */
export function computeAdjacencyMul(
  self: BuildingInstance,
  selfDef: BuildingDef,
  resource: ResourceId,
  allBuildings: readonly BuildingInstance[],
  defLookup: (id: string) => BuildingDef | undefined,
  workingByType?: ReadonlyMap<string, readonly BuildingInstance[]>,
): { mul: number; activeRule: { partnerDefId: string; description: string } | null } {
  if (!selfDef.adjacencyBonus || selfDef.adjacencyBonus.length === 0) return { mul: 1, activeRule: null };
  let bestMul = 1;
  let bestRule: { partnerDefId: string; description: string } | null = null;
  for (const rule of selfDef.adjacencyBonus) {
    if (rule.resource !== resource) continue;
    const ruleMul = rule.outputMul ?? 1;
    if (ruleMul <= bestMul) continue;
    // 寻找一个 working 的相邻 partner
    let hit = false;
    if (workingByType) {
      const candidates = workingByType.get(rule.partnerDefId);
      if (candidates && candidates.length > 0) {
        const partnerDef = defLookup(rule.partnerDefId);
        if (partnerDef) {
          const ax0 = self.position.x;
          const ay0 = self.position.y;
          const ax1 = ax0 + selfDef.size.width - 1;
          const ay1 = ay0 + selfDef.size.height - 1;
          const pw = partnerDef.size.width - 1;
          const ph = partnerDef.size.height - 1;
          const range = rule.range;
          for (let i = 0; i < candidates.length; i++) {
            const other = candidates[i]!;
            if (other === self) continue;
            const bx0 = other.position.x;
            const bx1 = bx0 + pw;
            const dx = ax1 < bx0 ? bx0 - ax1 : (bx1 < ax0 ? ax0 - bx1 : 0);
            if (dx > range) continue;
            const by0 = other.position.y;
            const by1 = by0 + ph;
            const dy = ay1 < by0 ? by0 - ay1 : (by1 < ay0 ? ay0 - by1 : 0);
            if (dx + dy <= range) {
              hit = true;
              break;
            }
          }
        }
      }
    } else {
      for (const other of allBuildings) {
        if (other === self) continue;
        if (other.defId !== rule.partnerDefId) continue;
        if (other.status !== 'working') continue;
        const otherDef = defLookup(other.defId);
        if (!otherDef) continue;
        if (tileDistance(self, selfDef, other, otherDef) <= rule.range) {
          hit = true;
          break;
        }
      }
    }
    if (hit) {
      bestMul = ruleMul;
      bestRule = { partnerDefId: rule.partnerDefId, description: rule.description };
    }
  }
  return { mul: bestMul, activeRule: bestRule };
}

/** Resolve producer dependencies by definition, independent of placement/list order.
 * Cycles settle together from opening stock; their own output cannot bootstrap inputs.
 */
function recipeDepths(definitions: ReadonlyMap<string, BuildingDef>) {
  const producers = new Map<ResourceId, Set<string>>();
  for (const def of definitions.values()) {
    for (const output of def.output) {
      if (output.perDay <= 0) continue;
      const ids = producers.get(output.resource) ?? new Set<string>();
      ids.add(def.id);
      producers.set(output.resource, ids);
    }
  }
  const dependencies = new Map<string, Set<string>>();
  const depth = new Map<string, number>();
  for (const def of definitions.values()) {
    const parents = new Set<string>();
    for (const [r, amount] of Object.entries(def.consumes ?? {}) as [ResourceId, number][]) {
      if (r === 'people' || amount <= 0) continue;
      for (const id of producers.get(r) ?? []) if (id !== def.id) parents.add(id);
    }
    dependencies.set(def.id, parents);
    depth.set(def.id, Object.values(def.consumes ?? {}).some(n => n > 0) ? 1 : 0);
  }
  const pending = new Set(definitions.keys());
  while (pending.size > 0) {
    const ready = [...pending].filter(id => [...dependencies.get(id)!].every(parent => !pending.has(parent)));
    if (ready.length === 0) {
      // Cycles share a later layer and may use opening stock, never their own output.
      const cycleDepth = Math.max(0, ...depth.values()) + 1;
      for (const id of pending) depth.set(id, cycleDepth);
      break;
    }
    for (const id of ready) {
      for (const parent of dependencies.get(id)!) depth.set(id, Math.max(depth.get(id)!, depth.get(parent)! + 1));
      pending.delete(id);
    }
  }
  return depth;
}

/** Zero-allocation fast path for accumulateRawProduction; returns best multiplier only. */
function computeAdjacencyMulValue(
  self: BuildingInstance,
  selfDef: BuildingDef,
  resource: ResourceId,
  defLookup: (id: string) => BuildingDef | undefined,
  workingByType: ReadonlyMap<string, BuildingInstance[]>,
  sortedTypes: Set<string>,
): number {
  const rules = selfDef.adjacencyBonus;
  if (!rules || rules.length === 0) return 1;
  let bestMul = 1;
  const ax0 = self.position.x;
  const ay0 = self.position.y;
  const ax1 = ax0 + selfDef.size.width - 1;
  const ay1 = ay0 + selfDef.size.height - 1;
  for (let r = 0; r < rules.length; r++) {
    const rule = rules[r]!;
    if (rule.resource !== resource) continue;
    const ruleMul = rule.outputMul ?? 1;
    if (ruleMul <= bestMul) continue;
    const candidates = workingByType.get(rule.partnerDefId);
    if (!candidates || candidates.length === 0) continue;
    const partnerDef = defLookup(rule.partnerDefId);
    if (!partnerDef) continue;
    const pw = partnerDef.size.width - 1;
    const ph = partnerDef.size.height - 1;
    const range = rule.range;
    const len = candidates.length;
    if (len >= 16) {
      if (!sortedTypes.has(rule.partnerDefId)) {
        candidates.sort((a, b) => a.position.x - b.position.x);
        sortedTypes.add(rule.partnerDefId);
      }
      const minBx0 = ax0 - pw - range;
      const maxBx0 = ax1 + range;
      let lo = 0;
      let hi = len;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (candidates[mid]!.position.x < minBx0) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < len; i++) {
        const other = candidates[i]!;
        const bx0 = other.position.x;
        if (bx0 > maxBx0) break;
        if (other === self) continue;
        const bx1 = bx0 + pw;
        const dx = ax1 < bx0 ? bx0 - ax1 : (bx1 < ax0 ? ax0 - bx1 : 0);
        const by0 = other.position.y;
        const by1 = by0 + ph;
        const dy = ay1 < by0 ? by0 - ay1 : (by1 < ay0 ? ay0 - by1 : 0);
        if (dx + dy <= range) {
          bestMul = ruleMul;
          break;
        }
      }
    } else {
      for (let i = 0; i < len; i++) {
        const other = candidates[i]!;
        if (other === self) continue;
        const bx0 = other.position.x;
        const bx1 = bx0 + pw;
        const dx = ax1 < bx0 ? bx0 - ax1 : (bx1 < ax0 ? ax0 - bx1 : 0);
        if (dx > range) continue;
        const by0 = other.position.y;
        const by1 = by0 + ph;
        const dy = ay1 < by0 ? by0 - ay1 : (by1 < ay0 ? ay0 - by1 : 0);
        if (dx + dy <= range) {
          bestMul = ruleMul;
          break;
        }
      }
    }
  }
  return bestMul;
}

// The built-in recipe catalog is static. Custom recipes still resolve against their supplied definitions.
const standardRecipeDepths = recipeDepths(BUILDING_REGISTRY);
const STANDARD_MAX_DEPTH = Math.max(0, ...standardRecipeDepths.values());

interface WorkingEntry {
  index: number;
  building: BuildingInstance;
  def: BuildingDef;
  meta: RecipeMeta;
}

function productionLayers(
  entries: WorkingEntry[],
  catalog?: readonly BuildingDef[],
) {
  let depth = standardRecipeDepths;
  let maxDepth = STANDARD_MAX_DEPTH;
  let custom = catalog !== undefined && catalog !== BUILDINGS;
  if (!custom) {
    for (let i = 0; i < entries.length; i++) {
      const def = entries[i]!.def;
      if (BUILDING_REGISTRY.get(def.id) !== def) {
        custom = true;
        break;
      }
    }
  }
  if (custom) {
    const definitions = new Map((catalog ?? []).map(def => [def.id, def]));
    for (let i = 0; i < entries.length; i++) {
      const def = entries[i]!.def;
      definitions.set(def.id, def);
    }
    depth = recipeDepths(definitions);
    maxDepth = Math.max(0, ...depth.values());
  }
  const layers: (typeof entries)[] = new Array(1 + maxDepth);
  for (let i = 0; i < layers.length; i++) layers[i] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    layers[depth.get(entry.def.id)!]!.push(entry);
  }
  return layers;
}

/** Shared settlement for the tick and live rates. Only recipe inputs gate production;
 * upkeep remains a fixed cost, even while a workshop lacks raw materials.
 */
function accumulateRawProduction(
  buildings: readonly BuildingInstance[],
  defLookup: (defId: string) => BuildingDef | undefined,
  buildingFactor: (defId: string) => number,
  modifiers: readonly ModifierInstance[],
  context: ProductionContext,
  carry: Readonly<ResourceBag> = {},
  needDetails = true,
) {
  const rawOutput: ResourceBag = {};
  const rawUpkeep: ResourceBag = {};
  if (buildings.length === 0) {
    return {
      rawOutput,
      rawUpkeep,
      buildingDetails: [] as BuildingProductionDetail[],
      modTable: computeProductionModifiers(modifiers),
    };
  }
  const buildingDetails: BuildingProductionDetail[] = needDetails ? new Array(buildings.length) : [];
  if (needDetails) {
    const logisticsList = context.logistics;
    for (let buildingIndex = 0; buildingIndex < buildings.length; buildingIndex++) {
      const log = logisticsList?.[buildingIndex];
      buildingDetails[buildingIndex] = {
        logisticsFactor: log?.logisticsFactor ?? 1,
        roadStatus: log?.roadStatus ?? 'unrestricted',
        buildingIndex, inputSupplyRatio: 0, shortageResource: null, limitingResource: null,
        actualOutput: {}, actualConsumption: {},
      };
    }
  }
  const entries: WorkingEntry[] = [];
  let hasAnyAdj = false;
  for (let index = 0; index < buildings.length; index++) {
    const building = buildings[index]!;
    if (building.status !== 'working') continue;
    const def = defLookup(building.defId);
    if (!def) continue;
    if (!hasAnyAdj && def.adjacencyBonus && def.adjacencyBonus.length > 0) hasAnyAdj = true;
    entries.push({ index, building, def, meta: recipeMetaFor(def) });
  }
  const modTable = computeProductionModifiers(modifiers);
  if (entries.length === 0) {
    return { rawOutput, rawUpkeep, buildingDetails, modTable };
  }
  let workingByType: Map<string, BuildingInstance[]> | null = null;
  let sortedTypes: Set<string> | null = null;
  if (hasAnyAdj) {
    workingByType = new Map<string, BuildingInstance[]>();
    sortedTypes = new Set<string>();
    for (let i = 0; i < entries.length; i++) {
      const b = entries[i]!.building;
      const group = workingByType.get(b.defId);
      if (group) group.push(b);
      else workingByType.set(b.defId, [b]);
    }
  }
  const factorCache = new Map<string, number>();
  const available: ResourceBag = {};
  const { outputMul: outputMulByRes, outputAdd: outputAddByRes, consumptionMul: consumptionMulByRes, consumptionAdd: consumptionAddByRes } = modTable;
  for (let i = 0; i < RESOURCE_IDS.length; i++) {
    const r = RESOURCE_IDS[i]!;
    // A negative carry or national output penalty offsets today's harvest before workshops draw on it.
    // Clamp only when computing a supply ratio, after adding the preceding layers' output.
    available[r] = (context.resources?.[r] ?? 0) + (carry[r] ?? 0)
      + outputAddByRes[r]!
      - consumptionAddByRes[r]!;
  }
  const layers = productionLayers(entries, context.definitions);
  let lastNonEmptyLayer = -1;
  for (let l = layers.length - 1; l >= 0; l--) {
    if (layers[l]!.length > 0) { lastNonEmptyLayer = l; break; }
  }
  for (let l = 0; l <= lastNonEmptyLayer; l++) {
    const layer = layers[l]!;
    if (layer.length === 0) continue;
    const hasNextLayer = l < lastNonEmptyLayer;
    let demand: ResourceBag | null = null;
    for (let e = 0; e < layer.length; e++) {
      const consumes = layer[e]!.meta.consumes;
      if (consumes.length === 0) continue;
      if (demand === null) demand = {};
      for (let i = 0; i < consumes.length; i++) {
        const [r, amount] = consumes[i]!;
        demand[r] = (demand[r] ?? 0) + amount * consumptionMulByRes[r]!;
      }
    }
    // Snapshot ratios before any member settles: equal recipes get equal supply.
    let ratios: ResourceBag | null = null;
    if (demand !== null) {
      ratios = {};
      for (let i = 0; i < RESOURCE_IDS.length; i++) {
        const r = RESOURCE_IDS[i]!;
        const d = demand[r];
        if (d && d > 0) ratios[r] = Math.min(1, Math.max(0, available[r] ?? 0) / d);
      }
    }
    const layerOutput: ResourceBag | null = hasNextLayer ? {} : null;
    for (let e = 0; e < layer.length; e++) {
      const { building, def, index, meta } = layer[e]!;
      const detail = needDetails ? buildingDetails[index]! : undefined;
      let ratio = 1;
      let limiting: ResourceId | null = null;
      if (ratios !== null && meta.consumes.length > 0) {
        for (let i = 0; i < meta.consumes.length; i++) {
          const r = meta.consumes[i]![0];
          const rr = ratios[r] ?? 1;
          if (rr < ratio) {
            ratio = rr;
            limiting = r;
          }
        }
      }
      if (detail) {
        detail.inputSupplyRatio = ratio;
        detail.limitingResource = limiting;
        detail.shortageResource = ratio < 0.1 ? limiting : null;
      }
      const terrainMul = context.worldMap
        ? computeTerrainOutputMul(def, building.position.x, building.position.y, context.worldMap) : 1;
      let bFactor = factorCache.get(building.defId);
      if (bFactor === undefined) {
        bFactor = buildingFactor(building.defId);
        factorCache.set(building.defId, bFactor);
      }
      const logisticsFactor = detail ? detail.logisticsFactor : (context.logistics?.[index]?.logisticsFactor ?? 1);
      const commonMul = bFactor * terrainMul * ratio * logisticsFactor;
      const hasAdj = hasAnyAdj && !!(def.adjacencyBonus && def.adjacencyBonus.length > 0);
      for (let i = 0; i < def.output.length; i++) {
        const output = def.output[i]!;
        const r = output.resource;
        const adjMul = hasAdj
          ? computeAdjacencyMulValue(building, def, r, defLookup, workingByType!, sortedTypes!)
          : 1;
        const amount = output.perDay * adjMul * commonMul * (context.settlementBiomeMul?.[r] ?? 1);
        rawOutput[r] = (rawOutput[r] ?? 0) + amount;
        if (detail || layerOutput !== null) {
          const actual = amount * outputMulByRes[r]!;
          if (detail) detail.actualOutput[r] = (detail.actualOutput[r] ?? 0) + actual;
          if (layerOutput !== null) layerOutput[r] = (layerOutput[r] ?? 0) + actual;
        }
      }
      for (let i = 0; i < meta.costs.length; i++) {
        const [r, recipeBase, upkeep] = meta.costs[i]!;
        const recipe = recipeBase * ratio;
        if (recipe === 0 && upkeep === 0) continue;
        rawUpkeep[r] = (rawUpkeep[r] ?? 0) + recipe + upkeep;
        if (detail || hasNextLayer) {
          const actual = (recipe + upkeep) * consumptionMulByRes[r]!;
          if (detail) detail.actualConsumption[r] = actual;
          if (hasNextLayer) available[r] = (available[r] ?? 0) - actual;
        }
      }
    }
    // A layer cannot consume its own newly created output.
    if (layerOutput !== null) {
      for (let i = 0; i < RESOURCE_IDS.length; i++) {
        const r = RESOURCE_IDS[i]!;
        const add = layerOutput[r];
        if (add) available[r] = (available[r] ?? 0) + add;
      }
    }
  }
  return { rawOutput, rawUpkeep, buildingDetails, modTable };
}

/**
 * 算单日产出 deltas。pure function — 不修改任何输入；调用方拿 result.deltas 自行
 * apply 到 store 的 resources（GameStore 内通过 applyDayDeltas 走 setResourceClamped 路径）。
 */
export function computeProductionTick(
  buildings: readonly BuildingInstance[],
  defLookup: (defId: string) => BuildingDef | undefined,
  modifiers: readonly ModifierInstance[],
  /** 上一 tick 留下的小数残差；首次调用传 {} */
  prevCarry: Readonly<Partial<Record<ResourceId, number>>> = {},
  /** A2：按建筑阶层需求满足度给的产出系数（0.5..1）；缺省 1 = 不启用 */
  buildingFactor: (defId: string) => number = () => 1,
  context: ProductionContext = {},
): ProductionTickResult {
  // 1) 累加 raw output / upkeep（不含 country modifier，但已应用相邻加成）
  const { rawOutput, rawUpkeep, buildingDetails, modTable } = accumulateRawProduction(
    buildings, defLookup, buildingFactor, modifiers, context, prevCarry, true,
  );

  // 2) 对每种资源：计算 effective output / upkeep，得到 net delta（带分数累加器）
  const deltas: Partial<Record<ResourceId, number>> = {};
  const detail: Partial<Record<ResourceId, { rawOutput: number; rawUpkeep: number; net: number }>> = {};
  const fractionalCarry: Partial<Record<ResourceId, number>> = {};

  for (let i = 0; i < RESOURCE_IDS.length; i++) {
    const r = RESOURCE_IDS[i]!;
    const ro = rawOutput[r] ?? 0;
    const ru = rawUpkeep[r] ?? 0;
    const carryIn = prevCarry[r] ?? 0;
    if (ro === 0 && ru === 0 && carryIn === 0) continue;

    const effOutput = ro * modTable.outputMul[r]! + modTable.outputAdd[r]!;
    const effUpkeep = ru * modTable.consumptionMul[r]! + modTable.consumptionAdd[r]!;

    // 分数累加器：把 carryIn 加进 raw net，向 0 截断取整为本 tick delta，剩下作为下次 carry
    const rawNet = effOutput - effUpkeep + carryIn;
    const intNet = Math.trunc(rawNet);
    const carryOut = rawNet - intNet;
    if (intNet !== 0) deltas[r] = intNet;
    if (Math.abs(carryOut) > 1e-9) fractionalCarry[r] = carryOut;
    detail[r] = { rawOutput: ro, rawUpkeep: ru, net: intNet };
  }

  return { deltas, detail, fractionalCarry, buildingDetails };
}

/** 便利函数：把 ProductionTickResult.deltas 加到一个现有 ResourceBag（用于 dry-run / UI 预览）。 */
export function applyDeltasToBag(bag: ResourceBag, deltas: Partial<Record<ResourceId, number>>): ResourceBag {
  const out: ResourceBag = { ...bag };
  for (let i = 0; i < RESOURCE_IDS.length; i++) {
    const r = RESOURCE_IDS[i]!;
    const d = deltas[r];
    if (d === undefined || d === 0) continue;
    out[r] = (out[r] ?? 0) + d;
  }
  return out;
}

/** 供需面板的单行数据（P1 信息可视化）。 */
export interface DailyRateRow {
  /** 日产：建筑产出 × 相邻加成 × 阶层折扣 × country 产出 modifier（浮点，展示时取 1 位小数） */
  produced: number;
  /** 日耗：建筑维护 + 原料消耗（× country 消耗 modifier）+ 人口口粮/布/铜/金 */
  consumed: number;
  /** 净变化 = produced - consumed（正盈负亏） */
  net: number;
}

/** 人口阶层每日口粮/衣甲/俸钱消耗（computeClassConsumption 的口径子集）。 */
export interface PopulationDailyConsumption {
  grain: number;
  cloth: number;
  bronze: number;
  gold: number;
}

/**
 * P1 信息可视化：算「每日出入」快照（纯读、无副作用、不碰分数累加器）。
 *
 * 与 computeProductionTick 完全同源（同一 accumulateRawProduction + 同一 country modifier），
 * 另把人口阶层消费（computeClassConsumption：粮/布/铜/金）并入 consumed——让 HUD 供需面板
 * 看到的净变化与真实每日资源曲线一致（生产 tick 不含人口口粮，口粮在饥荒阶段另扣）。
 *
 * 设计（七游戏调研 P1）：生产面板即主战场（戴森球/纪元 1800 供需表）——玩家随时能看
 * 「每种资源每天进多少、出多少、是盈是亏」，瓶颈一眼可见。
 */
export function computeDailyRates(
  buildings: readonly BuildingInstance[],
  defLookup: (defId: string) => BuildingDef | undefined,
  modifiers: readonly ModifierInstance[],
  populationConsumption: PopulationDailyConsumption,
  buildingFactor: (defId: string) => number = () => 1,
  context: ProductionContext = {},
): Partial<Record<ResourceId, DailyRateRow>> {
  const { rawOutput, rawUpkeep, modTable } = accumulateRawProduction(
    buildings, defLookup, buildingFactor, modifiers, context, context.fractionalCarry, false,
  );

  const out: Partial<Record<ResourceId, DailyRateRow>> = {};
  for (let i = 0; i < RESOURCE_IDS.length; i++) {
    const r = RESOURCE_IDS[i]!;
    const ro = rawOutput[r] ?? 0;
    const ru = rawUpkeep[r] ?? 0;
    const effOutput = ro * modTable.outputMul[r]! + modTable.outputAdd[r]!;
    const effUpkeep = ru * modTable.consumptionMul[r]! + modTable.consumptionAdd[r]!;

    const popConsume = r === 'grain' ? populationConsumption.grain
      : r === 'cloth' ? populationConsumption.cloth
      : r === 'bronze' ? populationConsumption.bronze
      : r === 'gold' ? populationConsumption.gold
      : 0;
    const produced = effOutput;
    const consumed = effUpkeep + popConsume;
    const net = produced - consumed;
    // 产耗双零的行不展示（面板只列有动静的资源，避免噪音）
    if (Math.abs(produced) < 1e-9 && Math.abs(consumed) < 1e-9) continue;
    out[r] = { produced, consumed, net };
  }
  return out;
}

/** 符号对称取整（c1012-04/c1004-19 三件套②）：half-away-from-zero——
 * Math.round 向 +∞（-0.5→-0）造成负半位吃零（-0.05→'0'）；symRound -0.05→'-0.1'。 */
function symRound(x: number): number {
  return x < 0 ? -Math.round(-x) : Math.round(x);
}

/** 格式化速率展示：整数去小数、非整数保留 1 位（如 0.4/日、12/日）。
 * 三件套（c1004-19 选型；①c1006-02 已落闸／②③c1012-04 同笔补齐）：
 * ① isFinite 闸——非有限值渲染 '—'；
 * ② symRound 半位对称——负半位不再向 +∞ 吃零；
 * ③ 幅值上限——|v| ≥ 1e21（上溢字面形态，c1004-19 第三盲点）同渲染 '—'。 */
export function formatRate(v: number): string {
  if (!Number.isFinite(v) || Math.abs(v) >= 1e21) return '—';
  const rounded = symRound(v * 10) / 10;
  if (Math.abs(rounded - Math.round(rounded)) < 1e-9) return String(Math.round(rounded));
  return rounded.toFixed(1);
}
