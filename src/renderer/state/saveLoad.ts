import type { GameState, GameStore } from './gameStore';
import { SETTLEMENT_DEFS } from '../data/settlements';
import type { SettlementState, SettlementId } from '../data/settlements';
import type { ResourceId } from '../data/resourceRegistry';
import type { BuildingInstance, BuildingStatus, BuildingTier, ModifierInstance, NpcCountryState, WarStatus } from '../data/schema';
import { makeInitialNpcStates } from '../data/npcCountries';
import type { WorldMap, MapTile, ResourceNode } from '../data/mapSchema';
import { isValidTerrain, isValidResourceNodeKind } from '../data/mapSchema';
import { DEFAULT_MAP_SIZE, generateMap } from './mapGen';
import type { PopulationClasses, ConversionOrder, PopulationClass } from '../data/populationClass';
import { createDefaultPopulation, POPULATION_CLASSES } from '../data/populationClass';
import { type FactionState, createFactionState } from './factionSystem';
import type { MegaProjectProgress } from './megaProjectSystem';
import type { GeneralState } from '../data/generals';
import type { ActiveExpedition, DefenseAlert } from '../data/military';
import { clampSentiment } from './publicSentiment';
import { WARINESS_BASELINE, clampWariness } from './wariness';
import type { RelicSite } from './relicSystem';
import { JIT_HINTS } from '../data/jitHints';
import { readFounding, type SaveMeta, type SaveSlotPreview, type SaveSource, type SaveWriteResult } from '../../shared/saveMeta';
import type { SaveExportResult } from '../../shared/saveExportResult';
import type { SaveImportResult } from '../../shared/saveImportResult';
import { isValidTradeRoute } from './tradeRouteSystem';
import { employedLaborOf } from './domains/populationDomain';
import { validateModifierInstance } from '../data/modifierValidator';
import { MAX_CALENDAR_DAY } from './calendar';

export type { SaveMeta } from '../../shared/saveMeta';

export const SAVE_SCHEMA_VERSION = 13;

/** c919-04 TODO①：currentDay 存档上界——沙盒长期基准 HORIZON_DAYS=720 的 5 倍护栏；损坏档拒载。 */
export const MAX_SAVE_CURRENT_DAY = MAX_CALENDAR_DAY;

export class SaveLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SaveLoadError';
  }
}

export interface SerializedSave {
  schemaVersion: number;
  savedAt: number;
  state: {
    settlements?: (Omit<SettlementState, 'worldMap'> & { worldMap: WorldMap & { roadsRle?: number[][] } })[];
    activeSettlementId?: SettlementId;
    tradeRoutes?: GameState['tradeRoutes'];
    resources: Partial<Record<ResourceId, number>>;
    buildings: BuildingInstance[];
    policies: { id: string; adopted: boolean }[];
    activeModifiers: ModifierInstance[];
    activeDecrees: { id: string; currentStage: number; daysElapsed: number }[];
    eventHistory: string[];
    pendingEventId?: string | null;
    pendingEventDayStart?: number | null;
    productionCarry?: Partial<Record<ResourceId, number>>;
    tutorialStepId: string | null;
    seenJitHints?: string[];
    lastEventDay?: number;
    lastPlayerActionDay?: number;
    lastSeenTimestamp: number;
    currentDay: number;
    rngSeed: number;
    speed: 0 | 1 | 2 | 3;
    worldMap?: WorldMap & { roadsRle?: number[][] };
    /** v0.9：面板折叠态。旧存档没此字段时 deserialize 会兜底为 {left:false, right:false} */
    panelCollapsed?: { left: boolean; right: boolean };
    /** v1.0 #2：已完成的 decree id 列表。旧存档没此字段时 deserialize 兜底为 []（链路 decree 视为未解锁） */
    completedDecreeIds?: string[];
    /** v1.0 #6：NPC 邦国动态状态。旧存档没此字段时 deserialize 用 makeInitialNpcStates() 兜底 */
    npcCountries?: NpcCountryState[];
    /** v1.0 #6：玩家 morale (0..100, default 50)、militaryPower (0..500, default 30) */
    playerMorale?: number;
    playerMilitaryPower?: number;
    /** A1：怨愤（0..100, default 0）与上次民怨警示日（null=从未） */
    publicWrath?: number;
    lastWrathDemandDay?: number | null;
    /** B1：列国警惕值（0..100, default 20）与最近原因 */
    worldWariness?: number;
    lastWarinessReason?: string | null;
    /** B2：上次宣传日（7 日冷却用） */
    lastPropagandaDay?: number | null;
    /** C1：古迹点（旧档无此字段 → 空数组） */
    relicSites?: RelicSite[];
    /** C2：终局日期字段（旧档 null） */
    endgameAscendDay?: number | null;
    endgameLastWaveDay?: number | null;
    endgameWavesSurvived?: number;
  /** P2 通牒到期日（可选，旧档缺省） */
  wrathUltimatumEndDay?: number | null;
    /** Phase1 国格阶梯（旧存档缺则兜底 0 / false） */
    grade?: number;
    gradeReached?: number;
    tianxiaAcknowledged?: boolean;
    /** Phase1 低谷危机计数器（旧存档缺则兜底 0 / false） */
    dualZeroDays?: number;
    crisisActive?: boolean;
    crisisRecoverDays?: number;
    /** Phase1 模式（旧存档缺则兜底 'sandbox'） */
    mode?: 'sandbox' | 'story';
    founding?: GameState['founding'];
    /** Phase1 人口增长小数残差（旧存档缺则兜底 0） */
    populationCarry?: number;
    populationTrend?: GameState['populationTrend'];
    /** §7 危机次数（防刷递增） */
    crisisCount?: number;
    /** §7 附庸于哪个 NPC（null=独立） */
    vassalOf?: string | null;
    /** Phase2 故事 storyFlags（sandbox 存档为 null/缺省） */
    storyFlags?: {
      chapter?: number;
      unifyPath?: 'martial' | 'cultural' | null;
      unified?: boolean;
      powerAxis?: number;
      resourceAxis?: number;
      storyEventsTriggered?: string[];
      chapterStartDay?: number;
      ending?: 'gong' | 'jia' | 'huo' | null;
    } | null;
    /** B-0：人口阶层分布（旧存档无→全归farmer） */
    populationClasses?: PopulationClasses;
    /** B-0：阶层转化队列 */
    conversionQueue?: ConversionOrder[];
    /** B-0：缺粮连续天数 */
    grainNegativeDays?: number;
    /** B-4.1：阶层博弈状态 */
    factionState?: FactionState;
    /** B-4.2：巨型工程进度 */
    megaProjects?: MegaProjectProgress[];
    /** B-4.3：已选互斥国策 */
    exclusivePolicies?: string[];
    /** B-2：已招募将领（P4） */
    generals?: GeneralState[];
    /** B-1：进行中出征（P4） */
    activeExpeditions?: ActiveExpedition[];
    /** B-1：来犯预警（P4） */
    defenseAlerts?: DefenseAlert[];
  };
}

type MigrationFn = (old: unknown) => unknown;
const migrations: Partial<Record<number, MigrationFn>> = {
  1: (blob) => {
    const data = blob as { schemaVersion: number; state: Record<string, unknown> };
    const s = data.state;
    const people = (s['resources'] as Record<string, number>)?.['people'] ?? 0;
    s['populationClasses'] = createDefaultPopulation(people);
    s['conversionQueue'] = [];
    s['grainNegativeDays'] = 0;
    data.schemaVersion = 2;
    return data;
  },
  2: (blob) => {
    const data = blob as { schemaVersion: number; state: Record<string, unknown> };
    const s = data.state;
    s['factionState'] = createFactionState();
    s['megaProjects'] = [];
    s['exclusivePolicies'] = [];
    data.schemaVersion = 3;
    return data;
  },
  3: (blob) => {
    // A1 双轴民心：新增怨愤与警示冷却字段，旧存档给安全初值
    const data = blob as { schemaVersion: number; state: Record<string, unknown> };
    const s = data.state;
    s['publicWrath'] = 0;
    s['lastWrathDemandDay'] = null;
    data.schemaVersion = 4;
    return data;
  },
  4: (blob) => {
    // B1 列国警惕值：旧档给基线 20 / 无原因
    const data = blob as { schemaVersion: number; state: Record<string, unknown> };
    const s = data.state;
    s['worldWariness'] = WARINESS_BASELINE;
    s['lastWarinessReason'] = null;
    data.schemaVersion = 5;
    return data;
  },
  5: (blob) => {
    // B2 影响力：新增名望与宣传冷却字段，旧档给 null
    const data = blob as { schemaVersion: number; state: Record<string, unknown> };
    const s = data.state;
    s['lastPropagandaDay'] = null;
    data.schemaVersion = 6;
    return data;
  },
  6: (blob) => {
    // C1 古迹链：旧档无古迹点
    const data = blob as { schemaVersion: number; state: Record<string, unknown> };
    const s = data.state;
    s['relicSites'] = [];
    data.schemaVersion = 7;
    return data;
  },
  7: (blob) => {
    // C2 终局波次：旧档未登顶/未放波
    const data = blob as { schemaVersion: number; state: Record<string, unknown> };
    const s = data.state;
    s['endgameAscendDay'] = null;
    s['endgameLastWaveDay'] = null;
    data.schemaVersion = 8;
    return data;
  },
  8: (blob) => {
    // P2 通牒：旧档无民愤通牒
    const data = blob as { schemaVersion: number; state: Record<string, unknown> };
    const s = data.state;
    s['wrathUltimatumEndDay'] = null;
    data.schemaVersion = 9;
    return data;
  },
  9: (blob) => {
    // M1-B: blueprint is a new status; existing buildings retain their exact state.
    const data = blob as { schemaVersion: number };
    data.schemaVersion = 10;
    return data;
  },
  10: (blob) => {
    const data = blob as { schemaVersion: number };
    // Absent roads are the empty layer, preserving every legacy map tile.
    data.schemaVersion = 11;
    return data;
  },
  11: (blob) => {
    const data = blob as { schemaVersion: number; state: Record<string, unknown> };
    if (data.state && typeof data.state === 'object') {
      const s = data.state;
      s['settlements'] = [{ id: 'capital', name: SETTLEMENT_DEFS.capital.name, biome: 'heartland', unlocked: true,
        worldMap: s['worldMap'], buildings: s['buildings'] ?? [], localStockpile: {},
        productionCarry: s['productionCarry'] ?? {}, populationCarry: s['populationCarry'] ?? 0 }];
      s['activeSettlementId'] = 'capital';
    }
    data.schemaVersion = 12;
    return data;
  },
  12: (blob) => {
    const data = blob as { schemaVersion: number; state: Record<string, unknown> };
    if (data.state && typeof data.state === 'object') data.state['tradeRoutes'] = [];
    data.schemaVersion = 13;
    return data;
  },
};

function runMigrations(blob: unknown, fromVersion: number): unknown {
  let current = blob;
  let version = fromVersion;
  while (version < SAVE_SCHEMA_VERSION) {
    const migrate = migrations[version];
    if (!migrate) {
      // c922-104：断链定位补到「实际缺的档位」——version 是本次查表缺的 migrations[N]，
      // fromVersion 是档案自带版本；链中段断档时两者并不相同（如 v2 档缺 migrations[7]，
      // 旧串只报 “from schema version 2” 会误导定位）。控制流一字未动，仅改消息拼装，
      // 字段口径与 future-version 对齐：主句报原始档，括号给「缺何档 + 当前何版」。
      throw new SaveLoadError(
        `[saveLoad] No migration path from schema version ${fromVersion} to ${SAVE_SCHEMA_VERSION} ` +
          `(missing: migrations[${version}], current: ${SAVE_SCHEMA_VERSION})`,
      );
    }
    current = migrate(current);
    version++;
  }
  return current;
}

// Deep-validates a worldMap blob from disk. Bad terrain strings, non-boolean buildable,
// NaN positions etc. would otherwise crash the renderer mid-frame later.
function validateWorldMap(raw: unknown): WorldMap {
  if (typeof raw !== 'object' || raw === null) {
    throw new SaveLoadError('[saveLoad] worldMap is malformed (not an object)');
  }
  const wm = raw as Record<string, unknown>;
  if (!Number.isInteger(wm['width']) || (wm['width'] as number) <= 0) {
    throw new SaveLoadError('[saveLoad] worldMap.width must be a positive integer');
  }
  if (!Number.isInteger(wm['height']) || (wm['height'] as number) <= 0) {
    throw new SaveLoadError('[saveLoad] worldMap.height must be a positive integer');
  }
  if (!Number.isFinite(wm['seed'])) {
    throw new SaveLoadError('[saveLoad] worldMap.seed must be a finite number');
  }
  if (!Array.isArray(wm['tiles'])) {
    throw new SaveLoadError('[saveLoad] worldMap.tiles must be an array');
  }
  if (!Array.isArray(wm['resourceNodes'])) {
    throw new SaveLoadError('[saveLoad] worldMap.resourceNodes must be an array');
  }
  const width = wm['width'] as number;
  const height = wm['height'] as number;
  const rawTiles = wm['tiles'] as unknown[];
  if (rawTiles.length !== width * height) {
    throw new SaveLoadError(
      `[saveLoad] worldMap.tiles.length=${rawTiles.length} does not match width*height=${width * height}`,
    );
  }
  const tiles: MapTile[] = [];
  for (let i = 0; i < rawTiles.length; i++) {
    const t = rawTiles[i];
    if (typeof t !== 'object' || t === null) {
      throw new SaveLoadError(`[saveLoad] worldMap.tiles[${i}] is not an object`);
    }
    const rec = t as Record<string, unknown>;
    if (typeof rec['terrain'] !== 'string' || !isValidTerrain(rec['terrain'])) {
      throw new SaveLoadError(`[saveLoad] worldMap.tiles[${i}].terrain is not a valid terrain`);
    }
    if (typeof rec['buildable'] !== 'boolean') {
      throw new SaveLoadError(`[saveLoad] worldMap.tiles[${i}].buildable must be boolean`);
    }

    tiles.push({
      terrain: rec['terrain'],
      buildable: rec['buildable'],
    });
  }
  const rawNodes = wm['resourceNodes'] as unknown[];
  const resourceNodes: ResourceNode[] = [];
  for (let i = 0; i < rawNodes.length; i++) {
    const n = rawNodes[i];
    if (typeof n !== 'object' || n === null) {
      throw new SaveLoadError(`[saveLoad] worldMap.resourceNodes[${i}] is not an object`);
    }
    const rec = n as Record<string, unknown>;
    if (typeof rec['kind'] !== 'string' || !isValidResourceNodeKind(rec['kind'])) {
      throw new SaveLoadError(`[saveLoad] worldMap.resourceNodes[${i}].kind is not a valid kind`);
    }
    const pos = rec['position'];
    if (typeof pos !== 'object' || pos === null) {
      throw new SaveLoadError(`[saveLoad] worldMap.resourceNodes[${i}].position is not an object`);
    }
    const posRec = pos as Record<string, unknown>;
    const px = posRec['x'];
    const py = posRec['y'];
    if (!Number.isInteger(px) || (px as number) < 0 || (px as number) >= width) {
      throw new SaveLoadError(`[saveLoad] worldMap.resourceNodes[${i}].position.x out of range`);
    }
    if (!Number.isInteger(py) || (py as number) < 0 || (py as number) >= height) {
      throw new SaveLoadError(`[saveLoad] worldMap.resourceNodes[${i}].position.y out of range`);
    }
    if (!Number.isFinite(rec['remaining']) || (rec['remaining'] as number) < 0) {
      throw new SaveLoadError(`[saveLoad] worldMap.resourceNodes[${i}].remaining must be a non-negative number`);
    }
    resourceNodes.push({
      kind: rec['kind'],
      position: { x: px as number, y: py as number },
      remaining: rec['remaining'] as number,
    });
  }
  const roads: number[] = [];
  if (wm['roadsRle'] !== undefined) {
    if (!Array.isArray(wm['roadsRle'])) throw new SaveLoadError('[saveLoad] worldMap.roadsRle must be an array');
    for (const run of wm['roadsRle']) {
      if (!Array.isArray(run) || run.length !== 2 || ![0, 1, 2].includes(run[0])
        || !Number.isSafeInteger(run[1]) || run[1] <= 0 || run[1] > width * height - roads.length) {
        throw new SaveLoadError('[saveLoad] worldMap.roadsRle has an invalid run');
      }
      for (let i = 0; i < run[1]; i++) roads.push(run[0]);
    }
    if (roads.length !== width * height) throw new SaveLoadError('[saveLoad] worldMap.roadsRle length mismatch');
  } else if (wm['roads'] !== undefined) {
    if (!Array.isArray(wm['roads']) || wm['roads'].length !== width * height) {
      throw new SaveLoadError('[saveLoad] worldMap.roads is malformed');
    }
    for (let i = 0; i < width * height; i++) {
      const value = wm['roads'][i];
      if (value !== 0 && value !== 1 && value !== 2) throw new SaveLoadError('[saveLoad] worldMap.roads is malformed');
      roads.push(value);
    }
  } else {
    roads.length = width * height;
    roads.fill(0);
  }
  return { width, height, tiles, resourceNodes, roads, seed: wm['seed'] as number };
}

export type SaveTilesCache = WeakMap<WorldMap['tiles'], string>;

function serializeMap(map: WorldMap): WorldMap & { roadsRle: number[][] } {
  const { roads, ...base } = map;
  const totalCells = map.width * map.height;
  let roadsRle: number[][];
  if (roads === undefined) {
    roadsRle = totalCells > 0 ? [[0, totalCells]] : [];
  } else {
    if (roads.length !== totalCells) {
      throw new SaveLoadError('[saveLoad] worldMap.roads is malformed');
    }
    roadsRle = [];
    let runVal = -1;
    let runLen = 0;
    for (let i = 0; i < totalCells; i++) {
      const value = roads[i];
      if (value !== 0 && value !== 1 && value !== 2) {
        throw new SaveLoadError('[saveLoad] worldMap.roads is malformed');
      }
      if (value === runVal) {
        runLen++;
      } else {
        if (runLen > 0) roadsRle.push([runVal, runLen]);
        runVal = value;
        runLen = 1;
      }
    }
    if (runLen > 0) roadsRle.push([runVal, runLen]);
  }
  return { ...base, roadsRle };
}

let spliceNonce = 0;

/** Stringify a SerializedSave while reusing cached JSON fragments for immutable worldMap.tiles arrays. */
export function stringifySerializedSave(save: SerializedSave, tilesCache?: SaveTilesCache): string {
  if (!tilesCache) return JSON.stringify(save);
  const nonce = (++spliceNonce).toString(36);
  const replacements: { token: string; json: string }[] = [];
  const maskMap = <T extends WorldMap>(wm: T): T => {
    const tiles = wm.tiles;
    let json = tilesCache.get(tiles);
    if (json === undefined) {
      json = JSON.stringify(tiles);
      tilesCache.set(tiles, json);
    }
    const idx = replacements.length;
    const raw = `\u0000__CG_TILES_${nonce}_${idx}__\u0000`;
    replacements.push({ token: JSON.stringify(raw), json });
    return { ...wm, tiles: raw as unknown as WorldMap['tiles'] };
  };
  const masked: SerializedSave = {
    ...save,
    state: {
      ...save.state,
      settlements: save.state.settlements?.map(s => ({ ...s, worldMap: maskMap(s.worldMap) })),
      worldMap: save.state.worldMap ? maskMap(save.state.worldMap) : save.state.worldMap,
    },
  };
  const skeleton = JSON.stringify(masked);
  if (replacements.length === 0) return skeleton;
  const parts: string[] = [];
  let cursor = 0;
  for (let i = 0; i < replacements.length; i++) {
    const { token, json } = replacements[i]!;
    const pos = skeleton.indexOf(token, cursor);
    if (pos < 0) return JSON.stringify(save);
    parts.push(skeleton.slice(cursor, pos), json);
    cursor = pos + token.length;
  }
  parts.push(skeleton.slice(cursor));
  return parts.join('');
}

export function serialize(state: Readonly<GameState>, savedAt: number = Date.now()): SerializedSave {
  // c1006-02（c1004-20 三选·推荐组合②）：存档前全资源 isFinite 终检——
  // 非 finite 记 warn（最终防线：保证落盘档干净；定位弱于 catch 处，属双保险位）。
  for (const [k, v] of Object.entries(state.resources)) {
    if (!Number.isFinite(v)) console.warn('[saveLoad] serialize: non-finite resource', k, v);
  }
  return {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt,
    state: {
      settlements: (state.settlements?.length ? state.settlements : [{
        id: 'capital' as const, name: SETTLEMENT_DEFS.capital.name, biome: 'heartland' as const, unlocked: true,
        worldMap: state.worldMap, buildings: state.buildings, localStockpile: {},
        productionCarry: state.productionCarry ?? {}, populationCarry: state.populationCarry,
      }]).map(settlement => ({ ...settlement,
        ...(settlement.id === 'capital' ? { localStockpile: state.resources, populationCarry: state.populationCarry ?? 0 } : {}),
        ...(settlement.id === (state.activeSettlementId ?? 'capital') ? {
          buildings: state.buildings, productionCarry: state.productionCarry ?? {},
        } : {}),
        worldMap: serializeMap(settlement.id === (state.activeSettlementId ?? 'capital')
          ? state.worldMap : settlement.worldMap),
      })),
      activeSettlementId: state.activeSettlementId ?? 'capital',
      tradeRoutes: structuredClone(state.tradeRoutes ?? []),
      resources: state.resources,
      buildings: state.buildings,
      policies: state.policies,
      activeModifiers: state.activeModifiers,
      activeDecrees: state.activeDecrees,
      eventHistory: state.eventHistory,
      pendingEventId: state.pendingEventId,
      pendingEventDayStart: state.pendingEventDayStart,
      productionCarry: state.productionCarry ?? {},
      tutorialStepId: state.tutorialStepId,
      seenJitHints: state.seenJitHints,
      lastEventDay: state.lastEventDay,
      lastPlayerActionDay: state.lastPlayerActionDay,
      lastSeenTimestamp: state.lastSeenTimestamp,
      currentDay: state.currentDay,
      rngSeed: state.rngSeed,
      speed: state.speed,
      worldMap: serializeMap(state.worldMap),
      panelCollapsed: state.panelCollapsed,
      completedDecreeIds: state.completedDecreeIds,
      npcCountries: state.npcCountries,
      playerMorale: state.playerMorale,
      playerMilitaryPower: state.playerMilitaryPower,
      publicWrath: state.publicWrath,
      lastWrathDemandDay: state.lastWrathDemandDay,
      worldWariness: state.worldWariness,
      lastWarinessReason: state.lastWarinessReason,
      lastPropagandaDay: state.lastPropagandaDay,
      relicSites: state.relicSites,
      endgameAscendDay: state.endgameAscendDay,
      endgameLastWaveDay: state.endgameLastWaveDay,
      ...(state.endgameWavesSurvived ? { endgameWavesSurvived: state.endgameWavesSurvived } : {}),
    wrathUltimatumEndDay: state.wrathUltimatumEndDay,
      grade: state.grade,
      gradeReached: state.gradeReached,
      tianxiaAcknowledged: state.tianxiaAcknowledged,
      dualZeroDays: state.dualZeroDays,
      crisisActive: state.crisisActive,
      crisisRecoverDays: state.crisisRecoverDays,
      mode: state.mode,
      ...(state.founding && { founding: { ...state.founding } }),
      populationCarry: state.populationCarry,
      ...(state.populationTrend?.day === state.currentDay ? { populationTrend: { ...state.populationTrend } } : {}),
      crisisCount: state.crisisCount,
      vassalOf: state.vassalOf,
      storyFlags: state.storyFlags ? {
        chapter: state.storyFlags.chapter,
        unifyPath: state.storyFlags.unifyPath,
        unified: state.storyFlags.unified,
        powerAxis: state.storyFlags.powerAxis,
        resourceAxis: state.storyFlags.resourceAxis,
        storyEventsTriggered: state.storyFlags.storyEventsTriggered,
        chapterStartDay: state.storyFlags.chapterStartDay,
        ending: state.storyFlags.ending,
      } : null,
      populationClasses: state.populationClasses,
      conversionQueue: state.conversionQueue,
      grainNegativeDays: state.grainNegativeDays,
      factionState: state.factionState,
      megaProjects: state.megaProjects,
      exclusivePolicies: state.exclusivePolicies,
      generals: state.generals,
      activeExpeditions: state.activeExpeditions,
      defenseAlerts: state.defenseAlerts,
    },
  };
}

// Loading, backup rotation, export and import must agree on what the next game
// tick can consume. Missing legacy fields get defaults, malformed ledgers do not.
function validateSimulationLists(s: SerializedSave['state']): void {
  if (s.eventHistory !== undefined && (!Array.isArray(s.eventHistory)
    || s.eventHistory.some(event => typeof event !== 'string'))) {
    throw new SaveLoadError('[saveLoad] eventHistory must be an array of strings');
  }
  if (s.policies !== undefined && (!Array.isArray(s.policies)
    || s.policies.some(p => !p || typeof p.id !== 'string' || typeof p.adopted !== 'boolean'))) {
    throw new SaveLoadError('[saveLoad] policies must contain valid policy records');
  }
  if (s.activeDecrees !== undefined && (!Array.isArray(s.activeDecrees)
    || s.activeDecrees.some(d => !d || typeof d.id !== 'string'
      || !Number.isInteger(d.currentStage) || d.currentStage < 0
      || !Number.isInteger(d.daysElapsed) || d.daysElapsed < 0))) {
    throw new SaveLoadError('[saveLoad] activeDecrees must contain valid progress records');
  }
  if (s.activeModifiers !== undefined) {
    if (!Array.isArray(s.activeModifiers)) throw new SaveLoadError('[saveLoad] activeModifiers must be an array');
    for (const [i, modifier] of s.activeModifiers.entries()) {
      try {
        validateModifierInstance(modifier);
      } catch {
        throw new SaveLoadError(`[saveLoad] activeModifiers[${i}] has invalid effects`);
      }
    }
  }
}

export function deserialize(blob: unknown, report?: { usedTownCopy: boolean }): GameState {
  if (typeof blob !== 'object' || blob === null) {
    throw new SaveLoadError('[saveLoad] Save data must be a non-null object');
  }
  const raw = blob as Record<string, unknown>;
  if (!('schemaVersion' in raw)) {
    throw new SaveLoadError('[saveLoad] Save data missing schemaVersion field');
  }
  const schemaVersion = raw['schemaVersion'] as number;
  if (typeof schemaVersion !== 'number' || !Number.isFinite(schemaVersion)) {
    throw new SaveLoadError('[saveLoad] schemaVersion must be a number');
  }
  if (schemaVersion > SAVE_SCHEMA_VERSION) {
    throw new SaveLoadError(
      `[saveLoad] Save created with future schema version ${schemaVersion} (current: ${SAVE_SCHEMA_VERSION})`,
    );
  }

  let migrated: unknown = blob;
  if (schemaVersion < SAVE_SCHEMA_VERSION) {
    migrated = runMigrations(blob, schemaVersion);
  }

  const data = migrated as { schemaVersion: number; state: SerializedSave['state'] };
  if (typeof data.state !== 'object' || data.state === null || Array.isArray(data.state)) {
    // 020c：缺 state 不再裸抛 TypeError，统一 SaveLoadError 通道
    throw new SaveLoadError('[saveLoad] Save data missing state field');
  }
  const s = data.state;

  // r5 B2（2026-09-27 用户裁决）：**载荷性字段缺失 = 拒载**，不再静默回填。
  // 旧行为（本文件 :413 回填 12345 ／ :453 回填 []）会让回放静默换轨——实测评测：
  // 删掉 rngSeed 后续跑事件流与真值不同（replaySnapshotContent.test.ts C2 组三条）。
  // 只对**当版**存档判缺；低版存档先走 runMigrations（迁移链负责补默认），不在此拦。
  if (schemaVersion === SAVE_SCHEMA_VERSION) {
    const missingLoadBearing = (['rngSeed', 'eventHistory'] as const).filter((k) => s[k] === undefined);
    if (missingLoadBearing.length > 0) {
      throw new SaveLoadError(
        `[saveLoad] Save missing load-bearing field(s): ${missingLoadBearing.join(', ')} ` +
          '(refusing to load: silent backfill would switch the replay track)',
      );
    }
  }

  validateSimulationLists(s);

  // clamp speed to the literal union 0|1|2|3; a corrupted save shouldn't be able to
  // smuggle in 99 or -1 and crash downstream code that assumes the union.
  const rawSpeed = s.speed;
  const speed: 0 | 1 | 2 | 3 = rawSpeed === 0 || rawSpeed === 1 || rawSpeed === 2 || rawSpeed === 3
    ? rawSpeed
    : 1;

  const rngSeed = typeof s.rngSeed === 'number' && Number.isFinite(s.rngSeed) ? s.rngSeed : 12345;

  // v12+ keeps the active map/buildings and national treasury twice. If a
  // top-level copy is absent, use its validated town record. Never substitute
  // a newly seeded map or empty stock when a complete copy survives.
  const towns = schemaVersion >= 12 && Array.isArray(s.settlements) ? s.settlements : undefined;
  if (schemaVersion >= 12 && s.activeSettlementId != null && !towns) {
    throw new SaveLoadError('[saveLoad] activeSettlementId requires settlement records');
  }
  if (towns && towns.length > 1 && s.activeSettlementId == null) {
    throw new SaveLoadError('[saveLoad] activeSettlementId is missing for multiple settlements');
  }
  const currentTown = towns?.find(town => town?.id === (s.activeSettlementId ?? 'capital'));
  const treasury = towns?.find(town => town?.id === 'capital')?.localStockpile;
  const mapSource = s.worldMap ?? currentTown?.worldMap;
  let worldMap: WorldMap;
  if (mapSource == null) {
    if (currentTown) throw new SaveLoadError('[saveLoad] missing active settlement worldMap');
    worldMap = generateMap({ width: DEFAULT_MAP_SIZE, height: DEFAULT_MAP_SIZE, seed: rngSeed });
    worldMap.roads = new Array<number>(worldMap.width * worldMap.height).fill(0);
  } else {
    worldMap = validateWorldMap(mapSource);
  }

  // Slice G hardening：buildings 必走 shape 校验（损坏 status/tier 会让 productionTick 静默不产出）
  const buildingSource = s.buildings === undefined ? currentTown?.buildings : s.buildings;
  const buildings = buildingSource === undefined && !currentTown ? [] : validateBuildingsArray(buildingSource);

  // p911r-40：resources shape 校验——必须是「有限数值」记录，异常统一 SaveLoadError
  const stored = (s.resources ?? treasury ?? {}) as Record<string, unknown>;
  if (
    typeof stored !== 'object' ||
    Array.isArray(stored) ||
    !Object.values(stored).every(v => typeof v === 'number' && Number.isFinite(v))
  ) {
    throw new SaveLoadError('[saveLoad] resources must be a record of finite numbers');
  }
  const rawResources = { ...stored } as GameState['resources'];
  // c1006-02（案②，主班 2026-10-06 拍板）：负库存历史档钳 0——照 constructionProgress
  // p911r-40 双段式先例（先 finite throw 后负值钳）。现行写路径不产负库存 ⇒ 钳制只服务
  // 历史遗物档（非法态归零即合法态）；一次性 console.warn 留观测（c1004-02 同味）。
  let negativeCount = 0;
  for (const [k, v] of Object.entries(rawResources)) {
    if ((v as number) < 0) {
      (rawResources as Record<string, number>)[k] = 0;
      negativeCount += 1;
    }
  }
  if (negativeCount > 0) {
    console.warn(
      `[saveLoad] resources 负库存钳 0（历史档遗物，共 ${negativeCount} 项）：` +
      '现行写路径不产负库存，钳制即修复到合法态',
    );
  }

  // reconstruct GameState, adding runtime-only defaults
  // c919-04 TODO①：currentDay [0, MAX_SAVE_CURRENT_DAY] 校验——损坏档拒载有明确错误面（材料单 c918-11）。
  const rawCurrentDay = s.currentDay ?? 0;
  if (
    typeof rawCurrentDay !== 'number' || !Number.isFinite(rawCurrentDay)
    || rawCurrentDay < 0 || rawCurrentDay > MAX_SAVE_CURRENT_DAY
  ) {
    throw new SaveLoadError(
      `[saveLoad] currentDay out of range: ${String(s.currentDay)} (allowed 0..${MAX_SAVE_CURRENT_DAY})`,
    );
  }
  const founding = readFounding(s.founding);
  const gameState: GameState = {
    settlements: [],
    activeSettlementId: s.activeSettlementId ?? 'capital',
    tradeRoutes: [],
    resources: rawResources as GameState['resources'],
    buildings,
    policies: s.policies ?? [],
    activeModifiers: s.activeModifiers ?? [],
    activeDecrees: s.activeDecrees ?? [],
    eventHistory: s.eventHistory ?? [],
    pendingEventId: s.pendingEventId ?? null,
    pendingEventDayStart: s.pendingEventDayStart ?? null,
    productionCarry: s.productionCarry ?? {},
    tutorialStepId: s.tutorialStepId ?? null,
    // c1007-29（c1007-10 遗留）：白名单 filter——删 JIT_HINTS 键后旧档残键（孤儿 trigger）
    // 若被保留，JitHintManager wouldSeen 判重会吞掉**新键**的首提示（同字符串碰撞面）或
    // 白白增长 seen 集。白名单两族：JIT_HINTS 在册 trigger ＋ hist_ 前缀谏言 id
    // （historianSystem 复用本字段存「只打扰一次」谏言，c1007-36 回归修正——首版漏该族
    // 曾误弃致谏言读档重播）。其余孤儿键落盘即弃。
    seenJitHints: Array.isArray(s.seenJitHints)
      ? s.seenJitHints.filter((x): x is string =>
          typeof x === 'string'
          && (Object.prototype.hasOwnProperty.call(JIT_HINTS, x) || x.startsWith('hist_')))
      : [],
    // DeepSeek 复审[major]：clamp 到 [0, currentDay]，防损坏存档把 lastEventDay 设超大导致事件永久不触发
    lastEventDay: typeof s.lastEventDay === 'number' ? Math.max(0, Math.min(s.lastEventDay, rawCurrentDay)) : 0,
    // c1007-30：旧档缺字段 backfill=currentDay（idleDays 从读档日起算，不虚增；新档照读+钳制）
    lastPlayerActionDay: typeof s.lastPlayerActionDay === 'number'
      ? Math.max(0, Math.min(s.lastPlayerActionDay, rawCurrentDay))
      : rawCurrentDay,
    lastSeenTimestamp: Math.max(0, finiteNum(s.lastSeenTimestamp, 0)),
    currentDay: rawCurrentDay,
    rngSeed,
    speed,
    worldMap,
    paused: false,
    // v0.9：旧存档没有 panelCollapsed —— 默认全展开，玩家可手动折叠
    panelCollapsed: (s.panelCollapsed && typeof s.panelCollapsed === 'object'
      && typeof (s.panelCollapsed as { left?: unknown }).left === 'boolean'
      && typeof (s.panelCollapsed as { right?: unknown }).right === 'boolean')
      ? { left: (s.panelCollapsed as { left: boolean }).left, right: (s.panelCollapsed as { right: boolean }).right }
      : { left: false, right: false },
    // v1.0 #2：已完成的 decree id 列表（旧存档无此字段 → 空数组，链路 decree 视为未解锁）
    completedDecreeIds: Array.isArray(s.completedDecreeIds)
      ? s.completedDecreeIds.filter((x): x is string => typeof x === 'string')
      : [],
    // v1.0 #6：NPC 邦国动态（旧存档无 → 用 makeInitialNpcStates() 兜底）
    npcCountries: Array.isArray(s.npcCountries) && s.npcCountries.length > 0
      ? validateNpcCountriesArray(s.npcCountries)
      : makeInitialNpcStates(),
    playerMorale: typeof s.playerMorale === 'number' && Number.isFinite(s.playerMorale)
      ? Math.max(0, Math.min(100, s.playerMorale))
      : 50,
    publicWrath: clampSentiment(typeof s.publicWrath === 'number' ? s.publicWrath : 0),
    lastWrathDemandDay: typeof s.lastWrathDemandDay === 'number' && Number.isFinite(s.lastWrathDemandDay)
      ? Math.max(0, Math.floor(s.lastWrathDemandDay))
      : null,
    worldWariness: clampWariness(typeof s.worldWariness === 'number' ? s.worldWariness : WARINESS_BASELINE),
    lastWarinessReason: typeof s.lastWarinessReason === 'string' ? s.lastWarinessReason : null,
    lastPropagandaDay: typeof s.lastPropagandaDay === 'number' && Number.isFinite(s.lastPropagandaDay)
      ? Math.max(0, Math.floor(s.lastPropagandaDay))
      : null,
    relicSites: Array.isArray(s.relicSites)
      ? (s.relicSites as unknown[]).filter((r): r is RelicSite => {
        const o = r as Partial<RelicSite>;
        return !!o && typeof o.id === 'string' && typeof o.chainId === 'string'
          && typeof o.name === 'string' && typeof o.position?.x === 'number'
          && typeof o.position?.y === 'number';
      }).map(r => ({
        id: r.id,
        chainId: r.chainId,
        name: r.name,
        position: { x: Math.floor(r.position.x), y: Math.floor(r.position.y) },
        stage: Math.max(0, Math.min(2, Number.isFinite(r.stage) ? Math.floor(r.stage) : 0)),
        done: r.done === true,
      }))
      : [],
    endgameAscendDay: typeof s.endgameAscendDay === 'number' && Number.isFinite(s.endgameAscendDay)
      ? Math.max(0, Math.floor(s.endgameAscendDay))
      : null,
    endgameLastWaveDay: typeof s.endgameLastWaveDay === 'number' && Number.isFinite(s.endgameLastWaveDay)
      ? Math.max(0, Math.floor(s.endgameLastWaveDay))
      : null,
    endgameWavesSurvived: typeof s.endgameWavesSurvived === 'number'
      && Number.isSafeInteger(s.endgameWavesSurvived) && s.endgameWavesSurvived > 0
      ? s.endgameWavesSurvived : 0,
    // P2 通牒：number 且有限 → 取整；否则 null（旧档/损坏兜底）
    wrathUltimatumEndDay: typeof s.wrathUltimatumEndDay === 'number' && Number.isFinite(s.wrathUltimatumEndDay)
      ? Math.max(0, Math.floor(s.wrathUltimatumEndDay))
      : null,
    playerMilitaryPower: typeof s.playerMilitaryPower === 'number' && Number.isFinite(s.playerMilitaryPower)
      ? Math.max(0, Math.min(500, s.playerMilitaryPower))
      : 30,
    // Phase1 国格阶梯（旧存档无 → 0；clamp 0..5；gradeReached 不低于 grade）
    grade: clampGrade(finiteNum(s.grade, 0)),
    gradeReached: Math.max(clampGrade(finiteNum(s.grade, 0)), clampGrade(finiteNum(s.gradeReached, 0))),
    tianxiaAcknowledged: s.tianxiaAcknowledged === true,
    // Phase1 低谷危机计数器（旧存档无 → 0 / false）
    dualZeroDays: Math.max(0, Math.floor(finiteNum(s.dualZeroDays, 0))),
    crisisActive: s.crisisActive === true,
    crisisRecoverDays: Math.max(0, Math.floor(finiteNum(s.crisisRecoverDays, 0))),
    // Phase1 模式（旧存档无 → sandbox）
    mode: s.mode === 'story' ? 'story' : 'sandbox',
    ...(founding && { founding }),
    // Phase1 人口增长残差（旧存档无 → 0）
    populationCarry: finiteNum(s.populationCarry, 0),
    // §7 危机次数 / 附庸
    crisisCount: Math.max(0, Math.floor(finiteNum(s.crisisCount, 0))),
    vassalOf: typeof s.vassalOf === 'string' ? s.vassalOf : null,
    // Phase2 故事 storyFlags（仅 story 存档有；sandbox → null）
    storyFlags: deserializeStoryFlags(s.storyFlags, s.mode === 'story', finiteNum(s.currentDay, 0)),
    // B-0 人口阶层（旧存档无 → 全归 farmer）
    populationClasses: deserializePopulationClasses(s.populationClasses, rawResources['people'] ?? 0),
    conversionQueue: deserializeConversionQueue(s.conversionQueue),
    grainNegativeDays: Math.max(0, Math.floor(finiteNum(s.grainNegativeDays, 0))),
    factionState: deserializeFactionState(s.factionState),
    megaProjects: deserializeMegaProjects(s.megaProjects),
    exclusivePolicies: Array.isArray(s.exclusivePolicies)
      ? s.exclusivePolicies.filter((x): x is string => typeof x === 'string')
      : [],
    // P4：军事/将领（旧存档无 → 空）。深拷贝防共享引用（含嵌套 config.units）+ 钳忠诚到 [0,100]。
    generals: Array.isArray(s.generals)
      ? s.generals.map(g => ({ id: String(g.id), loyalty: Math.max(0, Math.min(100, finiteNum(g.loyalty, 80))), deployed: !!g.deployed }))
      : [],
    activeExpeditions: deserializeActiveExpeditions(s.activeExpeditions),
    defenseAlerts: Array.isArray(s.defenseAlerts) ? s.defenseAlerts.map(a => ({ ...a })) : [],
  };
  // 旧档、过期或损坏的当日提示不影响实际人口和增长余数。
  const trend = s.populationTrend;
  if (trend && trend.day === gameState.currentDay && trend.day > 0 &&
      Number.isFinite(trend.rawNet) && Math.abs(trend.rawNet) <= 9999 &&
      ((trend.reason === 'grow' && trend.rawNet >= 0) ||
       (trend.reason === 'overflow' && trend.rawNet < 0) ||
       ((trend.reason === 'cap' || trend.reason === 'idle') && trend.rawNet === 0))) {
    gameState.populationTrend = { day: trend.day, reason: trend.reason, rawNet: trend.rawNet };
  }
  const rawSettlements = s.settlements ?? [{ id: 'capital', name: SETTLEMENT_DEFS.capital.name, biome: 'heartland' as const, unlocked: true, worldMap, buildings, localStockpile: {}, productionCarry: gameState.productionCarry, populationCarry: gameState.populationCarry }];
  if (!Array.isArray(rawSettlements) || rawSettlements.length === 0) {
    throw new SaveLoadError('[saveLoad] settlements must be a non-empty array');
  }
  const ids = new Set<string>();
  gameState.settlements = rawSettlements.map(rawSettlement => {
    if (!rawSettlement || typeof rawSettlement !== 'object') {
      throw new SaveLoadError('[saveLoad] settlement must be an object');
    }
    const settlement = rawSettlement;
    if (typeof settlement.id !== 'string' || !Object.prototype.hasOwnProperty.call(SETTLEMENT_DEFS, settlement.id) || ids.has(settlement.id)
      || typeof settlement.name !== 'string' || typeof settlement.unlocked !== 'boolean'
      || settlement.biome !== SETTLEMENT_DEFS[settlement.id].biome) {
      throw new SaveLoadError('[saveLoad] settlement identity is malformed');
    }
    ids.add(settlement.id);
    for (const [record, nonNegative] of [[settlement.localStockpile, true], [settlement.productionCarry, false]] as const) {
      if (!record || typeof record !== 'object' || Array.isArray(record)
        || !Object.values(record).every(v => typeof v === 'number' && Number.isFinite(v) && (!nonNegative || v >= 0))) {
        throw new SaveLoadError('[saveLoad] settlement stockpile/carry must contain finite numbers (stockpile must be non-negative)');
      }
    }
    if (settlement.populationCarry !== undefined &&
      (typeof settlement.populationCarry !== 'number' || !Number.isFinite(settlement.populationCarry)
        || settlement.populationCarry < 0)) {
      throw new SaveLoadError('[saveLoad] settlement populationCarry is malformed');
    }
    const active = settlement.id === gameState.activeSettlementId;
    const settlementMap = active && (schemaVersion < 12 || mapSource === settlement.worldMap)
      ? worldMap : validateWorldMap(settlement.worldMap);
    const settlementBuildings = active && buildingSource === settlement.buildings
      ? buildings : validateBuildingsArray(settlement.buildings);
    // Preserve the existing top-level editing API while validating both serialized copies.
    return { ...settlement,
      worldMap: active ? worldMap : settlementMap,
      buildings: active ? buildings : settlementBuildings,
      localStockpile: settlement.id === 'capital' ? gameState.resources : { ...settlement.localStockpile }, productionCarry: { ...settlement.productionCarry },
    };
  });
  const capital = gameState.settlements.find(settlement => settlement.id === 'capital');
  if (!capital?.unlocked) throw new SaveLoadError('[saveLoad] capital must exist and be unlocked');
  const active = gameState.settlements.find(settlement => settlement.id === gameState.activeSettlementId);
  if (!active || !active.unlocked) throw new SaveLoadError('[saveLoad] activeSettlementId must select an unlocked settlement');
  gameState.worldMap = active.worldMap;
  gameState.buildings = active.buildings;
  gameState.productionCarry = active.productionCarry;
  gameState.populationCarry = capital.populationCarry ?? gameState.populationCarry;
  gameState.tradeRoutes = deserializeTradeRoutes(s.tradeRoutes, gameState.settlements);
  // v1 尚无户籍；缺少户籍的旧档仍需修复建造扣空人口。必须在此处判定，
  // 因为默认户籍填充之后，运行时无法把缺字段与四个阶层确实为零区分开。
  const missingCensus = schemaVersion === 1 || POPULATION_CLASSES.some(cls => !Number.isFinite(s.populationClasses?.[cls]));
  if (missingCensus && (gameState.resources.people ?? 0) === 0
    && POPULATION_CLASSES.every(cls => gameState.populationClasses[cls] === 0)) {
    const employed = employedLaborOf(gameState.settlements.filter(town => town.unlocked).flatMap(town => town.buildings));
    if (employed > 0) {
      gameState.resources.people = employed;
      gameState.populationClasses = createDefaultPopulation(employed);
    }
  }
  if (report) report.usedTownCopy = !!currentTown &&
    (s.resources == null || s.worldMap == null || s.buildings === undefined);
  return gameState;
}

/** Cargo is escrowed at departure: preserve it exactly and never silently drop a broken route. */
function deserializeTradeRoutes(raw: unknown, settlements: SettlementState[]): GameState['tradeRoutes'] {
  if (!Array.isArray(raw)) throw new SaveLoadError('[saveLoad] tradeRoutes must be an array');
  const ids = new Set<string>();
  return raw.map((route: unknown, index) => {
    if (!isValidTradeRoute(route)) {
      throw new SaveLoadError(`[saveLoad] tradeRoutes[${index}] is malformed`);
    }
    if (ids.has(route.id)) throw new SaveLoadError(`[saveLoad] tradeRoutes[${index}] has a duplicate id`);
    ids.add(route.id);
    if (![route.fromId, route.toId].every(id => settlements.some(s => s.id === id && s.unlocked))) {
      throw new SaveLoadError(`[saveLoad] tradeRoutes[${index}] must reference unlocked settlements`);
    }
    return structuredClone(route);
  });
}

/** 反序列化 storyFlags：sandbox 存档或缺省 → null；story 存档逐字段兜底 clamp。
 *  chapterStartDay 缺失时默认取存档当前日（而非 0），避免重载后"已过 currentДay 天"误判瞬间连跳章。 */
function deserializeStoryFlags(
  raw: SerializedSave['state']['storyFlags'],
  isStory: boolean,
  currentDay: number,
): GameState['storyFlags'] {
  if (!isStory || raw === null || raw === undefined || typeof raw !== 'object') return null;
  const up = (raw as { unifyPath?: unknown }).unifyPath;
  return {
    chapter: Math.max(0, Math.min(7, Math.floor(finiteNum((raw as { chapter?: unknown }).chapter, 0)))),
    unifyPath: up === 'martial' || up === 'cultural' ? up : null,
    unified: (raw as { unified?: unknown }).unified === true,
    powerAxis: Math.max(-100, Math.min(100, finiteNum((raw as { powerAxis?: unknown }).powerAxis, 0))),
    resourceAxis: Math.max(-100, Math.min(100, finiteNum((raw as { resourceAxis?: unknown }).resourceAxis, 0))),
    // 截断上限防损坏/恶意存档塞超长数组导致加载 OOM
    storyEventsTriggered: Array.isArray((raw as { storyEventsTriggered?: unknown }).storyEventsTriggered)
      ? ((raw as { storyEventsTriggered: unknown[] }).storyEventsTriggered)
          .slice(0, 500).filter((x): x is string => typeof x === 'string')
      : [],
    chapterStartDay: Math.max(0, Math.floor(finiteNum((raw as { chapterStartDay?: unknown }).chapterStartDay, currentDay))),
    ending: (() => {
      const e = (raw as { ending?: unknown }).ending;
      return e === 'gong' || e === 'jia' || e === 'huo' ? e : null;
    })(),
  };
}

function deserializePopulationClasses(raw: unknown, totalPeople: number): PopulationClasses {
  if (raw === null || raw === undefined || typeof raw !== 'object') {
    return createDefaultPopulation(Math.max(0, Math.floor(totalPeople)));
  }
  const obj = raw as Record<string, unknown>;
  const result: PopulationClasses = { farmer: 0, worker: 0, soldier: 0, scholar: 0 };
  for (const cls of POPULATION_CLASSES) {
    const v = obj[cls];
    result[cls] = typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  }
  if (result.farmer + result.worker + result.soldier + result.scholar === 0 && totalPeople > 0) {
    result.farmer = Math.floor(totalPeople);
  }
  return result;
}

function deserializeConversionQueue(raw: unknown): ConversionOrder[] {
  if (!Array.isArray(raw)) return [];
  const validClasses = new Set<string>(POPULATION_CLASSES);
  const out: ConversionOrder[] = [];
  for (const item of raw.slice(0, 50)) {
    if (typeof item !== 'object' || item === null) continue;
    const o = item as Record<string, unknown>;
    if (!validClasses.has(o['from'] as string) || !validClasses.has(o['to'] as string)) continue;
    const count = o['count'];
    const days = o['daysRemaining'];
    if (typeof count !== 'number' || count <= 0 || !Number.isFinite(count)) continue;
    if (typeof days !== 'number' || days <= 0 || !Number.isFinite(days)) continue;
    out.push({
      from: o['from'] as PopulationClass,
      to: o['to'] as PopulationClass,
      count: Math.floor(count),
      daysRemaining: Math.floor(days),
    });
  }
  return out;
}

function deserializeFactionState(raw: unknown): FactionState {
  if (raw === null || raw === undefined || typeof raw !== 'object') return createFactionState();
  const o = raw as Record<string, unknown>;
  return {
    active: o['active'] === true,
    lastEventDay: typeof o['lastEventDay'] === 'number' ? Math.floor(o['lastEventDay'] as number) : -1,
    nextEventDay: typeof o['nextEventDay'] === 'number' ? Math.floor(o['nextEventDay'] as number) : -1,
    activeDemand: null,
    acceptedDemands: Array.isArray(o['acceptedDemands'])
      ? (o['acceptedDemands'] as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
    rejectedDemands: Array.isArray(o['rejectedDemands'])
      ? (o['rejectedDemands'] as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
  };
}

function deserializeMegaProjects(raw: unknown): MegaProjectProgress[] {
  if (!Array.isArray(raw)) return [];
  const out: MegaProjectProgress[] = [];
  for (const item of (raw as unknown[]).slice(0, 10)) {
    if (typeof item !== 'object' || item === null) continue;
    const o = item as Record<string, unknown>;
    if (typeof o['projectId'] !== 'string') continue;
    out.push({
      projectId: o['projectId'] as string,
      currentPhase: typeof o['currentPhase'] === 'number' ? Math.max(0, Math.floor(o['currentPhase'] as number)) : 0,
      daysRemaining: typeof o['daysRemaining'] === 'number' ? Math.max(0, Math.floor(o['daysRemaining'] as number)) : 0,
      completed: o['completed'] === true,
    });
  }
  return out;
}

/**
 * 20260925-120418-82c6：出征记录 shape 校验。
 * 旧实现 `s.activeExpeditions.map(e => ({ ...e, config: { ...e.config, units: { ...e.config.units } } }))`
 * 在坏档（元素缺 config / config 缺 units / 元素非对象）上抛**裸 TypeError**
 * （`Cannot read properties of undefined (reading 'units')`），绕开 020c 立起来的
 * SaveLoadError 统一通道——面板只会显示一句与存档无关的栈内话术，玩家无从定位是哪个槽哪条记录。
 * 口径：只补「拒载 + 下标定位」，合法档的**逐条深拷贝**语义（读入状态与 blob 不共享嵌套引用）一字未改。
 */
function deserializeActiveExpeditions(raw: unknown): ActiveExpedition[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new SaveLoadError('[saveLoad] activeExpeditions must be an array');
  }
  const out: ActiveExpedition[] = [];
  for (let i = 0; i < raw.length; i++) {
    const e = raw[i];
    if (typeof e !== 'object' || e === null || Array.isArray(e)) {
      throw new SaveLoadError(`[saveLoad] activeExpeditions[${i}] is not an object`);
    }
    const rec = e as Record<string, unknown>;
    const cfg = rec['config'];
    if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) {
      throw new SaveLoadError(`[saveLoad] activeExpeditions[${i}].config is missing or not an object`);
    }
    const units = (cfg as Record<string, unknown>)['units'];
    if (typeof units !== 'object' || units === null || Array.isArray(units)) {
      throw new SaveLoadError(`[saveLoad] activeExpeditions[${i}].config.units is missing or not an object`);
    }
    out.push({
      ...(e as ActiveExpedition),
      config: {
        ...(cfg as ActiveExpedition['config']),
        units: { ...(units as ActiveExpedition['config']['units']) },
      },
    });
  }
  return out;
}

const VALID_WAR_STATUS = new Set<WarStatus>(['peace', 'tension', 'war']);

/** 读一个有限数值字段，拒绝 NaN/Infinity（typeof 不过滤这两者，会绕过冷却或永久锁死）。 */
function finiteNum(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** 国格级钳制到 0..5 整数。 */
function clampGrade(v: number): number {
  return Math.max(0, Math.min(5, Math.floor(v)));
}

function validateNpcCountriesArray(arr: unknown): NpcCountryState[] {
  if (!Array.isArray(arr)) return makeInitialNpcStates();
  const out: NpcCountryState[] = [];
  for (const it of arr) {
    if (typeof it !== 'object' || it === null) continue;
    const o = it as Record<string, unknown>;
    if (typeof o['id'] !== 'string') continue;
    const ws = o['warStatus'];
    const warStatus: WarStatus = typeof ws === 'string' && VALID_WAR_STATUS.has(ws as WarStatus) ? (ws as WarStatus) : 'peace';
    out.push({
      id: o['id'] as string,
      stance: typeof o['stance'] === 'number' ? Math.max(-100, Math.min(100, o['stance'] as number)) : 0,
      militaryPower: typeof o['militaryPower'] === 'number' ? Math.max(0, Math.min(500, o['militaryPower'] as number)) : 50,
      renown: typeof o['renown'] === 'number' ? Math.max(0, Math.min(200, o['renown'] as number)) : 50,
      tradeRoute: o['tradeRoute'] === true,
      tradeCooldown: typeof o['tradeCooldown'] === 'number' ? Math.max(0, o['tradeCooldown'] as number) : 0,
      warStatus,
      // 向后兼容：旧存档只有共用的 lastActionDay。迁移时两路冷却都继承它——
      // 旧字段无法区分上次是出使还是兴师，故保守地两边都锁（至多一次性多等几日，
      // 不会产生"凭空解锁"漏洞）。NaN/Infinity 一律按 -1 处理。
      lastEnvoyDay: finiteNum(o['lastEnvoyDay'], finiteNum(o['lastActionDay'], -1)),
      lastWarDay: finiteNum(o['lastWarDay'], finiteNum(o['lastActionDay'], -1)),
      // Phase1 动态成长字段（旧存档无 → 兜底）
      allyIds: Array.isArray(o['allyIds']) ? (o['allyIds'] as unknown[]).filter((x): x is string => typeof x === 'string') : [],
      aggression: Math.max(0, Math.min(100, finiteNum(o['aggression'], 40))),
      lastActionDay: finiteNum(o['lastActionDay'], -1),
    });
  }
  return out.length > 0 ? out : makeInitialNpcStates();
}

const VALID_BUILDING_STATUS = new Set<BuildingStatus>(['blueprint', 'idle', 'constructing', 'working', 'paused', 'derelict']);
const VALID_BUILDING_TIER = new Set<BuildingTier>([1, 2, 3, 4]);

/**
 * Slice G hardening：deserialize 时校验 buildings 数组每条 shape。
 * tickDay/runProductionTick 假设 status/tier 字段合法；存档损坏让其沉默渗透
 * 会引发"建筑不产出但也不报错"的诡异 bug。
 */
function validateBuildingsArray(raw: unknown): BuildingInstance[] {
  if (!Array.isArray(raw)) {
    throw new SaveLoadError('[saveLoad] buildings must be an array');
  }
  const out: BuildingInstance[] = [];
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i];
    if (typeof b !== 'object' || b === null) {
      throw new SaveLoadError(`[saveLoad] buildings[${i}] is not an object`);
    }
    const rec = b as Record<string, unknown>;
    if (typeof rec['defId'] !== 'string' || rec['defId'].length === 0) {
      throw new SaveLoadError(`[saveLoad] buildings[${i}].defId must be a non-empty string`);
    }
    const pos = rec['position'];
    if (typeof pos !== 'object' || pos === null) {
      throw new SaveLoadError(`[saveLoad] buildings[${i}].position is not an object`);
    }
    const px = (pos as Record<string, unknown>)['x'];
    const py = (pos as Record<string, unknown>)['y'];
    if (!Number.isInteger(px) || !Number.isInteger(py)) {
      throw new SaveLoadError(`[saveLoad] buildings[${i}].position.{x,y} must be integers`);
    }
    if (typeof rec['status'] !== 'string' || !VALID_BUILDING_STATUS.has(rec['status'] as BuildingStatus)) {
      throw new SaveLoadError(`[saveLoad] buildings[${i}].status invalid: "${String(rec['status'])}"`);
    }
    if (typeof rec['tier'] !== 'number' || !VALID_BUILDING_TIER.has(rec['tier'] as BuildingTier)) {
      throw new SaveLoadError(`[saveLoad] buildings[${i}].tier invalid: "${String(rec['tier'])}"`);
    }
    const rawProgress = rec['constructionProgress'];
    if (typeof rawProgress !== 'number' || !Number.isFinite(rawProgress)) {
      throw new SaveLoadError(`[saveLoad] buildings[${i}].constructionProgress must be finite number`);
    }
    // p911r-40：钳制到 [0,100]（游戏语义为百分比，gameStore productionTick 同口径；越界值来自损坏档）
    const progress = Math.min(100, Math.max(0, rawProgress));
    if (!Array.isArray(rec['modifiers']) || (rec['modifiers'] as unknown[]).some(m => typeof m !== 'string')) {
      throw new SaveLoadError(`[saveLoad] buildings[${i}].modifiers must be array of string ids`);
    }
    // v0.9：upgradingTo 可选；若存在必须是非空字符串
    let upgradingTo: string | undefined;
    if (rec['upgradingTo'] !== undefined && rec['upgradingTo'] !== null) {
      if (typeof rec['upgradingTo'] !== 'string' || rec['upgradingTo'].length === 0) {
        throw new SaveLoadError(`[saveLoad] buildings[${i}].upgradingTo must be a non-empty string when present`);
      }
      upgradingTo = rec['upgradingTo'];
    }
    if (rec['status'] === 'blueprint' && (rawProgress !== 0 || upgradingTo !== undefined)) {
      throw new SaveLoadError(`[saveLoad] buildings[${i}] blueprint must have zero progress and no upgrade target`);
    }
    out.push({
      defId: rec['defId'],
      position: { x: px as number, y: py as number },
      status: rec['status'] as BuildingStatus,
      tier: rec['tier'] as BuildingTier,
      constructionProgress: progress,
      modifiers: rec['modifiers'] as string[],
      ...(upgradingTo !== undefined ? { upgradingTo } : {}),
    });
  }
  return out;
}

const VALID_SLOT_RE = /^[a-z0-9_-]{1,32}$/;

export function validateSlot(slot: string): void {
  if (!VALID_SLOT_RE.test(slot)) {
    throw new SaveLoadError(
      `[saveLoad] Invalid save slot name "${slot}": must match [a-z0-9_-]{1,32}`,
    );
  }
}

type ColonyApiShape = {
  saveGame(slot: string, json: string, revision?: string): Promise<SaveWriteResult>;
  previewSaveSlot?(slot: string): Promise<SaveSlotPreview>;
  readSaveGeneration?(slot: string, source: SaveSource, hash: string): Promise<string | null>;
  loadGame(slot: string): Promise<string | null>;
  /** c1006-08：坏档只读回退通道（preload 未更新形态下可选） */
  loadGameBak?(slot: string): Promise<string | null>;
  getSaveMeta(slot: string): Promise<SaveMeta | null>;
  exportSave(slot: string): Promise<SaveExportResult>;
  importSave(slot: string): Promise<SaveImportResult>;
};

function getColonyApi(): ColonyApiShape {
  return (globalThis as unknown as { window: { colonyApi: ColonyApiShape } }).window.colonyApi;
}

export class SavePreviewChanged extends SaveLoadError {
  constructor() { super('槽位内容已变化，未执行操作。请核对刷新后的进度。'); }
}

/** 旧 preload 仍走基本列表和原有读档回退，不用未经校验的版本号。 */
export function previewSlot(slot: string): Promise<SaveSlotPreview> | undefined {
  validateSlot(slot);
  const api = getColonyApi();
  return api.previewSaveSlot?.(slot);
}

export async function loadPreviewedGeneration(slot: string, source: SaveSource, hash: string): Promise<GameState> {
  validateSlot(slot);
  const api = getColonyApi();
  if (!api.readSaveGeneration) throw new SaveLoadError('当前环境不支持版本读取，请重新启动游戏');
  const raw = await api.readSaveGeneration(slot, source, hash);
  if (raw === null) throw new SavePreviewChanged();
  return deserialize(JSON.parse(raw));
}

export async function saveToSlot(slot: string, store: GameStore, revision?: string): Promise<void> {
  validateSlot(slot);
  const json = store.captureSaveJson(Date.now());
  // c922-103：写档链路与读档链路语义对齐——主进程 saveGame 返回 false 即写盘未成功，
  // 原先整行丢弃返回值会让保存失败静默；统一走 SaveLoadError 通道（消息含槽位名）。
  const api = getColonyApi();
  const written = revision === undefined ? await api.saveGame(slot, json) : await api.saveGame(slot, json, revision);
  if (written === 'changed') throw new SavePreviewChanged();
  if (written === false) {
    throw new SaveLoadError(`[saveLoad] Save to slot "${slot}" failed: storage layer wrote nothing`);
  }
  store.setLastSeenNow();
}

// c1006-08（坏档只读回退·保守形态）：读前一代 .bak 并走同一 deserialize 解析链。
// 只读语义：不提正、不覆盖坏档；.bak 缺失/不可解析 ⇒ null（UI 侧即停，不无限链）。
export async function loadFromSlotBak(slot: string): Promise<GameState | null> {
  validateSlot(slot);
  const api = getColonyApi();
  if (typeof api.loadGameBak !== 'function') return null;   // preload 未更新形态兜底
  const raw = await api.loadGameBak(slot);
  if (raw === null) return null;
  try {
    return deserialize(JSON.parse(raw));
  } catch (err) {
    console.warn(`[saveLoad] .bak 回退失败（slot=${slot}）：`, err);
    return null;
  }
}

export async function loadFromSlot(slot: string): Promise<GameState | null> {
  validateSlot(slot);
  const raw = await getColonyApi().loadGame(slot);
  if (raw === null) return null;
  // 020c：截断/损坏档不再裸抛 SyntaxError，统一 SaveLoadError 通道
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new SaveLoadError(
      `[saveLoad] Save file in slot "${slot}" is corrupted (not valid JSON): ${(err as Error).message}`,
    );
  }
  return deserialize(parsed);
}

/** 读取单个存档槽的元信息（不反序列化整份状态，供存档面板展示）。 */
export async function getSaveMeta(slot: string): Promise<SaveMeta | null> {
  validateSlot(slot);
  return getColonyApi().getSaveMeta(slot);
}

/** Export an on-disk snapshot without changing the active game or slot. */
export async function exportSaveFromSlot(slot: string): Promise<SaveExportResult> {
  validateSlot(slot);
  return getColonyApi().exportSave(slot);
}

/** Import into an empty on-disk slot without loading or changing the active game. */
export async function importSaveToSlot(slot: string): Promise<SaveImportResult> {
  validateSlot(slot);
  return getColonyApi().importSave(slot);
}
