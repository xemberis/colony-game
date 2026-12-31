import { SETTLEMENT_DEFS, type SettlementId, type SettlementState } from '../data/settlements';
import * as freight from './tradeRouteSystem';
import { warehouseLedger } from './warehouseLedger';
import type { ResourceBag } from '../data/resourceRegistry';
import { RESOURCE_IDS } from '../data/resourceRegistry';
import type { ResourceId, ModifierTargetKey } from '../data/resourceRegistry';
import type { ModifierInstance, BuildingDef, BuildingInstance, PolicyNode, RoyalDecree, CourtEvent, CourtEventContext, NpcCountryState } from '../data/schema';
import { makeInitialNpcStates, getNpcDef, selectNpcsForGame, makeRosterNpcStates } from '../data/npcCountries';
import {
  tryTrade,
  trySendEnvoy,
  tryDeclareWar,
  type DiplomacyResult,
} from './diplomacySystem';
import type { WorldMap } from '../data/mapSchema';
import { validateModifierInstance } from '../data/modifierValidator';
import { getBuildingDef } from '../data/buildingRegistry';
import { dayToCalendar, SEASON_NAMES, MAX_CALENDAR_DAY } from './calendar';
import type { RoadCell } from './roadPath';
import { computeElegance, tileElegance } from './eleganceSystem';
import { computeRoadNetwork } from './roadNetwork';
import { classNeedsSnapshot, classNeedsSnapshotFromWorking, type ClassNeedState } from './classNeeds';
import { farmYieldAt, planFarms } from './farmPlan';
import { evaluateHousing, housingCoverage, housingTarget, isAdvancedHousing } from './housingEvolution';
import { planRoadBatch, roadUndoBlocker, stoneDebit, type RoadBatchPreview, type RoadBatchResult, type RoadEdit } from './roadPlacement';
import { aabbOverlap, canPlace, canPlaceFootprint } from './placementSystem';
import { meetsTerrainPlacement } from './terrainOutput';
import type { MapBounds, PlacementResult } from './placementSystem';
import { DEFAULT_MAP_SIZE, generateMap } from './mapGen';
import { serialize, stringifySerializedSave, type SaveTilesCache } from './saveLoad';
import { WorldMapAccessor } from './worldMap';
import type { DailyRateRow, ProductionTickResult } from './productionSystem';
// c1023-01：域一（经济/资源）逻辑外迁——纯计算件收进 domains/resourceDomain，GameStore 保持薄委托
import {
  RESOURCE_CAP_BASE, resourceCapFor, clampResourceValue, applyResourceDeltas, dailyRatesSnapshot, type DailyRatesInput,
  planStockDeposit,
} from './domains/resourceDomain';
// c1023-02：域二（人口/社会）逻辑外迁——纯计算件收进 domains/populationDomain，GameStore 保持薄委托
import {
  housingCapFor, employedLaborOf, routeLaborOf, idleLaborOf, recruitToClasses, shrinkClasses,
  tryStartConversion, populationTickStep, starvationTickStep, type PopulationTickOutcome,
} from './domains/populationDomain';
// c1023-03：域三（军事/外交）逻辑外迁——纯计算件收进 domains/militaryDomain，GameStore 保持薄委托
import {
  availableSoldiersOf, militaryPowerOf, bestDefenseUnit, diplomacyDayTick,
  clampNpcVitals, diplomacyRenownModifier, diplomacyWarinessAdjust,
} from './domains/militaryDomain';
// c1023-04：域四（建设/生产）逻辑外迁——纯计算件收进 domains/constructionDomain，GameStore 保持薄委托
import {
  buildingUnlocked, buildingUnlockInfo, policyUnlocked, normalizeUpgradeTargets,
  costUnaffordable, chargeBuildingCost, buildingRefundDeltas, cedableBuildings as cedableWorkingBuildings,
  constructionSpeedMultiplier, advanceConstruction, productionTick as productionTickCore, relocationCost,
  planBlueprintBatch, type UnlockInput, type BlueprintBatchPreview,
} from './domains/constructionDomain';
import { offlineDeposit, settleOfflineReward, type OfflineReport } from './offlineReward';
// c1023-05：域五（回合/系统）逻辑外迁——纯计算件收进 domains/turnDomain，GameStore 保持薄委托
import {
  expireModifiersStep, seasonTransitionStep, advanceDecrees,
  computeCountryMetrics, buildGradeInput as buildGradeInputStep,
} from './domains/turnDomain';
// c1025-01/02：story 批 1-2/3 —— NPC 动态日 tick 与 story 导演件族（runStoryTick/advanceStoryChapter/pushStoryAxis）
// 编排/结算体外迁 domains/storyDomain，GameStore 保持薄委托（io 回调）
import { npcDynamicsTickStep, storyTickStep, advanceChapterStep, pushStoryAxisStep, eventTickStep, triggerRelicStep, resolveEventStep } from './domains/storyDomain';
import { tryAdoptPolicy, type AdoptPolicyResult } from './policySystem';
import { tryAdoptDecree, type AdoptDecreeResult } from './decreeSystem';
import { selectContext } from './eventEngine';
import { daysUntilEventWindow } from './eventTempo';
import { applyModifiers, aggregateModifiers } from './modifierAggregator';
import type { CountryMetrics } from './dslEval';
import { createRng } from './rng';
import { evaluateGrade, type GradeInput } from './countryGrade';
import { gradeDefAt, MAX_GRADE } from '../data/countryGrades';
import {
  isDualZero, chooseCrisisKind, planUnrestEffects, planCessionMoraleDrop, planTribute,
  CRISIS_GRACE_DAYS, CRISIS_RECOVER_DAYS, VASSAL_REDEEM_GOLD, type CrisisKind,
} from './crisis';
import { BALANCE, getBalanceConfig } from '../data/balanceConfig';
import { SUBJUGATE_MP_THRESHOLD, type EndingId } from './storyDriver';
import {
  ULTIMATUM_WRATH_THRESHOLD, ULTIMATUM_DAYS, ULTIMATUM_RECOVER_WRATH,
  ULTIMATUM_EXPLOSION_WRATH_RESET, shouldStartUltimatum, shouldLiftUltimatum,
  shouldExplodeUltimatum, ultimatumDaysLeft,
} from './ultimatum';
import { computeScoreCard, type ScoreCard } from './scoreCard';
import { applySeasonTransition, isSeasonModifier } from './seasonSystem';
import { createBreathingState, tickBreathingToast, tickBreathingBulletin, DEFAULT_BREATHING_CONFIG, type BreathingState, type BreathingContext } from './breathingSystem';
import { checkHistorian, HISTORIAN_ADVICES, type HistorianContext } from './historianSystem';
import { buildDayPipeline, runDayPipeline } from './dayPipeline';
import {
  WRATH_CRISIS_DELTA, WRATH_DEMAND_ACCEPTED, WRATH_DEMAND_REJECTED,
  WRATH_PASSIVE_DECAY_PER_DAY, PRAISE_MORALE_THRESHOLD, PRAISE_MORALE_FALLBACK,
  clampSentiment, shouldForceWrathDemand,
} from './publicSentiment';

import {
  WARINESS_BASELINE,
  WARINESS_DELTAS, warinessBand, clampWariness, type WarinessBand,
} from './wariness';
import {
  RELIC_CHAINS, generateRelicSites, advanceRelic, type RelicSite,
} from './relicSystem';
import {
  ENDGAME_WAVE_INTERVAL_DAYS, ENDGAME_WAVE_KINDS, endgameSeverity,
  shouldFireEndgameWave, pickEndgameWave,
} from './endgameEscalation';
import type { GameStateEventMap } from './stateEvents';
import { summarizeSave, type Founding } from '../../shared/saveMeta';
import type { PopulationClasses, PopulationClass, ConversionOrder } from '../data/populationClass';
import { createDefaultPopulation, POPULATION_CLASSES, totalPopulation } from '../data/populationClass';
import { computeClassOccupation, getIdleByClass, tickConversionQueue, applyConversion, residentStockCharges, type ClassOccupation } from './populationClassSystem';
import { type FactionState, createFactionState, tickFaction, resolveDemand, scheduleFactionEvent, shouldActivateFactions } from './factionSystem';
import { FACTION_NAMES } from '../data/factions';
import { type MegaProjectProgress, tickProject, getProjectReward, canAffordPhase } from './megaProjectSystem';
import { MEGA_PROJECTS } from '../data/megaProjects';
// P4：军事 + 将领（此前为死代码，现接进玩法）
import {
  type MilitaryContext, getAvailableUnitTypes, computeArmyStrength, computeDefenseStrength,
  canLaunchExpedition, createExpedition, tickExpedition, resolveBattle, computeNoInterceptLoss,
} from './militarySystem';
import { type ActiveExpedition, type ExpeditionConfig, type DefenseAlert, type UnitType } from '../data/military';
import {
  recruitGeneral as recruitGeneralFn, dismissGeneral as dismissGeneralFn, deployGeneral as deployGeneralFn,
  returnGeneral as returnGeneralFn, computeGeneralBonus, tickLoyalty, applyBattleResult, getGeneralDef, canRecruit,
} from './generalSystem';
import { type GeneralState, GENERAL_POOL } from '../data/generals';
import { getExcludedPolicyId, POLICY_EXCLUSION_GROUPS } from '../data/policyExclusions';

export interface IEventEmitter {
  on(event: string, fn: (...args: unknown[]) => void): void;
  off(event: string, fn: (...args: unknown[]) => void): void;
  emit(event: string, ...args: unknown[]): void;
  listenerCount(event: string): number;
}

// c-13：类型化事件名（由 STATE_EVENTS 派生，新增事件自动收进联合类型）
export type StateEventName = typeof STATE_EVENTS[keyof typeof STATE_EVENTS];

export type ConstructionOperationResult = PlacementResult
  | { ok: false; reason: 'unknown_building' | 'unknown_def' | 'not_blueprint' | 'locked' | 'invalid_status' };

export interface BlueprintCommitSummary {
  committed: number;
  skipped: number;
  results: { index: number; result: ConstructionOperationResult }[];
}

// 泛型 on/off/emit：event 参数收窄到 STATE_EVENTS 的值域（拼错事件名在编译期报错）
export interface IStateEventEmitter {
  on<E extends StateEventName>(event: E, fn: (...args: unknown[]) => void): void;
  off<E extends StateEventName>(event: E, fn: (...args: unknown[]) => void): void;
  emit<E extends StateEventName>(event: E, ...args: unknown[]): void;
  listenerCount<E extends StateEventName>(event: E): number;
}

export const STATE_EVENTS = {
  SETTLEMENT_SWITCHED: 'state:settlementSwitched',
  SETTLEMENT_UNLOCKED: 'state:settlementUnlocked',
  TRADE_ROUTE_CHANGED: 'state:tradeRouteChanged',
  TRADE_ROUTE_DELIVERED: 'state:tradeRouteDelivered',
  TRADE_ROUTE_RAIDED: 'state:tradeRouteRaided',
  RESOURCES_CHANGED: 'state:resourcesChanged',
  DAY_TICK: 'state:dayTick',
  DAY_SETTLED: 'state:daySettled',
  SEASON_TICK: 'state:seasonTick',
  YEAR_TICK: 'state:yearTick',
  MODIFIER_ADDED: 'state:modifierAdded',
  MODIFIER_REMOVED: 'state:modifierRemoved',
  ROAD_CHANGED: 'state:roadChanged',
  BUILDING_PLACED: 'state:buildingPlaced',
  BUILDING_COMPLETED: 'state:buildingCompleted',
  BLUEPRINT_PLACED: 'state:blueprintPlaced',
  BLUEPRINT_BATCH_FINISHED: 'state:blueprintBatchFinished',
  BUILDING_RELOCATED: 'state:buildingRelocated',
  PAUSED_CHANGED: 'state:pausedChanged',
  SPEED_CHANGED: 'state:speedChanged',
  STATE_REPLACED: 'state:replaced',
  PRODUCTION_TICK: 'state:productionTick',
  POLICY_ADOPTED: 'state:policyAdopted',
  DECREE_ADOPTED: 'state:decreeAdopted',
  DECREE_ADVANCED: 'state:decreeAdvanced',
  DECREE_COMPLETED: 'state:decreeCompleted',
  DECREE_STALLED: 'state:decreeStalled',
  EVENT_TRIGGERED: 'state:eventTriggered',
  EVENT_RESOLVED: 'state:eventResolved',
  TUTORIAL_STEP_CHANGED: 'state:tutorialStepChanged',
  // v0.9：用户原话「如果非要重合，加折叠展开按钮」。左/右面板收/展时通知地图重算视口
  PANEL_COLLAPSED_CHANGED: 'state:panelCollapsedChanged',
  // v0.9：建筑升级（纪元 1800 风格 chain）
  BUILDING_UPGRADED: 'state:buildingUpgraded',
  BUILDING_REMOVED: 'state:buildingRemoved', // 拆除：移除 + 返还半数材料 + 释放占用劳力
  // v1.0 #6：邦交动作产生结果（trade/envoy/war 任一）→ UI refresh + toast
  DIPLOMACY_ACTION: 'state:diplomacyAction',
  // v1.0 #6：通商每 30 日入账时发；UI 给玩家飘一个 +X gold +Y cloth 反馈
  TRADE_TICK: 'state:tradeTick',
  // Phase1：国格晋阶/降格（payload { from, to, def, reason }）→ HUD 徽章刷新 + Toast
  GRADE_CHANGED: 'state:gradeChanged',
  // Phase1：登顶天下共主软认可（仅一次）→ 长 Toast 祝贺，不暂停不结束
  TIANXIA_ACKNOWLEDGED: 'state:tianxiaAcknowledged',
  ACT_CHANGED: 'state:actChanged',
  ULTIMATUM_STARTED: 'state:ultimatumStarted',
  ULTIMATUM_LIFTED: 'state:ultimatumLifted',
  ULTIMATUM_EXPLODED: 'state:ultimatumExploded',
  // Phase1：低谷危机触发（payload { summary, peopleDelta, moraleDelta, gradeFrom, gradeTo }）→ 居中通告模态
  CRISIS_TRIGGERED: 'state:crisisTriggered',
  // Phase1：NPC 动态行动（payload { kind, actorName, targetName?, text }）→ Toast 提示
  NPC_ACTION: 'state:npcAction',
  // Phase1：NPC 结盟/军力等动态更新 → DiplomacyPanel 刷新
  NPC_DYNAMICS_TICK: 'state:npcDynamicsTick',
  // Phase2：序章统一达成（payload { path }）→ 触发建朝跳变过场
  STORY_UNIFIED: 'state:storyUnified',
  // Phase2：章节切换（payload { chapter, def }）→ HUD 章节 banner + 引子 Toast
  STORY_CHAPTER_CHANGED: 'state:storyChapterChanged',
  // Phase2：隐性双轴跨档 → 史官氛围评语 Toast（payload { text }）
  STORY_NARRATION: 'state:storyNarration',
  // Phase2：终章三结局兑现（payload { ending }）→ 结局画面
  STORY_ENDING: 'state:storyEnding',
  // A-5：世界呼吸通知（payload { entry }）→ toast 或 bulletin UI
  BREATHING_TOAST: 'state:breathingToast',
  BREATHING_BULLETIN: 'state:breathingBulletin',
  HISTORIAN_ADVICE: 'state:historianAdvice',
  // A1：双轴民心——怨愤变化（payload { value, reason }）/ 怨愤临界警示（payload { text }）
  MORALE_CHANGED: 'state:moraleChanged',
  WRATH_CHANGED: 'state:wrathChanged',
  WRATH_ALERT: 'state:wrathAlert',
  // B1：列国警惕值变化（payload { value, reason }）
  WORLD_WARINESS_CHANGED: 'state:worldWarinessChanged',
  // C1：古迹链完整探索结束（payload { name, summary }）
  RELIC_RESOLVED: 'state:relicResolved',
  // C2：终局波次（payload { kind, severity, text }）
  ENDGAME_WAVE: 'state:endgameWave',
  // B-4.1：阶层博弈诉求出现/解决（payload { demand, factionName } / { demandId, accepted }）→ 诉求弹窗
  FACTION_DEMAND_TRIGGERED: 'state:factionDemandTriggered',
  FACTION_DEMAND_RESOLVED: 'state:factionDemandResolved',
  // B-4.2：巨型工程开始/完成（payload { projectId, def } / { projectId, def, reward }）→ 工程面板刷新 + toast
  MEGA_PROJECT_STARTED: 'state:megaProjectStarted',
  MEGA_PROJECT_COMPLETED: 'state:megaProjectCompleted',
  // B-1/B-2：军事——出征结算/将领变动/军务面板刷新/来犯预警
  EXPEDITION_RESOLVED: 'state:expeditionResolved',
  GENERALS_CHANGED: 'state:generalsChanged',
  MILITARY_CHANGED: 'state:militaryChanged',
  DEFENSE_ALERT: 'state:defenseAlert',
} as const;

export type PanelSide = 'left' | 'right';

type FreightStocks = Pick<freight.TradeRouteTickResult, 'stockDeltas' | 'resourceDeltas'>;

/** Treasury and the capital ledger share storage. Combine both deltas before the one capped write. */
function updateFreightStocks(towns: readonly SettlementState[], change: FreightStocks, activeId?: SettlementId): ResourceBag {
  const activeDelta: ResourceBag = {};
  for (const town of towns) {
    const stock = town.localStockpile;
    for (const key of RESOURCE_IDS) {
      const delta = (change.stockDeltas[town.id]?.[key] ?? 0)
        + (town.id === 'capital' ? change.resourceDeltas[key] ?? 0 : 0);
      if (!delta || !Number.isFinite(delta)) continue;
      const before = stock[key] ?? 0;
      // Freight already moves whole crates. Preserve older fractional balances
      // and charge only the actual debit after a warehouse was dismantled.
      const cap = Math.max(before, resourceCapFor(key, town.buildings));
      stock[key] = Math.max(0, Math.min(cap, before + delta));
      if (town.id === activeId) activeDelta[key] = stock[key]! - before;
    }
  }
  return activeDelta;
}

export interface GameState {
  tradeRoutes: freight.TradeRoute[];
  activeSettlementId: SettlementId;
  settlements: SettlementState[];
  resources: Partial<Record<ResourceId, number>>;
  buildings: BuildingInstance[];
  policies: { id: string; adopted: boolean }[];
  activeModifiers: ModifierInstance[];
  activeDecrees: { id: string; currentStage: number; daysElapsed: number }[];
  eventHistory: string[];
  /** 当前等待玩家处理的朝议事件 id；null 表示没有待办 */
  pendingEventId: string | null;
  /** pendingEventId 被设上时的 currentDay；用于计算 timeout */
  pendingEventDayStart: number | null;
  /** 上一次朝堂事件结算的 currentDay；事件冷却（balanceConfig.event.minDaysBetween）据此计算 */
  lastEventDay: number;
  /** c1007-30（c1007-12 遗留）：玩家最后一次动作的 currentDay（建造/纳策/颁令三动作点归位）。
   *  史官 idleDays 改派生式 currentDay - lastPlayerActionDay（读档后计数保持，修复读档归零缺陷）。
   *  命名守约：不得叫 lastActionDay——那是 NPC 国家字段（gameStore:2494 族），撞名=语义污染。 */
  lastPlayerActionDay: number;
  tutorialStepId: string | null;
  /** Phase4 新手引导：已弹过的 JIT 即时提示 trigger（持久化，永不重复） */
  seenJitHints: string[];
  lastSeenTimestamp: number;
  paused: boolean;
  speed: 0 | 1 | 2 | 3;
  currentDay: number;
  rngSeed: number;
  worldMap: WorldMap;
  /** 分数累加器：上一 tick 没取整完的资源残差（Slice G hardening — 解决 0.4 grain 永远=0） */
  productionCarry: Partial<Record<ResourceId, number>>;
  /** v0.9：左右面板折叠态（用户截图反馈 → 不能让 HUD/侧栏渗到地图后） */
  panelCollapsed: { left: boolean; right: boolean };
  /** v1.0 #2：已完成的 decree id 列表（chainPrev 链路解锁需要） */
  completedDecreeIds: string[];
  /** v1.0 #6：NPC 邦国动态状态（stance/militaryPower/renown/tradeRoute/...） */
  npcCountries: NpcCountryState[];
  /** v1.0 #6：玩家国家级 metric（renown 用 modifier 系统聚合，但 morale / militaryPower 由 diplomacy 直接调） */
  playerMorale: number;
  /** A1 双轴民心：怨愤（0..100）。民心高=颂声，怨愤高=民变诉求。 */
  publicWrath: number;
  /** 上次「民怨沸腾」警示日（冷却用；null=从未触发） */
  lastWrathDemandDay: number | null;
  /** B1：列国警惕值（0..100，基线 20）。宣战/称霸升，通商/出使降，太平日回落。 */
  worldWariness: number;
  /** 最近一次警惕值变动原因（邦交面板展示「侧目原因」） */
  lastWarinessReason: string | null;
  /** B2：上次「宣扬德政」日（7 日内重复使用效果减半；null=从未） */
  lastPropagandaDay: number | null;
  /** C1：本局古迹点（种子确定性生成 2~4 个） */
  relicSites: RelicSite[];
  /** C2：登顶天下共主的日期（null=未登顶） */
  endgameAscendDay: number | null;
  /** C2：上一次终局波次日期（null=未放过） */
  endgameLastWaveDay: number | null;
  /** 已明确结算的波次数。旧档缺此字段时从 0 起。 */
  endgameWavesSurvived?: number;
  playerMilitaryPower: number;
  /** Phase1 国格阶梯：当前国格级（0..5，0=聚落） */
  grade: number;
  /** Phase1：历史最高国格（不随降格回退；用于软认可只触发一次 + HUD 不倒退里程感） */
  gradeReached: number;
  /** Phase1：登顶天下共主软认可是否已弹过（防重复祝贺） */
  tianxiaAcknowledged: boolean;
  /** P2 通牒：民愤通牒到期日（null=无进行中通牒） */
  wrathUltimatumEndDay: number | null;
  /** Phase1 低谷：国库+存粮双零的连续天数计数器 */
  dualZeroDays: number;
  /** Phase1 低谷：当前是否处于危机态（恢复 CRISIS_RECOVER_DAYS 天双正后复位，可再次触发） */
  crisisActive: boolean;
  /** Phase1：危机解除前资源连续双正的天数计数器 */
  crisisRecoverDays: number;
  /** Phase1 模式外壳：sandbox（无限经营）/ story（Phase2 叙事） */
  mode: 'sandbox' | 'story';
  founding?: Founding;
  /** Phase1 人口增长的小数残差累加器（独立于 productionCarry） */
  populationCarry: number;
  /** 本日结算提示。旧档可缺省，显示用，不参与下日结算。 */
  populationTrend?: Pick<PopulationTickOutcome, 'reason' | 'rawNet'> & { day: number };
  /** §7 防刷：已经历的危机次数（惩罚随之递增） */
  crisisCount: number;
  /** §7 纳贡附庸：附庸于哪个 NPC id（null=独立）；每季被抽成，可赎身 */
  vassalOf: string | null;
  /** Phase2 故事专属：叙事导演层状态。sandbox 模式恒为 null（不污染沙盒） */
  storyFlags: StoryFlags | null;
  /** B-0 人口阶层分布（Σ = resources.people） */
  populationClasses: PopulationClasses;
  /** B-0 阶层转化队列（farmer→worker等，每条 CONVERSION_DAYS 天完成） */
  conversionQueue: ConversionOrder[];
  /** B-0 缺粮连续天数（饥饿减员用） */
  grainNegativeDays: number;
  /** B-4.1 阶层博弈状态 */
  factionState: FactionState;
  /** B-4.2 巨型工程进度列表 */
  megaProjects: MegaProjectProgress[];
  /** B-4.3 已选的互斥国策 id 列表 */
  exclusivePolicies: string[];
  /** B-2 已招募将领（忠诚/出征态）。P4 接入。 */
  generals: GeneralState[];
  /** B-1 进行中的出征。P4 接入。 */
  activeExpeditions: ActiveExpedition[];
  /** B-1 来犯预警（NPC 决定攻击 → 给玩家反应窗口）。P4 接入。 */
  defenseAlerts: DefenseAlert[];
}

/** Phase2 故事模式状态（StoryDriver 层；隐性双轴 + 章节进度）。 */
export interface StoryFlags {
  /** 0=序章，1..7=七卷 */
  chapter: number;
  /** 序章统一途径：武途偏集权 / 文途偏还权 / 未定 */
  unifyPath: 'martial' | 'cultural' | null;
  /** 序章是否已统一（防重复触发建朝跳变） */
  unified: boolean;
  /** 权力轴 -100(集权) .. +100(还权于民) */
  powerAxis: number;
  /** 生产资料轴 -100(私有) .. +100(公有) */
  resourceAxis: number;
  /** 已触发的故事事件 id（防重复） */
  storyEventsTriggered: string[];
  /** 当前章节起始那一日（占位推进：度过 advanceAfterDays 天进下章） */
  chapterStartDay: number;
  /** 终章兑现的结局（null=未到结局） */
  ending: EndingId | null;
}

export { DEFAULT_MAP_SIZE };

function makeDefaultState(): GameState {
  const seed = 12345;
  return {
    resources: {},
    buildings: [],
    policies: [],
    activeModifiers: [],
    activeDecrees: [],
    eventHistory: [],
    pendingEventId: null,
    pendingEventDayStart: null,
    lastEventDay: 0,
    lastPlayerActionDay: 0,
    // Slice G 教程：新建游戏默认显示欢迎引导；存档读回的 state 会覆盖此值
    tutorialStepId: 'tut_welcome',
    seenJitHints: [],
    lastSeenTimestamp: 0,
    paused: false,
    speed: 1,
    currentDay: 0,
    rngSeed: seed,
    worldMap: generateMap({ width: DEFAULT_MAP_SIZE, height: DEFAULT_MAP_SIZE, seed }),
    productionCarry: {},
    panelCollapsed: { left: false, right: false },
    completedDecreeIds: [],
    npcCountries: makeInitialNpcStates(),
    playerMorale: 50,
    publicWrath: 0,
    lastWrathDemandDay: null,
    worldWariness: WARINESS_BASELINE,
    lastWarinessReason: null,
    lastPropagandaDay: null,
    relicSites: [],
    endgameAscendDay: null,
    endgameLastWaveDay: null,
    endgameWavesSurvived: 0,
    playerMilitaryPower: 30,
    grade: 0,
    gradeReached: 0,
    tianxiaAcknowledged: false,
    wrathUltimatumEndDay: null,
    dualZeroDays: 0,
    crisisActive: false,
    crisisRecoverDays: 0,
    mode: 'sandbox',
    populationCarry: 0,
    crisisCount: 0,
    vassalOf: null,
    storyFlags: null,
    populationClasses: createDefaultPopulation(0),
    conversionQueue: [],
    grainNegativeDays: 0,
    factionState: createFactionState(),
    megaProjects: [],
    exclusivePolicies: [],
    generals: [],
    activeExpeditions: [],
    defenseAlerts: [],
    settlements: [],
    tradeRoutes: [],
    activeSettlementId: 'capital',
  };
}

export interface GameStoreContent {
  policies?: readonly PolicyNode[];
  decrees?: readonly RoyalDecree[];
  events?: readonly CourtEvent[];
}

export class GameStore implements IStateEventEmitter {
  private state: GameState;
  private readonly emitter: IEventEmitter;
  private readonly fields = new WeakMap<SettlementState, {
    elegance?: ReturnType<typeof computeElegance>;
    roadNetwork?: ReturnType<typeof computeRoadNetwork>;
    housingServices?: ReturnType<typeof housingCoverage>;
    dailyRates?: {
      logisticsRef: unknown;
      buildingsRef: unknown;
      buildingsLen: number;
      modifiersRef: unknown;
      modLen: number;
      modIds: string[];
      modEffectsLens: number[];
      modRemainingDays: number[];
      mapRef: unknown;
      isCapital: boolean;
      farmer: number;
      worker: number;
      soldier: number;
      scholar: number;
      stocks: number[];
      carryRef: Partial<Record<ResourceId, number>>;
      carryKeyCount: number;
      carryValues: Partial<Record<ResourceId, number>>;
      value: Partial<Record<ResourceId, DailyRateRow>>;
    };
    housingUpgrade?: {
      buildingsRef: unknown;
      buildingsLen: number;
      eleganceRef: unknown;
      servicesRef: unknown;
      resourcesRef: Readonly<SettlementState['localStockpile']>;
      resourceVals: number[];
      value: { eligible: number; candidates: number; missing: { reason: string; count: number }[] };
    };
    classNeeds?: {
      grainOk: boolean;
      riteOk: boolean;
      value: Record<PopulationClass, ClassNeedState>;
    };
    storageCap?: {
      rev: number;
      buildingsRef: unknown;
      buildingsLen: number;
      value: number;
    };
  }>();
  private active!: SettlementState;
  private capital!: SettlementState;
  private nationalBuildingRev = 0;
  private nationalBuildingsCache?: { rev: number; settlementsLen: number; activeLen: number; value: BuildingInstance[] };
  private workingDefIdsCache?: { rev: number; buildingsLen: number; value: ReadonlySet<string> };
  private completedDecreeSetCache?: { ref: readonly string[]; len: number; value: ReadonlySet<string> };
  private completedDecreeIdsCache?: { ref: readonly string[]; len: number; value: readonly string[] };
  private seenJitHintsSetCache?: { ref: readonly string[]; len: number; value: ReadonlySet<string>; allHistorianSeen: boolean };
  private tickCalBefore!: ReturnType<typeof dayToCalendar>;
  private tickCalAfter!: ReturnType<typeof dayToCalendar>;
  private readonly dayPipeline = buildDayPipeline({
    modifierExpiry: () => this.runModifierExpiryPhase(),
    seasonTransition: () => this.runSeasonTransitionPhase(this.tickCalBefore, this.tickCalAfter),
    construction: () => this.runConstructionPhase(),
    calendarEvents: () => this.runCalendarEventsPhase(this.tickCalBefore, this.tickCalAfter),
    production: () => this.runProductionTick(),
    military: () => this.runMilitaryTick(),
    decrees: () => this.runDecreeTick(),
    events: () => this.runEventTick(),
    diplomacy: () => this.runDiplomacyTick(),
    npcDynamics: () => this.runNpcDynamicsTick(),
    population: () => this.runPopulationTick(),
    conversion: () => this.runConversionTick(),
    starvation: () => this.runStarvationTick(),
    crisis: () => this.runCrisisTick(),
    grade: () => this.runGradeTick(),
    factions: () => this.runFactionTick(),
    megaProjects: () => this.runMegaProjectTick(),
    endgame: () => this.runEndgamePhase(),
    story: () => this.runStoryTick(),
    breathing: () => this.runBreathingTick(),
    historian: () => this.runHistorianTick(),
    sentimentSettle: () => this.runSentimentSettlePhase(),
  });
  private adoptedPolicyRev = 0;
  private adoptedPolicySetCache?: { ref: readonly unknown[]; len: number; rev: number; value: ReadonlySet<string> };
  private classNeedsGapsCache?: { rev: number; buildingsLen: number; grainOk: boolean; riteOk: boolean; value: Record<PopulationClass, string[]> };
  private nationalClassNeedsCache?: { rev: number; buildingsLen: number; grainOk: boolean; riteOk: boolean; value: Record<PopulationClass, ClassNeedState> };
  private employedLaborCache?: {
    rev: number;
    buildingsLen: number;
    routesRef: unknown;
    routesLen: number;
    routeIds: string[];
    routePaused: boolean[];
    routeModes: string[];
    value: number;
  };
  private housingCapCache?: {
    rev: number;
    buildingsLen: number;
    mode: string;
    modifiersRef: unknown;
    modifiersLen: number;
    modIds: string[];
    modRemainingDays: number[];
    value: number;
  };
  private classOccupationCache?: { rev: number; buildingsLen: number; value: Readonly<ClassOccupation> };
  private populationClassesCache?: { farmer: number; worker: number; soldier: number; scholar: number; snap: Readonly<PopulationClasses> };
  private npcCountriesCache?: { ref: readonly NpcCountryState[]; value: readonly NpcCountryState[] };
  private availableUnitTypesCache?: { grade: number; working: ReadonlySet<string>; policies: ReadonlySet<string>; value: readonly UnitType[] };
  private militaryPowerCache?: {
    soldier: number;
    grade: number;
    working: ReadonlySet<string>;
    policies: ReadonlySet<string>;
    generalsRef: readonly GeneralState[];
    generalsLen: number;
    modifiersRef: readonly ModifierInstance[];
    modifiersLen: number;
    modIds: string[];
    modRemainingDays: number[];
    value: number;
  };
  private recruitableGeneralsCache?: {
    ref: readonly GeneralState[];
    len: number;
    value: readonly { id: string; name: string; command: number }[];
  };
  private static readonly EMPTY_RECRUITABLE_GENERALS: readonly { id: string; name: string; command: number }[] = Object.freeze([]);
  private static readonly EMPTY_HOUSING_UPGRADE: { eligible: number; candidates: number; missing: { reason: string; count: number }[] } = Object.freeze({
    eligible: 0,
    candidates: 0,
    missing: Object.freeze([]) as unknown as { reason: string; count: number }[],
  });
  private populationStatusCache?: {
    total: number;
    grainStock: number;
    employed: number;
    cap: number;
    currentDay: number;
    trendReason: PopulationTickOutcome['reason'] | undefined;
    trendRaw: number;
    shortageDays: number;
    farmer: number;
    worker: number;
    soldier: number;
    scholar: number;
    rev: number;
    buildingsLen: number;
    value: {
      total: number;
      idle: number;
      laborGap: number;
      cap: number;
      reason: 'grow' | 'cap' | 'idle' | 'starve' | 'overflow';
      dailyRaw: number;
      classes: Readonly<PopulationClasses>;
      occupation: ClassOccupation;
      grainDays: number;
      grainCharge: number;
      shortageDays: number;
    };
  };
  private gradeProgressCache?: {
    grade: number;
    recoveryDaysLeft: number;
    people: number;
    gold: number;
    cloth: number;
    rite: number;
    bronze: number;
    working: ReadonlySet<string>;
    policies: ReadonlySet<string>;
    decrees: ReadonlySet<string>;
    npcs: readonly NpcCountryState[];
    value: {
      current: ReturnType<typeof gradeDefAt>;
      next: ReturnType<typeof gradeDefAt> | null;
      input: GradeInput;
      recoveryDaysLeft: number;
    };
  };
  private treasuryResourcesCache?: ResourceBagSnapshotCache;
  private activeResourcesCache?: ResourceBagSnapshotCache;
  private activeModifiersCache?: ArraySnapshotCache<ModifierInstance>;
  private activeBuildingsCache?: ArraySnapshotCache<BuildingInstance>;
  private playerRenownCache?: { ref: readonly ModifierInstance[]; len: number; value: number };
  private readonly roadEdits = new Map<SettlementId, RoadEdit>();
  // A snapshot may be held across a town switch, relocation or replacement.
  // Keep identity out of the save format and never match an arbitrary coordinate.
  private snapshotBuildings = new WeakMap<BuildingInstance, BuildingInstance>();
  // The result is indexed by town.buildings and belongs to this runtime only.
  private lastTownProduction = new WeakMap<SettlementState, ProductionTickResult>();
  // Entire capital stock change during the last completed day, including consumption and freight.
  private lastCapitalBronzeDelta?: number;
  private worldMapAccessor: WorldMapAccessor;
  private readonly policies: readonly PolicyNode[];
  private readonly decrees: readonly RoyalDecree[];
  private events: readonly CourtEvent[];
  /** 内容层事件（不含古迹合成事件；replaceState 重建事件表时以此为基础） */
  private readonly baseEvents: readonly CourtEvent[];
  /**
   * Slice G UI 暂停 refcount：模态（EventModal / TutorialModal）通过 holder 名注册暂停，
   * 多模态嵌套时不会互相覆盖玩家手动暂停状态。
   * - state.paused 仅由 setPaused 写（HUD 速度按钮）
   * - 手动暂停、模态暂停或到达日历上限均使时间停走
   * - 不持久化（模态生命周期外应该没有 holder；hot reload 时由 destroy 释放）
   */
  private pauseHolders: Set<string> = new Set();
  /** Phase2 瞬态（不持久化）：序章统一后等 GameScene 播完建朝过场再 advanceStoryChapter(1)。
   *  重载时默认 false → 若 storyFlags.unified 仍停在 chapter 0，runStoryTick 自动恢复进第一章，防 softlock。 */
  private storyTransitionPending = false;
  /** A-5 瞬态：世界呼吸系统状态（不持久化） */
  private breathingState: BreathingState = createBreathingState();
  /** P2 瞬态：当前三幕时间轴幕 id（由 currentDay 推导；幕切换时发 banner，不持久化） */
  private lastActId: string = 'act_barbarians';
  /** A-6 瞬态：史官谏言追踪（不持久化，重载后从 0 开始累积）。
   *  c925-db58：删去原 historianGrainNegDays——它以「存粮 < 0」为累加条件，而存粮经
   *  setResourceClamped 恒 ≥0，故该计数器恒为 0（死源），且读档归零后与存档不同源。
   *  史官缺粮谏言现直接读持久字段 state.grainNegativeDays（见 runHistorianTick）。 */
  // c1007-30：historianIdleDays 运行时计数器退役——idleDays 改 state.lastPlayerActionDay 派生
  // （持久化，读档后保持；原计数器 private 不持久化、读档归零，正是 c1004-05 所记缺陷源）。
  private historianGradeAscended = false;

  constructor(emitter: IEventEmitter, initialState?: Partial<GameState>, content?: GameStoreContent) {
    this.emitter = emitter;
    this.state = Object.assign(makeDefaultState(), initialState ?? {});
    this.initializeSettlements(initialState);
    // B-0：如果外部传了 people 但没传 populationClasses，同步到 farmer
    const peoplePassed = this.state.resources['people'] ?? 0;
    if (peoplePassed > 0 && totalPopulation(this.state.populationClasses) === 0) {
      this.state.populationClasses = createDefaultPopulation(peoplePassed);
    }
    this.worldMapAccessor = new WorldMapAccessor(this.state.worldMap);
    // C1：古迹点按种子确定性生成（旧档自带 relicSites 则沿用）
    if (!Array.isArray(this.state.relicSites) || this.state.relicSites.length === 0) {
      this.state.relicSites = generateRelicSites(
        this.state.rngSeed,
        this.state.worldMap.width,
        this.state.worldMap.height,
      );
    }
    this.policies = content?.policies ?? [];
    this.decrees = content?.decrees ?? [];
    this.baseEvents = content?.events ?? [];
    this.events = [...this.baseEvents, ...this.buildRelicEvents()];
  }

  private initializeSettlements(input?: Partial<GameState>): void {
    this.roadEdits.clear();
    this.snapshotBuildings = new WeakMap();
    this.lastTownProduction = new WeakMap();
    this.lastCapitalBronzeDelta = undefined;
    const state = this.state;
    state.settlements ??= [];
    state.tradeRoutes ??= [];
    state.activeSettlementId ??= 'capital';
    let capital = state.settlements.find(town => town.id === 'capital');
    if (!capital) {
      capital = { id: 'capital', name: SETTLEMENT_DEFS.capital.name, biome: 'heartland', unlocked: true,
        worldMap: state.worldMap, buildings: state.buildings, productionCarry: state.productionCarry,
        localStockpile: state.resources };
      state.settlements.unshift(capital);
    }
    state.resources = input?.resources ?? capital.localStockpile;
    state.populationCarry = input?.populationCarry ?? capital.populationCarry ?? 0;
    capital.localStockpile = state.resources;
    capital.populationCarry = state.populationCarry;
    this.capital = capital;
    this.active = state.settlements.find(town => town.id === state.activeSettlementId && town.unlocked) ?? capital;
    state.activeSettlementId = this.active.id;
    // Explicit legacy fields take precedence; new callers may supply just the settlements.
    state.worldMap = input?.worldMap ?? this.active.worldMap;
    state.buildings = input?.buildings ?? this.active.buildings;
    state.productionCarry = input?.productionCarry ?? this.active.productionCarry;
    this.syncActiveSettlement();
    for (const town of state.settlements) this.fields.set(town, {});
    this.nationalBuildingRev++;
    this.unlockSettlements(false);
  }

  private syncActiveSettlement(): void {
    this.active.worldMap = this.state.worldMap;
    this.active.buildings = this.state.buildings;
    this.active.productionCarry = this.state.productionCarry;
  }

  private unlockSettlements(notify: boolean): void {
    for (const def of Object.values(SETTLEMENT_DEFS)) {
      if (def.grade > Math.max(this.state.grade, this.state.gradeReached)) continue;
      let town = this.state.settlements.find(s => s.id === def.id);
      if (town?.unlocked) continue;
      if (!town) {
        const seed = (this.state.rngSeed ^ (def.id === 'mining_town' ? 0x3c6ef372 : 0x6a09e667)) >>> 0;
        town = { id: def.id, name: def.name, biome: def.biome, unlocked: true,
          worldMap: generateMap({ width: DEFAULT_MAP_SIZE, height: DEFAULT_MAP_SIZE, seed, biome: def.biome }),
          buildings: [], localStockpile: {}, productionCarry: {} };
        this.state.settlements.push(town);
        this.fields.set(town, {});
        this.nationalBuildingRev++;
      } else { town.unlocked = true; this.nationalBuildingRev++; }
      if (notify) this.emit(STATE_EVENTS.SETTLEMENT_UNLOCKED, { id: def.id });
    }
  }

  getSettlements(): readonly Readonly<SettlementState>[] { return this.state.settlements.slice(); }

  getTradeRoutes(): readonly freight.TradeRoute[] { return structuredClone(this.state.tradeRoutes); }

  getWarehouseLedger() {
    return warehouseLedger(this.state.settlements, this.state.tradeRoutes);
  }

  getTradeRoutePage(filter: freight.TradeRouteFilter, page: number, pageSize: number) {
    return freight.tradeRoutePage(this.state.tradeRoutes, filter, page, pageSize);
  }

  getCapitalGrainSupply() {
    const plan = freight.capitalGrainSupply(this.state.settlements, this.state.tradeRoutes);
    return plan && { ...plan, ration: residentStockCharges(this.state.populationClasses).totalGrain };
  }

  private tradeContext(): freight.TradeRouteContext {
    return {
      settlements: this.state.settlements, resources: this.state.resources,
      availableLabor: this.getIdleLabor(), availableSoldiers: this.availableSoldiers(),
      militaryPower: this.computeCurrentMilitaryPower(), worldWariness: this.state.worldWariness,
      npcs: this.state.npcCountries, day: this.state.currentDay,
    };
  }

  /** Price and load a draft on a scratch ledger, including any old route refund.
   * The confirmation reruns this plan against current stock before committing. */
  previewTradeRoute(draft: freight.TradeRouteDraft, replacingId: string | null = null): freight.TradeRouteActionResult {
    if (replacingId !== null) {
      const old = this.state.tradeRoutes.find(route => route.id === replacingId);
      if (!old) return { ok: false, reason: 'route_missing' };
      return this.planReroute(old, draft);
    }
    const ids = new Set(this.state.tradeRoutes.map(route => route.id));
    let serial = 1;
    while (ids.has(`route-${serial}`)) serial++;
    return freight.createTradeRoute(draft, this.tradeContext(), `route-${serial}`);
  }

  createTradeRoute(draft: freight.TradeRouteDraft): boolean {
    const result = this.previewTradeRoute(draft);
    if (!result.ok || !result.route) return false;
    return this.commitRouteAction(result.route, result);
  }

  private commitRouteAction(route: freight.TradeRoute, result: freight.TradeRouteActionResult): boolean {
    if (!result.ok) return false;
    const index = this.state.tradeRoutes.findIndex(r => r.id === route.id);
    if (result.route) {
      if (index < 0) this.state.tradeRoutes.push(result.route);
      else this.state.tradeRoutes[index] = result.route;
    } else if (index >= 0) this.state.tradeRoutes.splice(index, 1);
    this.state.lastPlayerActionDay = this.state.currentDay;
    this.applyFreightStocks(result);
    this.emit(STATE_EVENTS.TRADE_ROUTE_CHANGED, { id: route.id, name: result.route?.name ?? route.name });
    return true;
  }

  previewTradeRouteRemoval(id: string): freight.TradeRouteRemovalPreview | null {
    const route = this.state.tradeRoutes.find(r => r.id === id);
    return route ? freight.previewTradeRouteRemoval(route, this.state) : null;
  }

  removeTradeRoute(id: string, expected?: freight.TradeRouteRemovalPreview): boolean {
    const route = this.state.tradeRoutes.find(r => r.id === id);
    return !!route && this.commitRouteAction(route, freight.removeTradeRoute(route, this.tradeContext(), expected));
  }

  toggleTradeRoutePause(id: string): boolean {
    const route = this.state.tradeRoutes.find(r => r.id === id);
    if (!route || (route.paused && this.getIdleLabor() < freight.TRADE_TRANSPORT_CONFIG[route.mode].labor)) return false;
    return this.commitRouteAction(route, { ok: true, route: freight.setTradeRoutePaused(route, !route.paused),
      stockDeltas: {}, resourceDeltas: {} });
  }

  toggleEscort(id: string): boolean {
    const route = this.state.tradeRoutes.find(r => r.id === id);
    return !!route && this.commitRouteAction(route, freight.setTradeRouteEscort(route, !route.escorted, this.tradeContext()));
  }

  clearRaidWithMilitary(id: string): boolean {
    const route = this.state.tradeRoutes.find(r => r.id === id);
    return !!route && this.commitRouteAction(route, freight.clearTradeRouteRaid(route, this.tradeContext()));
  }

  rerouteTradeRoute(id: string, draft: freight.TradeRouteDraft): boolean {
    const result = this.previewTradeRoute(draft, id);
    return !!(result.ok && result.route && this.commitRouteAction(result.route, result));
  }

  private planReroute(old: freight.TradeRoute, draft: freight.TradeRouteDraft): freight.TradeRouteActionResult {
    const ctx = this.tradeContext();
    const refund = freight.removeTradeRoute(old, ctx);
    if (!refund.ok) return refund;
    // Simulate both legs of the replacement before publishing any inventory or route change.
    const settlements = ctx.settlements.map(town => ({ ...town, localStockpile: { ...town.localStockpile } }));
    updateFreightStocks(settlements, refund);
    const replacement = freight.createTradeRoute(draft, { ...ctx, settlements,
      resources: settlements.find(t => t.id === 'capital')!.localStockpile,
      availableLabor: ctx.availableLabor + routeLaborOf([old]) }, old.id);
    if (!replacement.ok || !replacement.route) return replacement;
    updateFreightStocks(settlements, replacement);
    const stockDeltas: freight.TradeStockDeltas = {};
    settlements.forEach((town, index) => {
      const previous = ctx.settlements[index]!.localStockpile;
      const delta: ResourceBag = {};
      for (const key of RESOURCE_IDS) {
        const change = (town.localStockpile[key] ?? 0) - (previous[key] ?? 0);
        if (change) delta[key] = change;
      }
      stockDeltas[town.id] = delta;
    });
    return { ...replacement, stockDeltas, resourceDeltas: {} };
  }

  private applyFreightStocks(change: FreightStocks): void {
    const activeDelta = updateFreightStocks(this.state.settlements, change, this.active.id);
    if (Object.keys(activeDelta).length) this.emit(STATE_EVENTS.RESOURCES_CHANGED, { deltas: activeDelta, reason: 'trade_route' });
  }

  private advanceTradeRoutes(harassed: boolean, worldWariness: number): void {
    const context = this.tradeContext();
    context.availableSoldiers = availableSoldiersOf(this.state.populationClasses.soldier, this.state.activeExpeditions);
    const rng = createRng(this.state.rngSeed ^ Math.imul(context.day, 0x9e3779b1) ^ 0x74726164);
    const result = freight.tickTradeRoutes(this.state.tradeRoutes, { ...context, harassed, worldWariness, rng: rng.next });
    this.state.tradeRoutes = result.routes;
    this.applyFreightStocks(result);
    const names = new Map(result.routes.map(route => [route.id, route.name]));
    for (const { routeId, settlementId, cargo } of result.deliveries) {
      this.emit(STATE_EVENTS.TRADE_ROUTE_DELIVERED, { id: routeId, name: names.get(routeId)!, to: settlementId, cargo });
    }
    for (const { routeId, cargo } of result.raids) {
      this.emit(STATE_EVENTS.TRADE_ROUTE_RAIDED, { id: routeId, name: names.get(routeId)!, cargo });
    }
    for (const route of result.routes) {
      if (!route.paused) this.emit(STATE_EVENTS.TRADE_ROUTE_CHANGED, { id: route.id, name: route.name });
    }
  }
  getActiveSettlementId(): SettlementId { return this.active.id; }

  switchSettlement(id: SettlementId): boolean {
    const target = this.state.settlements.find(town => town.id === id && town.unlocked);
    if (!target) return false;
    if (target === this.active) return true;
    const from = this.active.id;
    this.syncActiveSettlement();
    this.active = target;
    this.state.activeSettlementId = id;
    this.state.worldMap = target.worldMap;
    this.state.buildings = target.buildings;
    this.state.productionCarry = target.productionCarry;
    this.worldMapAccessor = new WorldMapAccessor(target.worldMap);
    this.emit(STATE_EVENTS.SETTLEMENT_SWITCHED, { from, to: id });
    return true;
  }

  private nationalBuildings(): BuildingInstance[] {
    if (this.state.settlements.length === 1) return this.active.buildings;
    const c = this.nationalBuildingsCache;
    if (
      c
      && c.rev === this.nationalBuildingRev
      && c.settlementsLen === this.state.settlements.length
      && c.activeLen === this.state.buildings.length
    ) {
      return c.value;
    }
    const value = this.state.settlements.filter(s => s.unlocked).flatMap(s => s.buildings);
    this.nationalBuildingsCache = {
      rev: this.nationalBuildingRev,
      settlementsLen: this.state.settlements.length,
      activeLen: this.state.buildings.length,
      value,
    };
    return value;
  }

  private getWorkingDefIds(): ReadonlySet<string> {
    const len = this.state.buildings.length;
    const c = this.workingDefIdsCache;
    if (c && c.rev === this.nationalBuildingRev && c.buildingsLen === len) {
      return c.value;
    }
    const set = new Set<string>();
    const all = this.nationalBuildings();
    for (let i = 0; i < all.length; i++) {
      const b = all[i]!;
      if (b.status === 'working') set.add(b.defId);
    }
    this.workingDefIdsCache = { rev: this.nationalBuildingRev, buildingsLen: len, value: set };
    return set;
  }

  hasWorkingBuilding(defId: string): boolean {
    return this.getWorkingDefIds().has(defId);
  }

  getActiveClassNeedsSnapshot(town = this.active): Record<PopulationClass, ClassNeedState> {
    const stock = town.id === 'capital' ? this.state.resources : town.localStockpile;
    const grainOk = (stock.grain ?? 0) >= 1;
    const riteOk = (stock.rite ?? 0) >= 1;
    const f = this.fields.get(town)!;
    const c = f.classNeeds;
    if (c && c.grainOk === grainOk && c.riteOk === riteOk) return c.value;
    const value = classNeedsSnapshot(town.buildings, stock);
    f.classNeeds = { grainOk, riteOk, value };
    return value;
  }

  getTreasuryResources(): Readonly<Partial<Record<ResourceId, number>>> {
    const stock = this.state.resources;
    if (this.treasuryResourcesCache && sameResourceBagSnapshot(this.treasuryResourcesCache, stock)) {
      return this.treasuryResourcesCache.snap;
    }
    const next = makeResourceBagSnapshot(stock);
    this.treasuryResourcesCache = next;
    return next.snap;
  }

  getConstructionResources(): Readonly<SettlementState['localStockpile']> {
    const funds = this.getResources();
    if (this.active.id === 'capital') return funds;
    const available = { ...this.state.resources };
    for (const id of RESOURCE_IDS) {
      if (id !== 'people' && funds[id]) available[id] = (available[id] ?? 0) + funds[id]!;
    }
    return available;
  }

  /** 开工先扣本邑，不足由王都补齐。王都自身只使用国库，民力另按岗位占用。 */
  getConstructionSplit(id: ResourceId, amount: number) {
    const need = id !== 'people' && Number.isFinite(amount) ? Math.max(0, amount) : 0;
    const local = this.active.id === 'capital' ? 0 : Math.max(0, Math.min(this.active.localStockpile[id] ?? 0, need));
    const treasury = Math.max(0, Math.min(this.state.resources[id] ?? 0, need - local));
    return { local, treasury, missing: need - local - treasury };
  }

  private payConstructionCost(cost: SettlementState['localStockpile'] | undefined) {
    const available = this.getConstructionResources();
    return chargeBuildingCost(available, cost, (id, balance) => {
      const needed = (available[id] ?? 0) - balance;
      const { local, treasury } = this.getConstructionSplit(id, needed);
      if (local) this.active.localStockpile[id] = this.active.localStockpile[id]! - local;
      // A debit can never increase stock. Reapplying the storage cap here
      // would silently consume excess materials left after a granary removal.
      if (treasury) this.state.resources[id] = this.state.resources[id]! - treasury;
    });
  }

  /** C1：把古迹链的每一阶段物化为一条合成事件（trigger 概率 0，只由 pendingEventId 显式唤起）。 */
  private buildRelicEvents(): CourtEvent[] {
    const out: CourtEvent[] = [];
    for (const site of this.state.relicSites) {
      const chain = RELIC_CHAINS.find(c => c.id === site.chainId);
      if (!chain) continue;
      chain.stages.forEach((st, i) => {
        out.push({
          id: `relic_${site.id}_s${i}`,
          tags: ['抉择'],
          triggers: [{ condition: 'random', value: 0 }],
          contexts: [{ condition: 'default', title: st.title, desc: st.desc, descPlain: st.descPlain }],
          choices: st.choices.map(c => ({
            text: c.text, textPlain: c.textPlain, effects: [], removeEffects: [],
          })),
        });
      });
    }
    return out;
  }

  // full snapshot for UI rendering; per-frame hot paths should use lightweight getters below
  getState(): Readonly<GameState> {
    const snapshot = structuredClone(this.state);
    // structuredClone preserves the shared active-town and top-level array.
    for (let t = 0; t < snapshot.settlements.length; t++) {
      const originals = this.state.settlements[t]!.buildings;
      const copies = snapshot.settlements[t]!.buildings;
      for (let i = 0; i < copies.length; i++) this.snapshotBuildings.set(copies[i]!, originals[i]!);
    }
    return Object.freeze(snapshot);
  }

  private saveTilesCache: SaveTilesCache = new WeakMap();

  /** Capture immutable bytes before any asynchronous write. No reference to live state leaves this call. */
  captureSaveJson(now: number): string {
    return stringifySerializedSave(serialize({ ...this.state, lastSeenTimestamp: now }, now), this.saveTilesCache);
  }

  // lightweight getters: zero / shallow copy, safe to call every frame
  getSpeed(): 0 | 1 | 2 | 3 { return this.state.speed; }
  // Slice G：含模态 holder 的有效暂停态；timeSystem / HUD 都读这一份
  isAtCalendarLimit(): boolean { return this.state.currentDay >= MAX_CALENDAR_DAY; }
  isPaused(): boolean { return this.state.paused || this.pauseHolders.size > 0 || this.isAtCalendarLimit(); }

  /** 模态等系统的软暂停持有引用数 >0（区别于用户 space 暂停；c930-02 键盘守卫读取口）。 */
  hasPauseHolders(): boolean { return this.pauseHolders.size > 0; }
  hasPauseHolder(holder: string): boolean { return this.pauseHolders.has(holder); }
  isSolePauseHolder(holder: string): boolean { return this.pauseHolders.size === 1 && this.pauseHolders.has(holder); }
  /** 仅用于诊断 / 测试：玩家手动暂停标志（不含模态 holder） */
  getUserPaused(): boolean { return this.state.paused; }
  getCurrentDay(): number { return this.state.currentDay; }
  getSaveProgress() { return summarizeSave(this.state); }
  // returns a frozen shallow copy; safe to hold but not safe to mutate (callers shouldn't try)
  getActiveModifiers(): readonly ModifierInstance[] {
    const arr = this.state.activeModifiers;
    if (this.activeModifiersCache && sameArraySnapshot(this.activeModifiersCache, arr)) {
      return this.activeModifiersCache.snap;
    }
    const snap = Object.freeze([...arr]);
    this.activeModifiersCache = { ref: arr, len: arr.length, snap };
    return snap;
  }
  getBuildings(): readonly BuildingInstance[] {
    const arr = this.state.buildings;
    if (this.activeBuildingsCache && sameArraySnapshot(this.activeBuildingsCache, arr)) {
      return this.activeBuildingsCache.snap;
    }
    const snap = Object.freeze([...arr]);
    this.activeBuildingsCache = { ref: arr, len: arr.length, snap };
    return snap;
  }
  // shallow copy of resources dict; ~8 keys, cheap enough for per-frame use (Slice E Critical)
  getResources(): Readonly<Partial<Record<ResourceId, number>>> {
    const stock = this.active.localStockpile;
    if (this.activeResourcesCache && sameResourceBagSnapshot(this.activeResourcesCache, stock)) {
      return this.activeResourcesCache.snap;
    }
    const next = makeResourceBagSnapshot(stock);
    this.activeResourcesCache = next;
    return next.snap;
  }
  /** 当前住房上限（人口可增长到的最大值）= 基数 + working 建筑 housingCapacity，经 country_population_cap modifier 聚合。
   *  与 runPopulationTick 同口径，供 HUD 把"民"显示为 现有/上限（纪元式）。
   *  c1023-02：主体外迁 housingCapFor。 */
  getHousingCap(): number {
    const buildings = this.state.buildings;
    const modifiers = this.state.activeModifiers;
    const modLen = modifiers.length;
    const c = this.housingCapCache;
    if (
      c
      && c.rev === this.nationalBuildingRev
      && c.buildingsLen === buildings.length
      && c.mode === this.state.mode
      && c.modifiersRef === modifiers
      && c.modifiersLen === modLen
    ) {
      let hit = true;
      for (let i = 0; i < modLen; i++) {
        const m = modifiers[i]!;
        if (c.modIds[i] !== m.id || c.modRemainingDays[i] !== m.remainingDays) {
          hit = false;
          break;
        }
      }
      if (hit) return c.value;
    }
    const value = housingCapFor(this.state.mode, this.nationalBuildings(), modifiers);
    const modIds = new Array<string>(modLen);
    const modRemainingDays = new Array<number>(modLen);
    for (let i = 0; i < modLen; i++) {
      const m = modifiers[i]!;
      modIds[i] = m.id;
      modRemainingDays[i] = m.remainingDays;
    }
    this.housingCapCache = {
      rev: this.nationalBuildingRev,
      buildingsLen: buildings.length,
      mode: this.state.mode,
      modifiersRef: modifiers,
      modifiersLen: modLen,
      modIds,
      modRemainingDays,
      value,
    };
    return value;
  }
  /** 占用制：在役建筑(constructing+working)占用的劳力总和 = Σ def.cost.people。paused/derelict 不占编制。
   *  c1023-02：主体外迁 employedLaborOf。 */
  getEmployedLabor(): number {
    const buildings = this.state.buildings;
    const routes = this.state.tradeRoutes;
    const routesLen = routes.length;
    const c = this.employedLaborCache;
    if (
      c
      && c.rev === this.nationalBuildingRev
      && c.buildingsLen === buildings.length
      && c.routesRef === routes
      && c.routesLen === routesLen
    ) {
      let hit = true;
      for (let i = 0; i < routesLen; i++) {
        const r = routes[i]!;
        if (c.routeIds[i] !== r.id || c.routePaused[i] !== r.paused || c.routeModes[i] !== r.mode) {
          hit = false;
          break;
        }
      }
      if (hit) return c.value;
    }
    const value = employedLaborOf(this.nationalBuildings(), routes);
    const routeIds = new Array<string>(routesLen);
    const routePaused = new Array<boolean>(routesLen);
    const routeModes = new Array<string>(routesLen);
    for (let i = 0; i < routesLen; i++) {
      const r = routes[i]!;
      routeIds[i] = r.id;
      routePaused[i] = r.paused;
      routeModes[i] = r.mode;
    }
    this.employedLaborCache = {
      rev: this.nationalBuildingRev,
      buildingsLen: buildings.length,
      routesRef: routes,
      routesLen,
      routeIds,
      routePaused,
      routeModes,
      value,
    };
    return value;
  }
  /** 占用制：闲置劳力 = 总人口 − 已占用，clamp≥0。HUD 显示"民 闲置/总人口"，建造门槛用它。 */
  getIdleLabor(): number {
    return idleLaborOf(this.state.resources['people'] ?? 0, this.getEmployedLabor());
  }
  /** B-0：各阶层当前人口 */
  getPopulationClasses(): Readonly<PopulationClasses> {
    const pc = this.state.populationClasses;
    const c = this.populationClassesCache;
    if (c && c.farmer === pc.farmer && c.worker === pc.worker && c.soldier === pc.soldier && c.scholar === pc.scholar) {
      return c.snap;
    }
    const snap: Readonly<PopulationClasses> = Object.freeze({
      farmer: pc.farmer,
      worker: pc.worker,
      soldier: pc.soldier,
      scholar: pc.scholar,
    });
    this.populationClassesCache = {
      farmer: pc.farmer,
      worker: pc.worker,
      soldier: pc.soldier,
      scholar: pc.scholar,
      snap,
    };
    return snap;
  }
  /** B-0：各阶层占用详情 */
  getClassOccupation(): Readonly<ClassOccupation> {
    const buildings = this.state.buildings;
    const c = this.classOccupationCache;
    if (c && c.rev === this.nationalBuildingRev && c.buildingsLen === buildings.length) {
      return c.value;
    }
    const value = Object.freeze(computeClassOccupation(this.nationalBuildings(), getBuildingDef));
    this.classOccupationCache = { rev: this.nationalBuildingRev, buildingsLen: buildings.length, value };
    return value;
  }
  /** B-0：各阶层闲置人口 */
  getIdleByClass() { return getIdleByClass(this.state.populationClasses, this.getClassOccupation()); }
  /** B-0：转化队列 */
  getConversionQueue(): readonly ConversionOrder[] { return this.state.conversionQueue; }
  /** B-0：发起阶层转化。返回 false = 条件不满足。c1023-02：主体外迁 tryStartConversion。 */
  startConversion(from: PopulationClass, to: PopulationClass, count: number): boolean {
    return tryStartConversion(
      {
        buildings: this.nationalBuildings(),
        populationClasses: this.state.populationClasses,
        conversionQueue: this.state.conversionQueue,
      },
      from, to, count,
    );
  }
  /** c1023-04：解锁判定共用输入快照（原三方法各自内联组装的同一组集合同源化）。 */
  private unlockInput() {
    return {
      grade: this.state.grade,
      adoptedPolicyIds: this.getAdoptedPolicyIds(),
      builtWorkingDefIds: this.getWorkingDefIds(),
      completedDecreeIds: this.getCompletedDecreeIdSet(),
    };
  }

  /** 分阶段：建筑是否在当前阶段已解锁。c1023-04：主体外迁 buildingUnlocked。 */
  isBuildingUnlocked(def: BuildingDef): boolean {
    return buildingUnlocked(this.unlockInput(), def);
  }
  /** 建筑解锁详情（供 BuildPanel 区分展示）。c1023-04：主体外迁 buildingUnlockInfo。 */
  getBuildingUnlockInfo(def: BuildingDef, input = this.unlockInput()): { state: 'buildable' | 'grade_locked' | 'prereq_locked'; reason: string } {
    return buildingUnlockInfo(input, def);
  }

  /** One short-lived snapshot for a complete pass through the building list. */
  getBuildingUnlockSnapshot() {
    const input = this.unlockInput();
    return (def: BuildingDef) => this.getBuildingUnlockInfo(def, input);
  }

  /** 分阶段：国策是否已解锁（国格门槛 + prerequisites 全部已采纳）。c1023-04：主体外迁 policyUnlocked。 */
  isPolicyUnlocked(def: PolicyNode): boolean {
    return policyUnlocked(this.unlockInput(), def);
  }
  getLastSeenTimestamp(): number { return this.state.lastSeenTimestamp; }
  getRoadNetwork(town = this.active): ReturnType<typeof computeRoadNetwork> {
    return this.fields.get(town)!.roadNetwork ??= computeRoadNetwork(town.worldMap, town.buildings, this.state.mode === 'story');
  }

  private getEleganceField(town = this.active) {
    return this.fields.get(town)!.elegance ??= computeElegance(town.worldMap, town.buildings);
  }

  getEleganceAt(x: number, y: number): number {
    return tileElegance(this.getEleganceField(), x, y);
  }

  getBuildingElegance(index: number): number {
    return this.getEleganceField().buildings[index] ?? 0;
  }

  getBaseInfluenceGain(day: number): number {
    let bonus = 0;
    if (day % 10 === 0) {
      const settlements = this.state.settlements;
      for (let i = 0; i < settlements.length; i++) {
        const town = settlements[i]!;
        if (town.unlocked) bonus += this.getEleganceField(town).summary.influencePerTenDays;
      }
    }
    return this.state.grade + 1 + bonus;
  }

  getCityEleganceSummary() {
    return this.getEleganceField().summary;
  }

  private invalidateBuildingFields(town = this.active): void {
    this.fields.set(town, {});
    this.nationalBuildingRev++;
  }

  /** Keep other buildings' settled outputs when a player changes a single site. */
  private invalidateBuildingProduction(town: SettlementState, index: number, removed = false): void {
    const result = this.lastTownProduction.get(town);
    if (!result || index < 0 || index >= result.buildingDetails.length) return;
    const buildingDetails = result.buildingDetails.slice();
    if (removed) {
      buildingDetails.splice(index, 1);
      for (let next = index; next < buildingDetails.length; next++) {
        const detail = buildingDetails[next];
        if (detail) buildingDetails[next] = { ...detail, buildingIndex: next };
      }
    } else {
      // A changed site has no result until its next daily settlement.
      delete buildingDetails[index];
    }
    this.lastTownProduction.set(town, { ...result, buildingDetails });
  }

  private quoteRoadStone(cost: number) {
    const { local, treasury } = this.getConstructionSplit('stone', cost);
    return { local, treasury, missing: Math.max(0, cost - (local + treasury)) };
  }

  previewRoadBatch(cells: readonly RoadCell[], type: 0 | 1 | 2): RoadBatchPreview {
    const plan = planRoadBatch(this.worldMapAccessor, this.state.buildings, cells, type);
    if (!plan.ok) return plan;
    const quote = { changed: plan.changed, stoneCost: plan.stoneCost, ...this.quoteRoadStone(plan.stoneCost) };
    return quote.missing ? { ok: false, reason: 'insufficient_resources', ...quote } : { ok: true, ...quote };
  }

  placeRoadBatch(cells: readonly RoadCell[], type: 0 | 1 | 2): RoadBatchResult {
    const plan = planRoadBatch(this.worldMapAccessor, this.state.buildings, cells, type);
    if (!plan.ok) return plan;
    if (!plan.changed) return { ok: true, changed: 0, stoneCost: 0 };
    const { local, treasury, missing } = this.quoteRoadStone(plan.stoneCost);
    if (missing) return { ok: false, reason: 'insufficient_resources' };
    const edit: RoadEdit = {
      day: this.state.currentDay, type, previous: new Map(), debits: [],
      stoneCost: plan.stoneCost, changed: plan.changed,
    };
    if (local) edit.debits.push(stoneDebit(this.active, local));
    if (treasury) edit.debits.push(stoneDebit(this.state.settlements.find(town => town.id === 'capital')!, treasury));
    const map = this.state.worldMap;
    const roads = map.roads ??= Array<number>(map.width * map.height).fill(0);
    for (const index of plan.indices) {
      edit.previous.set(index, roads[index] ?? 0);
      roads[index] = type;
    }
    this.roadEdits.set(this.active.id, edit);
    this.applyRoadCosts(edit, false);
    return { ok: true, changed: plan.changed, stoneCost: plan.stoneCost };
  }

  getRoadUndo() {
    const edit = this.roadEdits.get(this.active.id);
    if (!edit || edit.day !== this.state.currentDay) return null;
    return { changed: edit.changed, stoneCost: edit.stoneCost, type: edit.type };
  }

  undoRoadBatch(): { ok: false; reason: 'expired' | 'blocked' | 'storage' } | { ok: true; changed: number; refunded: number } {
    const edit = this.roadEdits.get(this.active.id);
    if (!edit || edit.day !== this.state.currentDay) return { ok: false, reason: 'expired' };
    const blocker = roadUndoBlocker(edit, this.active);
    if (blocker) return { ok: false, reason: blocker };
    for (const [index, value] of edit.previous) this.state.worldMap.roads![index] = value;
    this.roadEdits.delete(this.active.id);
    this.applyRoadCosts(edit, true);
    return { ok: true, changed: edit.changed, refunded: edit.stoneCost };
  }

  private applyRoadCosts(edit: RoadEdit, refund: boolean): void {
    const sign = refund ? 1 : -1;
    for (const { owner, amount } of edit.debits) {
      owner.localStockpile.stone = (owner.localStockpile.stone ?? 0) + sign * amount;
    }
    this.fields.get(this.active)!.roadNetwork = undefined;
    this.fields.get(this.active)!.housingServices = undefined;
    this.fields.get(this.active)!.dailyRates = undefined;
    this.fields.get(this.active)!.housingUpgrade = undefined;
    this.state.lastPlayerActionDay = this.state.currentDay;
    if (edit.stoneCost) {
      this.emit(STATE_EVENTS.RESOURCES_CHANGED, { deltas: { stone: sign * edit.stoneCost }, reason: refund ? 'road_undo' : 'road_cost' });
    }
    this.emit(STATE_EVENTS.ROAD_CHANGED, { changed: edit.changed, stoneCost: refund ? 0 : edit.stoneCost });
  }

  getWorldMap(): WorldMapAccessor { return this.worldMapAccessor; }
  getPendingEventId(): string | null { return this.state.pendingEventId; }
  getLastEventDay(): number { return this.state.lastEventDay; }
  private static readonly EMPTY_ACTIVE_DECREES: readonly { id: string; currentStage: number; daysElapsed: number }[] = Object.freeze([]);

  getActiveDecrees(): readonly { id: string; currentStage: number; daysElapsed: number }[] {
    if (this.state.activeDecrees.length === 0) return GameStore.EMPTY_ACTIVE_DECREES;
    return Object.freeze(this.state.activeDecrees.map(d => ({ ...d })));
  }
  /** v1.0 #2：已完成的 decree id（链路解锁判定 + 历史记录） */
  getCompletedDecreeIds(): readonly string[] {
    const dec = this.state.completedDecreeIds;
    const cached = this.completedDecreeIdsCache;
    if (cached && cached.ref === dec && cached.len === dec.length) return cached.value;
    const value = Object.freeze([...dec]);
    this.completedDecreeIdsCache = { ref: dec, len: dec.length, value };
    return value;
  }
  getCompletedDecreeIdSet(): ReadonlySet<string> {
    const dec = this.state.completedDecreeIds;
    const dc = this.completedDecreeSetCache;
    if (dc && dc.ref === dec && dc.len === dec.length) return dc.value;
    const value = new Set(dec);
    this.completedDecreeSetCache = { ref: dec, len: dec.length, value };
    return value;
  }
  getAdoptedPolicyIds(): ReadonlySet<string> {
    const policies = this.state.policies;
    const cached = this.adoptedPolicySetCache;
    if (cached && cached.ref === policies && cached.len === policies.length && cached.rev === this.adoptedPolicyRev) {
      return cached.value;
    }
    const out = new Set<string>();
    for (let i = 0; i < policies.length; i++) {
      const p = policies[i]!;
      if (p.adopted) out.add(p.id);
    }
    this.adoptedPolicySetCache = { ref: policies, len: policies.length, rev: this.adoptedPolicyRev, value: out };
    return out;
  }
  // Slice G UI：暴露静态内容给右侧政策/朝令面板与朝议对话框
  getPolicies(): readonly PolicyNode[] { return this.policies; }
  getDecrees(): readonly RoyalDecree[] { return this.decrees; }
  getEvents(): readonly CourtEvent[] { return this.events; }
  /** 把 pendingEventId 解析成完整 CourtEvent 对象；找不到返回 null */
  getPendingEvent(): CourtEvent | null {
    const id = this.state.pendingEventId;
    if (id === null) return null;
    return this.events.find(e => e.id === id) ?? null;
  }
  getPendingEventDayStart(): number | null { return this.state.pendingEventDayStart; }
  /** Phase3：按当前状态（含故事双轴）选事件呈现文本变体（OQ-S3 控量）。EventModal 用之取代 contexts[0]。 */
  pickEventContext(event: CourtEvent): CourtEventContext {
    return selectContext(event, this.computeMetrics());
  }
  // Slice G 教程：当前 tutorialStepId（'tut_welcome' | 具体 step id | null=已结束）
  getTutorialStepId(): string | null { return this.state.tutorialStepId; }
  setTutorialStepId(id: string | null): void {
    if (this.state.tutorialStepId === id) return;
    this.state.tutorialStepId = id;
    // d914-18 已闭环（l1028-06）：映射放宽为 string | null，走类型化通道。
    this.emit(STATE_EVENTS.TUTORIAL_STEP_CHANGED, id);
  }

  // Phase4 新手引导：JIT 即时提示去重（已弹过的 trigger 持久化）
  private getSeenJitHintsCache(): { value: ReadonlySet<string>; allHistorianSeen: boolean } {
    const arr = this.state.seenJitHints;
    const cached = this.seenJitHintsSetCache;
    if (cached && cached.ref === arr && cached.len === arr.length) return cached;
    const value: ReadonlySet<string> = new Set(arr);
    let allHistorianSeen = value.size >= HISTORIAN_ADVICES.length;
    if (allHistorianSeen) {
      for (let i = 0; i < HISTORIAN_ADVICES.length; i++) {
        if (!value.has(HISTORIAN_ADVICES[i]!.id)) { allHistorianSeen = false; break; }
      }
    }
    const next = { ref: arr, len: arr.length, value, allHistorianSeen };
    this.seenJitHintsSetCache = next;
    return next;
  }

  getSeenJitHints(): ReadonlySet<string> {
    return this.getSeenJitHintsCache().value;
  }
  /** 标记某 JIT trigger 已弹过。返回 true=本次首标记（调用方据此决定是否真的弹），false=早已弹过。 */
  markJitHintSeen(trigger: string): boolean {
    if (this.state.seenJitHints.includes(trigger)) return false;
    this.state.seenJitHints.push(trigger);
    return true;
  }

  // v0.9 panel collapse — MapRenderer 算视口、BuildPanel/CourtPanel 自渲染
  getPanelCollapsed(side: PanelSide): boolean {
    return side === 'left' ? this.state.panelCollapsed.left : this.state.panelCollapsed.right;
  }
  setPanelCollapsed(side: PanelSide, collapsed: boolean): void {
    const cur = side === 'left' ? this.state.panelCollapsed.left : this.state.panelCollapsed.right;
    if (cur === collapsed) return;
    if (side === 'left') this.state.panelCollapsed.left = collapsed;
    else this.state.panelCollapsed.right = collapsed;
    // d914-18：同上
    this.emit(STATE_EVENTS.PANEL_COLLAPSED_CHANGED, { side, collapsed });
  }

  // subscribe API; emitter is intentionally not exposed publicly to prevent external emit injection
  on<K extends StateEventName>(event: K, fn: (payload: GameStateEventMap[K]) => void): void {
    this.emitter.on(event, fn as (...args: unknown[]) => void);
  }
  off<K extends StateEventName>(event: K, fn: (payload: GameStateEventMap[K]) => void): void {
    this.emitter.off(event, fn as (...args: unknown[]) => void);
  }
  /** P1：类型化事件发布面（内部实现仍走底层 emitter；新建/外部代码用这个拿编译期载荷校验）。 */
  emit<K extends StateEventName>(event: K, payload: GameStateEventMap[K]): void {
    this.emitter.emit(event, payload);
  }

  // ============== c1028-02（B 案落地，D1025-nod #8）：域回调注册表 ==============
  // 六域 io 闭包由「散在各薄委托内逐调新建」收敛为「构造期一次装配」——
  // 单一装配点＝事件副作用面的单一断点面。闭包只捕获 this，构造期装配与
  // 逐调装配行为等价；零行为变更门：全量 2031 绿＋GameState 接口块逐行比对。
  private io = {
    story: this.buildStoryIo(),
    population: this.buildPopulationIo(),
  };

  /** story 域七束 io（事件朝议/结算/古迹/主线/章节/双轴/NPC 动态）。逐字段与原内联实参同源。 */
  private buildStoryIo() {
    return {
      eventTick: {
        resolveEvent: (choiceIdx: number) => this.resolveEvent(choiceIdx),
        setPending: (eventId: string, dayStart: number) => {
          this.state.pendingEventId = eventId;
          this.state.pendingEventDayStart = dayStart;
        },
        emitTriggered: (payload: GameStateEventMap['state:eventTriggered']) =>
          this.emit(STATE_EVENTS.EVENT_TRIGGERED, payload),
        tryTriggerRelic: () => this.tryTriggerRelic(),
        computeMetrics: () => this.computeMetrics(),
      },
      resolveEvent: {
        applyRelicChoice: (siteIdx: number, stageIdx: number, ci: number) =>
          this.applyRelicChoice(siteIdx, stageIdx, ci),
        removeModifier: (rid: string) => this.removeModifier(rid),
        addModifier: (mod: Parameters<GameStore['addModifier']>[0]) => this.addModifier(mod),
        pushStoryAxis: (delta: { power?: number; production?: number } | undefined) =>
          this.pushStoryAxis(delta),
        emitResolved: (payload: GameStateEventMap['state:eventResolved']) =>
          this.emit(STATE_EVENTS.EVENT_RESOLVED, payload),
        clearPending: () => {
          this.state.pendingEventId = null;
          this.state.pendingEventDayStart = null;
        },
      },
      triggerRelic: {
        setPending: (eventId: string, dayStart: number) => {
          this.state.pendingEventId = eventId;
          this.state.pendingEventDayStart = dayStart;
        },
        emitTriggered: (payload: GameStateEventMap['state:eventTriggered']) =>
          this.emit(STATE_EVENTS.EVENT_TRIGGERED, payload),
      },
      storyTick: {
        emitUnified: (payload: GameStateEventMap['state:storyUnified']) =>
          this.emit(STATE_EVENTS.STORY_UNIFIED, payload),
        emitBulletin: (payload: GameStateEventMap['state:breathingBulletin']) =>
          this.emit(STATE_EVENTS.BREATHING_BULLETIN, payload),
        emitEnding: (payload: GameStateEventMap['state:storyEnding']) =>
          this.emit(STATE_EVENTS.STORY_ENDING, payload),
        advanceChapter: (chapter: number) => this.advanceStoryChapter(chapter),
      },
      advanceChapter: {
        emitNarration: (payload: GameStateEventMap['state:storyNarration']) =>
          this.emit(STATE_EVENTS.STORY_NARRATION, payload),
        clearTransitionPending: () => { this.storyTransitionPending = false; },
        emitChapterChanged: (payload: GameStateEventMap['state:storyChapterChanged']) =>
          this.emit(STATE_EVENTS.STORY_CHAPTER_CHANGED, payload),
      },
      pushStoryAxis: {
        emitNarration: (payload: GameStateEventMap['state:storyNarration']) =>
          this.emit(STATE_EVENTS.STORY_NARRATION, payload),
      },
      npcDynamics: {
        addResource: (id: ResourceId, delta: number, reason: string) =>
          this.addResource(id, delta, reason),
        adjustMorale: (delta: number, reason: string) => this.adjustMorale(delta, reason),
        adjustWrath: (delta: number, reason: string) => this.adjustWrath(delta, reason),
        emitActChanged: (payload: GameStateEventMap['state:actChanged']) =>
          this.emit(STATE_EVENTS.ACT_CHANGED, payload),
        emitNpcAction: (payload: GameStateEventMap['state:npcAction']) =>
          this.emit(STATE_EVENTS.NPC_ACTION, payload),
        emitNpcDynamicsTick: () => this.emit(STATE_EVENTS.NPC_DYNAMICS_TICK, undefined),
      },
    };
  }

  /** population 域两束 io（人口增长/缺粮减员）。逐字段与原内联实参同源。 */
  private buildPopulationIo() {
    return {
      populationTick: {
        addPeople: (delta: number, reason: string) => {
          // ID-1：addResource 内部 clamp 到 [0,9999]，用"调用前后的实际差值"同步阶层
          const before = this.state.resources['people'] ?? 0;
          this.addResource('people', delta, reason);
          return (this.state.resources['people'] ?? 0) - before;
        },
        setPeopleClamped: (v: number) => this.setResourceClamped('people', v),
        shrinkClasses: (n: number) => this.shrinkPopulationClasses(n),
      },
      starvationTick: {
        addResource: (id: ResourceId, delta: number, reason: string) =>
          this.addResource(id, delta, reason),
        adjustMorale: (delta: number, reason: string) => this.adjustMorale(delta, reason),
        adjustWrath: (delta: number, reason: string) => this.adjustWrath(delta, reason),
        moraleShortPenalty: () => {
          // 原 runStarvationTick 直写（不发 MORALE_CHANGED）；民心与 adjustMorale 读同一 state，次序保真
          this.state.playerMorale = Math.max(0, this.state.playerMorale - 1);
        },
      },
    };
  }
  listenerCount(event: string): number { return this.emitter.listenerCount(event); }

  /** 资源存储上限基数（无仓廪时）→ c1023-01 已外迁 domains/resourceDomain（RESOURCE_CAP_BASE，值不变）。 */

  /**
   * 资源存储上限。BUG-B（2026-06-19）：接线 bld_granary 的"储量上限 +50%"死功能——
   * 每座 working 仓廪让存储类资源上限 ×1.5 线性叠加、封顶 ×3（防把"爆仓"重新架空）。
   * people 不走此路（其真实约束是住房上限 getHousingCap），仅用基数防溢出。
   */
  private storageCapForTown(town: SettlementState): number {
    const buildings = town.buildings;
    const field = this.fields.get(town);
    const c = field?.storageCap;
    if (c && c.rev === this.nationalBuildingRev && c.buildingsRef === buildings && c.buildingsLen === buildings.length) {
      return c.value;
    }
    const value = resourceCapFor('grain', buildings);
    if (field) {
      field.storageCap = { rev: this.nationalBuildingRev, buildingsRef: buildings, buildingsLen: buildings.length, value };
    }
    return value;
  }

  getResourceCap(id: ResourceId): number {
    if (id === 'people') return RESOURCE_CAP_BASE;
    if (this.active.buildings === this.state.buildings) return this.storageCapForTown(this.active);
    return resourceCapFor(id, this.state.buildings);
  }

  /**
   * c925-6c4b：NaN 整笔拒绝（保持原值），不把 NaN 写进库存。
   * 旧式 `Math.min(cap, Math.max(0, Math.floor(NaN)))` 逐层透传 NaN ⇒ 顶栏从此恒显 NaN，
   * 且 `NaN >= 造价` 恒 false 会让玩家永久买不起该资源。
   * 溢出（±Infinity）**不走此闸**：Math.max/min 已把它稳定钳到 0 / 上限，属既有正确行为，
   * 由 priceBoundaryClamp.test.ts 的溢出例钉住（收窄口径见 result A2）。
   */
  private _nanDropWarned = new Set<ResourceId>();
  private readonly setResourceClampedBound = (id: ResourceId, value: number): void => {
    this.setResourceClamped(id, value);
  };

  private setResourceClamped(id: ResourceId, value: number): void {
    // c1023-01：钳制换算外迁 clampResourceValue（NaN→null）；告警去重与库存写入仍在此（副作用归 store）
    const cap = id === 'people' ? RESOURCE_CAP_BASE : this.storageCapForTown(this.capital);
    const clamped = clampResourceValue(value, cap);
    if (clamped === null) {
      // c1006-02（c1004-20 三选·推荐组合①）：NaN 增量静默丢弃点补 warn（带去重护栏：
      // 同 id 首条后静默，防上游 bug 持续时每 tick 刷屏）。
      if (!this._nanDropWarned.has(id)) {
        this._nanDropWarned.add(id);
        console.warn('[resources] NaN increment dropped:', id,
          new Error().stack?.split('\n')[2]);
      }
      return;
    }
    this.state.resources[id] = clamped;
  }

  /**
   * P1 信息可视化：每日出入快照（纯读、无副作用）。
   * 复用 computeDailyRates（与每日生产 tick 同源口径）+ 当前人口阶层口粮/衣甲/俸钱消耗。
   * 给 HUD 供需面板（ProductionPanel）用——生产面板即主战场（戴森球/纪元 1800 供需表启示）。
   */
  getDailyRates(): Partial<Record<ResourceId, DailyRateRow>> {
    const field = this.fields.get(this.active);
    const logistics = this.getRoadNetwork().buildings;
    const buildings = this.state.buildings;
    const modifiers = this.state.activeModifiers;
    const map = this.state.worldMap;
    const stock = this.active.localStockpile;
    const carry = this.state.productionCarry;
    const isCapital = this.active.id === 'capital';
    const pc = this.state.populationClasses;
    const modLen = modifiers.length;

    const cached = field?.dailyRates;
    if (
      cached
      && cached.logisticsRef === logistics
      && cached.buildingsRef === buildings
      && cached.buildingsLen === buildings.length
      && cached.modifiersRef === modifiers
      && cached.modLen === modLen
      && cached.mapRef === map
      && cached.isCapital === isCapital
      && cached.carryRef === carry
      && (!isCapital || (
        cached.farmer === pc.farmer
        && cached.worker === pc.worker
        && cached.soldier === pc.soldier
        && cached.scholar === pc.scholar
      ))
    ) {
      let hit = true;
      for (let i = 0; i < modLen; i++) {
        const m = modifiers[i]!;
        if (
          cached.modIds[i] !== m.id
          || cached.modEffectsLens[i] !== m.effects.length
          || cached.modRemainingDays[i] !== m.remainingDays
        ) {
          hit = false;
          break;
        }
      }
      if (hit) {
        for (let i = 0; i < RESOURCE_IDS.length; i++) {
          if (cached.stocks[i] !== (stock[RESOURCE_IDS[i]!] ?? 0)) {
            hit = false;
            break;
          }
        }
      }
      if (hit) {
        let carryCount = 0;
        const cv = cached.carryValues;
        for (const k in carry) {
          if (!Object.prototype.hasOwnProperty.call(carry, k)) continue;
          carryCount++;
          if (!(k in cv) || cv[k as ResourceId] !== (carry[k as ResourceId] ?? 0)) {
            hit = false;
            break;
          }
        }
        if (hit && carryCount !== cached.carryKeyCount) hit = false;
      }
      if (hit) return cached.value;
    }

    const value = dailyRatesSnapshot(this.dailyRatesInput());
    if (field) {
      const modIds = new Array<string>(modLen);
      const modEffectsLens = new Array<number>(modLen);
      const modRemainingDays = new Array<number>(modLen);
      for (let i = 0; i < modLen; i++) {
        const m = modifiers[i]!;
        modIds[i] = m.id;
        modEffectsLens[i] = m.effects.length;
        modRemainingDays[i] = m.remainingDays;
      }
      const stocks = new Array<number>(RESOURCE_IDS.length);
      for (let i = 0; i < RESOURCE_IDS.length; i++) {
        stocks[i] = stock[RESOURCE_IDS[i]!] ?? 0;
      }
      const carryValues: Partial<Record<ResourceId, number>> = {};
      let carryKeyCount = 0;
      for (const k in carry) {
        if (!Object.prototype.hasOwnProperty.call(carry, k)) continue;
        carryValues[k as ResourceId] = carry[k as ResourceId] ?? 0;
        carryKeyCount++;
      }
      field.dailyRates = {
        logisticsRef: logistics,
        buildingsRef: buildings,
        buildingsLen: buildings.length,
        modifiersRef: modifiers,
        modLen,
        modIds,
        modEffectsLens,
        modRemainingDays,
        mapRef: map,
        isCapital,
        farmer: pc.farmer,
        worker: pc.worker,
        soldier: pc.soldier,
        scholar: pc.scholar,
        stocks,
        carryRef: carry,
        carryKeyCount,
        carryValues,
        value,
      };
    }
    return value;
  }

  private dailyRatesInput(): DailyRatesInput & { worldMap: WorldMap } {
    return {
      logistics: this.getRoadNetwork().buildings,
      fractionalCarry: this.state.productionCarry,
      worldMap: this.state.worldMap,
      buildings: this.state.buildings,
      populationClasses: this.active.id === 'capital' ? this.state.populationClasses : createDefaultPopulation(0),
      resources: this.active.localStockpile,
      settlementBiomeMul: SETTLEMENT_DEFS[this.active.id].productionMul,
      activeModifiers: this.state.activeModifiers,
      classNeeds: this.getActiveClassNeedsSnapshot(),
    };
  }

  getFarmPlan(count?: number) {
    return planFarms(this.dailyRatesInput(), this.getConstructionResources().wood ?? 0,
      this.placementLabor(), count);
  }

  previewFarmYield(x: number, y: number) {
    return farmYieldAt(this.dailyRatesInput(), this.getRoadNetwork(), this.state.mode === 'story', x, y);
  }

  addResource(id: ResourceId, amount: number, reason?: string): void {
    // c925-6c4b：NaN 增量连库存带事件一起拒绝——只挡库存不挡事件会把 NaN 的 deltas
    // 推给 HUD（顶栏 / ProductionPanel）。±Infinity 不在此拦，交由 setResourceClamped 钳到 0 / 上限。
    if (Number.isNaN(amount)) return;
    const current = this.state.resources[id] ?? 0;
    this.setResourceClamped(id, current + amount);
    const deltas: Partial<Record<ResourceId, number>> = { [id]: amount };
    // d914-18：同上
    this.emit(STATE_EVENTS.RESOURCES_CHANGED, { deltas, reason });
  }

  /** 开局暂停保护：玩家第一次有意义操作时自动启动时间流 */
  private autoUnpause(): void {
    if (this.state.paused && this.state.currentDay === 0) {
      this.setPaused(false);
    }
  }

  /** 自动招募：将闲置人口从其他阶层转入目标阶层，优先从农民抽调。c1023-02：主体外迁 recruitToClasses。 */
  private autoRecruitToClass(targetCls: PopulationClass, needed: number): void {
    recruitToClasses(this.state.populationClasses, this.getClassOccupation(), targetCls, needed);
  }

  setSpeed(s: 0 | 1 | 2 | 3): void {
    if (this.state.speed === s || this.isAtCalendarLimit()) return;
    this.state.speed = s;
    this.autoUnpause();
    // d914-18：同上
    this.emit(STATE_EVENTS.SPEED_CHANGED, s);
  }

  setPaused(b: boolean): void {
    if (this.state.paused === b || this.isAtCalendarLimit()) return;
    const wasEffective = this.isPaused();
    this.state.paused = b;
    const isEffective = this.isPaused();
    if (wasEffective !== isEffective) {
      // d914-18：同上
      this.emit(STATE_EVENTS.PAUSED_CHANGED, isEffective);
    }
  }

  /**
   * Slice G：模态（EventModal/TutorialModal）请求"软暂停"。
   * - holder 是字符串 key（同 holder 重入是 idempotent）
   * - 仅当 effective paused 由 false→true 时才 emit PAUSED_CHANGED
   */
  requestPause(holder: string): void {
    if (this.pauseHolders.has(holder)) return;
    const wasEffective = this.isPaused();
    this.pauseHolders.add(holder);
    if (!wasEffective) this.emit(STATE_EVENTS.PAUSED_CHANGED, true);
  }

  /** 与 requestPause 配对；同 holder 多次释放是 idempotent */
  releasePause(holder: string): void {
    if (!this.pauseHolders.has(holder)) return;
    this.pauseHolders.delete(holder);
    if (!this.isPaused()) this.emit(STATE_EVENTS.PAUSED_CHANGED, false);
  }

  addModifier(instance: ModifierInstance): void {
    validateModifierInstance(instance);
    if (!instance.stackable) {
      const existing = this.state.activeModifiers.find(m => m.id === instance.id);
      if (existing) return;
    }
    this.state.activeModifiers.push(instance);
    this.playerRenownCache = undefined;
    this.emit(STATE_EVENTS.MODIFIER_ADDED, instance);
  }

  removeModifier(id: string): void {
    this.state.activeModifiers = this.state.activeModifiers.filter(m => m.id !== id);
    this.playerRenownCache = undefined;
    this.emit(STATE_EVENTS.MODIFIER_REMOVED, { id });
  }

  /** The read-only labor gate shared by placement and its map preview. */
  hasLaborForPlacement(requiredPeople: number): boolean {
    if (!(requiredPeople > 0)) return true;
    return this.placementLabor() >= requiredPeople;
  }

  private placementLabor(): number {
    const occ = this.getClassOccupation();
    const totalIdle = totalPopulation(this.state.populationClasses)
      - (occ.farmer + occ.worker + occ.soldier + occ.scholar);
    return Math.max(0, totalIdle - routeLaborOf(this.state.tradeRoutes));
  }

  placeBuilding(def: BuildingDef, gridX: number, gridY: number, bounds: MapBounds): PlacementResult {
    const result = canPlace(
      this.getConstructionResources(), this.state.buildings, def, gridX, gridY, bounds, this.worldMapAccessor,
    );
    if (!result.ok) return result;

    const building: BuildingInstance = {
      defId: def.id,
      position: { x: gridX, y: gridY },
      status: 'constructing',
      tier: def.tier,
      constructionProgress: 0,
      modifiers: [],
    };
    return this.startBuildingConstruction(def, building, true);
  }

  /** Shared paid start: finish state changes before notifying synchronous observers. */
  private startBuildingConstruction(def: BuildingDef, building: BuildingInstance, append: boolean): PlacementResult {
    if (costUnaffordable(this.getConstructionResources(), def.cost)) return { ok: false, reason: 'insufficient_resources' };
    const requiredPeople = def.cost.people ?? 0;
    if (!this.hasLaborForPlacement(requiredPeople)) return { ok: false, reason: 'insufficient_labor' };
    if (requiredPeople > 0) this.autoRecruitToClass(def.classType ?? 'farmer', requiredPeople);
    const deltas = this.payConstructionCost(def.cost);
    building.status = 'constructing';
    building.constructionProgress = 0;
    if (append) this.state.buildings.push(building);
    this.invalidateBuildingFields();
    this.state.lastPlayerActionDay = this.state.currentDay;
    if (Object.keys(deltas).length > 0) {
      this.emit(STATE_EVENTS.RESOURCES_CHANGED, { deltas, reason: 'building_cost' });
    }
    this.emit(STATE_EVENTS.BUILDING_PLACED, building);
    this.autoUnpause();
    return { ok: true };
  }

  /** Reserve only a legal footprint; payment and unlock checks occur when committed. */
  placeBlueprint(def: BuildingDef, x: number, y: number, bounds: MapBounds): PlacementResult {
    if (isAdvancedHousing(def.id)) return { ok: false, reason: 'upgrade_only' };
    const result = canPlaceFootprint(this.state.buildings, def, x, y, bounds, this.worldMapAccessor);
    if (!result.ok) return result;
    const instance: BuildingInstance = {
      defId: def.id, position: { x, y }, status: 'blueprint', tier: def.tier,
      constructionProgress: 0, modifiers: [],
    };
    this.state.buildings.push(instance);
    this.invalidateBuildingFields();
    this.state.lastPlayerActionDay = this.state.currentDay;
    this.emit(STATE_EVENTS.BLUEPRINT_PLACED, instance);
    return { ok: true };
  }

  private inspectBlueprint(index: number, input?: UnlockInput):
    { ok: true; def: BuildingDef; instance: BuildingInstance } | Extract<ConstructionOperationResult, { ok: false }> {
    const instance = this.state.buildings[index];
    if (!instance) return { ok: false, reason: 'unknown_building' };
    if (instance.status !== 'blueprint') return { ok: false, reason: 'not_blueprint' };
    const def = getBuildingDef(instance.defId);
    if (!def) return { ok: false, reason: 'unknown_def' };
    if (!buildingUnlocked(input ?? this.unlockInput(), def)) return { ok: false, reason: 'locked' };
    const spatial = canPlaceFootprint(this.state.buildings, def, instance.position.x, instance.position.y,
      this.worldMapAccessor.getDimensions(), this.worldMapAccessor, index);
    if (!spatial.ok) return spatial;
    return { ok: true, def, instance };
  }

  commitBlueprint(index: number): ConstructionOperationResult {
    const candidate = this.inspectBlueprint(index);
    if (!candidate.ok) return candidate;
    return this.startBuildingConstruction(candidate.def, candidate.instance, false);
  }

  previewBlueprintBatch(): BlueprintBatchPreview {
    const input = this.unlockInput();
    return planBlueprintBatch(this.state.buildings, this.getConstructionResources(), this.placementLabor(),
      index => this.inspectBlueprint(index, input), (id, amount) => this.getConstructionSplit(id, amount));
  }

  private blueprintBatchDepth = 0;
  get committingBlueprints(): boolean { return this.blueprintBatchDepth > 0; }

  /** Keep per-building events synchronous, but let renderers paint the final state once. */
  commitAllBlueprints(): BlueprintCommitSummary {
    const summary: BlueprintCommitSummary = { committed: 0, skipped: 0, results: [] };
    const blueprints = this.state.buildings.filter(b => b.status === 'blueprint');
    if (!blueprints.length) return summary;
    this.blueprintBatchDepth++;
    try {
      for (const instance of blueprints) {
        const index = this.state.buildings.indexOf(instance);
        const result = this.commitBlueprint(index);
        summary.results.push({ index, result });
        if (result.ok) summary.committed++;
        else summary.skipped++;
      }
    } finally {
      this.blueprintBatchDepth--;
      if (!this.committingBlueprints) this.emit(STATE_EVENTS.BLUEPRINT_BATCH_FINISHED, undefined);
    }
    return summary;
  }

  /** Read-only relocation preview, including material affordability and hard terrain rules. */
  canRelocateBuilding(index: number, newX: number, newY: number, bounds: MapBounds = this.worldMapAccessor.getDimensions()): ConstructionOperationResult {
    const instance = this.state.buildings[index];
    if (!instance) return { ok: false, reason: 'unknown_building' };
    if (instance.status !== 'working' && instance.status !== 'blueprint') return { ok: false, reason: 'invalid_status' };
    const def = getBuildingDef(instance.defId);
    if (!def) return { ok: false, reason: 'unknown_def' };
    const spatial = canPlaceFootprint(this.state.buildings, def, newX, newY,
      bounds, this.worldMapAccessor, index);
    if (!spatial.ok) return spatial;
    if (instance.position.x === newX && instance.position.y === newY) return { ok: true };
    const cost = relocationCost(def.cost, instance.status, this.state.mode, this.state.currentDay);
    if (costUnaffordable(this.getConstructionResources(), cost)) return { ok: false, reason: 'insufficient_resources' };
    return { ok: true };
  }

  relocateBuilding(index: number, newX: number, newY: number, bounds: MapBounds = this.worldMapAccessor.getDimensions()): ConstructionOperationResult {
    const result = this.canRelocateBuilding(index, newX, newY, bounds);
    if (!result.ok) return result;
    const instance = this.state.buildings[index]!;
    const def = getBuildingDef(instance.defId)!;
    const from = { ...instance.position };
    if (from.x === newX && from.y === newY) return { ok: true };
    const cost = relocationCost(def.cost, instance.status, this.state.mode, this.state.currentDay);
    const deltas = this.payConstructionCost(cost);
    instance.position = { x: newX, y: newY };
    this.invalidateBuildingFields();
    this.invalidateBuildingProduction(this.active, index);
    this.state.lastPlayerActionDay = this.state.currentDay;
    if (Object.keys(deltas).length) this.emit(STATE_EVENTS.RESOURCES_CHANGED, { deltas, reason: 'building_relocation' });
    this.emit(STATE_EVENTS.BUILDING_RELOCATED, { instance, from, to: { ...instance.position } });
    return { ok: true };
  }

  /**
   * v0.9 建筑升级（纪元 1800 风格 chain）：原地把 T1 → T2 / T2 → T3。
   *
   * 失败原因：
   * - unknown_building: 该坐标没有建筑
   * - not_working: 建筑还在建造 / 升级中 / 废弃，不能起新升级
   * - already_upgrading: upgradingTo 已被设
   * - no_upgrade_path: 当前 def 没有 upgradesTo
   * - unknown_def / unknown_target_def: 数据丢失
   * - prerequisites_unmet: target def 的 upgradeRequires（前置建筑/国策）未满足
   * - insufficient_resources: 资源不足
   *
   * 成功路径：扣 upgradeCost → status='constructing' + upgradingTo=target →
   * tickDay 推进 upgradeTime 天后 finishUpgrade()（事件 BUILDING_UPGRADED）。
   */
  upgradeBuilding(x: number, y: number) {
    const index = this.state.buildings.findIndex(b => b.position.x === x && b.position.y === y);
    return this.startUpgrade(index);
  }

  private housingServices() {
    return this.fields.get(this.active)!.housingServices ??= housingCoverage(this.state.worldMap, this.state.buildings);
  }

  evaluateHousingUpgrade(index: number) {
    return evaluateHousing(this.state.buildings, index, this.getConstructionResources(),
      this.getBuildingElegance(index), this.housingServices());
  }

  /** 逐户核对晋升条件。各户对同一份现有库存核算，实际开工仍依次扣料。 */
  getHousingUpgradeSummary() {
    const buildings = this.state.buildings;
    if (buildings.length === 0) return GameStore.EMPTY_HOUSING_UPGRADE;
    const field = this.fields.get(this.active);
    const elegance = this.getEleganceField();
    const services = this.housingServices();
    const resources = this.getConstructionResources();
    const cached = field?.housingUpgrade;
    if (
      cached
      && cached.buildingsRef === buildings
      && cached.buildingsLen === buildings.length
      && cached.eleganceRef === elegance
      && cached.servicesRef === services
    ) {
      if (cached.resourcesRef === resources) return cached.value;
      let resSame = true;
      let k = 0;
      for (let i = 0; i < RESOURCE_IDS.length; i++) {
        const id = RESOURCE_IDS[i]!;
        if (id === 'people') continue;
        if (cached.resourceVals[k++] !== (resources[id] ?? 0)) { resSame = false; break; }
      }
      if (resSame) return cached.value;
    }
    const blockers = new Map<string, number>();
    let eligible = 0, candidates = 0;
    for (let index = 0; index < buildings.length; index++) {
      const building = buildings[index]!;
      if (!housingTarget(building.defId) || building.status !== 'working' || building.upgradingTo) continue;
      candidates++;
      const result = evaluateHousing(buildings, index, resources, elegance.buildings[index] ?? 0, services);
      if (result.eligible) eligible++;
      for (const reason of result.missing) blockers.set(reason, (blockers.get(reason) ?? 0) + 1);
    }
    const missing = Array.from(blockers, ([reason, count]) => ({ reason, count }));
    const value = { eligible, candidates, missing };
    if (field) {
      const resourceVals: number[] = [];
      for (let i = 0; i < RESOURCE_IDS.length; i++) {
        const id = RESOURCE_IDS[i]!;
        if (id !== 'people') resourceVals.push(resources[id] ?? 0);
      }
      field.housingUpgrade = {
        buildingsRef: buildings,
        buildingsLen: buildings.length,
        eleganceRef: elegance,
        servicesRef: services,
        resourcesRef: resources,
        resourceVals,
        value,
      };
    }
    return value;
  }

  canUpgradeHousing(index: number): boolean {
    return this.evaluateHousingUpgrade(index).eligible;
  }

  upgradeHousing(index: number) {
    const target = housingTarget(this.state.buildings[index]?.defId ?? '');
    if (!target) return { ok: false as const, reason: 'no_upgrade_path' };
    return this.startUpgrade(index, target);
  }

  upgradeAllEligibleHousing() {
    const summary = { upgraded: 0, skipped: 0 };
    const candidates = this.state.buildings.filter(b => housingTarget(b.defId));
    for (const b of candidates) {
      if (this.upgradeHousing(this.state.buildings.indexOf(b)).ok) summary.upgraded++;
      else summary.skipped++;
    }
    return summary;
  }

  private startUpgrade(index: number, selectedTarget?: string): { ok: true } | { ok: false; reason: string; missing?: string[] } {
    const inst = this.state.buildings[index];
    if (!inst) return { ok: false, reason: 'unknown_building' };
    const { x, y } = inst.position;
    if (inst.upgradingTo) return { ok: false, reason: 'already_upgrading' };
    if (inst.status !== 'working') return { ok: false, reason: 'not_working' };
    const fromDef = getBuildingDef(inst.defId);
    if (!fromDef) return { ok: false, reason: 'unknown_def' };
    // c1012-01 案a：upgradesTo 数组化——取首目标（现数据各建筑 ≤1 目标；
    // 多目标选择交互属数据增长后续，非本单面）。
    // 迁移例：旧标量形态（外部内容/旧夹具）在此归一为单元素数组——读写两侧兼容。
    // c1023-04：归一式外迁 normalizeUpgradeTargets。
    const upgradeTargets = normalizeUpgradeTargets(fromDef);
    if (upgradeTargets.length === 0) return { ok: false, reason: 'no_upgrade_path' };
    const targetId = selectedTarget ?? upgradeTargets[0];
    if (selectedTarget && !upgradeTargets.includes(selectedTarget)) return { ok: false, reason: 'no_upgrade_path' };
    if (targetId && isAdvancedHousing(targetId)) {
      const evaluation = this.evaluateHousingUpgrade(index);
      if (!evaluation.eligible || evaluation.targetId !== targetId) {
        return { ok: false, reason: 'prerequisites_unmet', missing: evaluation.missing };
      }
    }
    const toDef = targetId === undefined ? undefined : getBuildingDef(targetId);
    if (!toDef) return { ok: false, reason: 'unknown_target_def' };
    if (this.worldMapAccessor.hasRoad(x, y, toDef.size.width, toDef.size.height)) return { ok: false, reason: 'overlap' };
    if (!meetsTerrainPlacement(toDef, x, y, this.worldMapAccessor)) {
      return { ok: false, reason: 'unbuildable_terrain' };
    }
    // A planned footprint is reserved even before it starts construction.
    const overlapsBlueprint = this.state.buildings.some(b => {
      if (b.status !== 'blueprint') return false;
      const blueprintDef = getBuildingDef(b.defId);
      return !blueprintDef || aabbOverlap(x, y, toDef.size.width, toDef.size.height,
        b.position.x, b.position.y, blueprintDef.size.width, blueprintDef.size.height);
    });
    if (overlapsBlueprint) return { ok: false, reason: 'overlap' };

    // 前置（bld_*=已建建筑；pol_*=已采纳国策；decree_*=已完成朝令）
    const builtDefIds = new Set(
      this.state.buildings.filter(b => b.status === 'working').map(b => b.defId),
    );
    const adoptedPolicyIds = this.getAdoptedPolicyIds();
    const completedDecrees = this.getCompletedDecreeIdSet();
    const missing: string[] = [];
    for (const req of toDef.upgradeRequires) {
      if (req.startsWith('pol_')) {
        if (!adoptedPolicyIds.has(req)) missing.push(req);
      } else if (req.startsWith('decree_')) {
        if (!completedDecrees.has(req)) missing.push(req);
      } else {
        if (!builtDefIds.has(req)) missing.push(req);
      }
    }
    if (missing.length > 0) return { ok: false, reason: 'prerequisites_unmet', missing };

    // B-0 占用制：升级需要额外总闲置人口（net = 新需求 - 旧占用）
    const toRequiredPeople = toDef.cost.people ?? 0;
    const fromPeople = fromDef.cost.people ?? 0;
    const netNeeded = Math.max(0, toRequiredPeople - fromPeople);
    if (!this.hasLaborForPlacement(netNeeded)) return { ok: false, reason: 'insufficient_labor' };

    // 资源：升级专用 cost；未给则回退到 toDef.cost（c1023-04：预检/扣费外迁 costUnaffordable / chargeBuildingCost）
    const cost = toDef.upgradeCost ?? toDef.cost;
    if (costUnaffordable(this.getConstructionResources(), cost)) {
      return { ok: false, reason: 'insufficient_resources' };
    }
    const deltas = this.payConstructionCost(cost);

    inst.upgradingTo = toDef.id;
    inst.constructionProgress = 0;
    inst.status = 'constructing';
    this.invalidateBuildingFields();
    this.invalidateBuildingProduction(this.active, index);

    if (Object.keys(deltas).length > 0) {
      this.emit(STATE_EVENTS.RESOURCES_CHANGED, { deltas, reason: 'building_upgrade' });
    }
    return { ok: true };
  }

  /** 拆除建筑（按引用定位）。返还 50% 非民材料；释放占用劳力（employedLabor 自动重算）。
   *  constructing/working 都可拆。找不到返回 false。 */
  removeBuilding(instance: BuildingInstance): boolean {
    if (!instance?.position) return false;
    const original = this.snapshotBuildings.get(instance) ?? instance;
    if (original.defId !== instance.defId || original.status !== instance.status
      || original.position.x !== instance.position.x || original.position.y !== instance.position.y) return false;
    const idx = this.state.buildings.indexOf(original);
    const removed = idx !== -1 ? this.state.buildings[idx] : undefined;
    if (!removed) return false;
    this.state.buildings.splice(idx, 1);
    this.invalidateBuildingFields();
    this.invalidateBuildingProduction(this.active, idx, true);
    const def = getBuildingDef(removed.defId);
    // c1023-04：半价返还外迁 buildingRefundDeltas（50% 非民材料；占用制民不返还）
    const refund = removed.status === 'blueprint' ? {} : buildingRefundDeltas(def?.cost);
    const receipt = planStockDeposit(this.active, refund);
    const stock = this.active.localStockpile;
    for (const id of RESOURCE_IDS) {
      const amount = receipt.received[id];
      if (amount) stock[id] = (stock[id] ?? 0) + amount;
    }
    if (Object.keys(receipt.received).length > 0) {
      this.emit(STATE_EVENTS.RESOURCES_CHANGED, { deltas: receipt.received, reason: 'building_refund' });
    }
    this.emit(STATE_EVENTS.BUILDING_REMOVED, { instance: removed, receipt });
    return true;
  }

  applyDayDeltas(deltas: Readonly<Partial<Record<ResourceId, number>>>): void {
    // c1023-01：遍历循环外迁 applyResourceDeltas（序/跳过语义逐字保持）；RESOURCES_CHANGED 仍在此发
    applyResourceDeltas(this.state.resources, deltas, this.setResourceClampedBound);
    this.emit(STATE_EVENTS.RESOURCES_CHANGED, { deltas });
  }

  // Advance exactly ONE day. TimeSystem calls this in a loop; emitting per-day ensures
  // multi-season / multi-year boundaries are not silently skipped.
  // 日历推进是前置步；随后按 dayPipeline.DAY_PHASE_ORDER 依次执行各域阶段。
  tickDay(): void {
    const prevDay = this.state.currentDay;
    // c1028-05（L9 收口）：上界后全管线短路。旧形态只钳日号、pipeline 照跑＝同一日历日
    // 被无限重放结算（production/starvation/endgame 波次逐 tick 复发），护栏变漏洞。
    if (this.isAtCalendarLimit()) return;
    const beforeBronze = this.state.resources.bronze ?? 0;
    const reachesLimit = prevDay + 1 >= MAX_CALENDAR_DAY && !this.isPaused();
    const calBefore = dayToCalendar(prevDay);
    this.state.currentDay = Math.min(prevDay + 1, MAX_CALENDAR_DAY);
    if (this.roadEdits.size > 0) this.roadEdits.clear();
    const calAfter = dayToCalendar(this.state.currentDay);

    this.tickCalBefore = calBefore;
    this.tickCalAfter = calAfter;
    runDayPipeline(this.dayPipeline);
    this.lastCapitalBronzeDelta = (this.state.resources.bronze ?? 0) - beforeBronze;
    // 最后一天完整结算一次，随后显式通知 HUD 与暂停提示。读档时由 STATE_REPLACED 同步。
    if (reachesLimit && this.isAtCalendarLimit()) this.emit(STATE_EVENTS.PAUSED_CHANGED, true);
    // 推进器可能一帧处理多天，逐日通知完整结算结果。
    this.emit(STATE_EVENTS.DAY_SETTLED, this.state.currentDay);
  }

  /** c1023-05：到期判定外迁 expireModifiersStep；条件写回与 MODIFIER_REMOVED emit 次序保真。 */
  private runModifierExpiryPhase(): void {
    const out = expireModifiersStep(this.state.activeModifiers);
    if (out.expired.length > 0) {
      this.state.activeModifiers = out.kept;
      this.playerRenownCache = undefined;
      for (const m of out.expired) {
        this.emit(STATE_EVENTS.MODIFIER_REMOVED, { id: m.id });
      }
    }
  }

  /** c1023-05：换季核外迁 seasonTransitionStep；MODIFIER_REMOVED/ADDED emit 次序保真。 */
  private runSeasonTransitionPhase(
    calBefore: ReturnType<typeof dayToCalendar>,
    calAfter: ReturnType<typeof dayToCalendar>,
  ): void {
    // A-3：季节切换优先于 construction/production，保证新季节第一天就生效
    if (calAfter.season === calBefore.season) return;
    const out = seasonTransitionStep(this.state.activeModifiers, calAfter.season);
    this.state.activeModifiers = out.next;
    this.playerRenownCache = undefined;
    for (const id of out.removedIds) this.emit(STATE_EVENTS.MODIFIER_REMOVED, { id });
    this.emit(STATE_EVENTS.MODIFIER_ADDED, { id: `season_modifier_${calAfter.season}` });
  }

  private runConstructionPhase(): void {
    for (const town of this.state.settlements) {
      if (town.unlocked) this.advanceTownConstruction(town);
    }
  }

  private advanceTownConstruction(town: SettlementState): void {
    const buildings = town.buildings;
    let hasActive = false;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i]!;
      if (b.status === 'constructing' || Boolean(b.upgradingTo)) {
        hasActive = true;
        break;
      }
    }
    if (!hasActive) return;
    // A-3：季节影响建筑工期（春 +20% 速度 / 冬 -33% 速度）— 仅有在建时才算。
    // c1023-04：乘数与推进循环外迁 constructionSpeedMultiplier / advanceConstruction（完工收尾经 io 回调）。
    const constructionSpeedMul = constructionSpeedMultiplier(buildings, this.state.activeModifiers);
    advanceConstruction(buildings, constructionSpeedMul, {
      onCompleted: (b) => {
        this.invalidateBuildingFields(town);
        if (town === this.active) this.emit(STATE_EVENTS.BUILDING_COMPLETED, b);
      },
      finishUpgrade: (b, targetDef) => {
        this.invalidateBuildingFields(town);
        const oldDefId = b.defId;
        b.defId = b.upgradingTo!;
        b.tier = targetDef.tier;
        b.upgradingTo = undefined;
        // 阶层招募：升级完成后自动将人力转为新建筑所需阶层。
        // defId 已切换 → occ 自动从 fromCls 释放旧人力、toCls 占新人力。
        // 只需确保 populationClasses[toCls] 有足够人数覆盖新占用。
        const toCls: PopulationClass = targetDef.classType ?? 'farmer';
        const toPeople = targetDef.cost.people ?? 0;
        if (toPeople > 0) {
          this.autoRecruitToClass(toCls, toPeople);
        }
        if (housingTarget(oldDefId) === targetDef.id) {
          const idle = this.getIdleByClass();
          const destination = targetDef.id === 'bld_tile_house' ? 'worker' : 'scholar';
          const source = destination === 'scholar' && idle.worker >= 1 ? 'worker' : 'farmer';
          if (idle[source] >= 1) {
            this.state.populationClasses[source]--;
            this.state.populationClasses[destination]++;
          }
        }
        if (town === this.active) this.emit(STATE_EVENTS.BUILDING_UPGRADED, {
          instance: b, fromDefId: oldDefId, toDefId: b.defId,
        });
      },
    });
  }

  private runCalendarEventsPhase(
    calBefore: ReturnType<typeof dayToCalendar>,
    calAfter: ReturnType<typeof dayToCalendar>,
  ): void {
    this.emit(STATE_EVENTS.DAY_TICK, this.state.currentDay);
    if (calAfter.season !== calBefore.season) {
      this.emit(STATE_EVENTS.SEASON_TICK, {
        season: calAfter.season,
        seasonName: SEASON_NAMES[calAfter.season] ?? 'unknown',
        year: calAfter.year,
      });
    }
    if (calAfter.year !== calBefore.year) {
      this.emit(STATE_EVENTS.YEAR_TICK, { year: calAfter.year });
    }
  }

  /** 按当前库存预演生产；buildingDetails 与 getBuildings() 的顺序一致，不推进时间或写入存档。 */
  getProductionForecast(): ProductionTickResult {
    return this.forecastTown(this.active);
  }

  /** Read-only result. New or changed sites have no indexed detail until the next tick. */
  getLastTownProduction(): ProductionTickResult | undefined {
    return this.lastTownProduction.get(this.active);
  }

  getLastCapitalBronzeDelta(): number | undefined { return this.lastCapitalBronzeDelta; }

  private forecastTown(town: SettlementState): ProductionTickResult {
    const forecast = productionTickCore(
      town.buildings,
      town.localStockpile,
      this.state.activeModifiers,
      town.productionCarry,
      town.worldMap,
      this.getRoadNetwork(town).buildings,
      SETTLEMENT_DEFS[town.id].productionMul,
      this.getActiveClassNeedsSnapshot(town),
    );
    if ((forecast.deltas.influence ?? 0) > 0) {
      const room = Math.max(0, this.getInfluenceCap() - (town.localStockpile.influence ?? 0));
      forecast.deltas.influence = Math.min(room, forecast.deltas.influence!);
    }
    return forecast;
  }

  private runProductionTick(): void {
    for (const town of this.state.settlements) {
      if (!town.unlocked) continue;
      const result = this.forecastTown(town);
      this.lastTownProduction.set(town, result);
      town.productionCarry = result.fractionalCarry;
      if (town === this.active) this.state.productionCarry = town.productionCarry;
      this.applyTownDeltas(town, result.deltas);
      if (town === this.active) this.emit(STATE_EVENTS.PRODUCTION_TICK, result);
    }
  }

  private applyTownDeltas(town: SettlementState, deltas: SettlementState['localStockpile']): void {
    let hasAny = false;
    for (const _k in deltas) { hasAny = true; break; }
    if (!hasAny) return;
    if (town.id === 'capital') {
      this.applyDayDeltas(deltas);
      return;
    }
    const storageCap = this.storageCapForTown(town);
    applyResourceDeltas(town.localStockpile, deltas, (id, value) => {
      const cap = id === 'people' ? RESOURCE_CAP_BASE : storageCap;
      const clamped = clampResourceValue(value, cap);
      if (clamped !== null) town.localStockpile[id] = clamped;
    });
    if (town === this.active) this.emit(STATE_EVENTS.RESOURCES_CHANGED, { deltas });
  }

  /**
   * 推进 active decrees；阶段到期 → 应用 modifier / 扣下阶 cost / stall 处理。
   * c1023-05：推进核外迁 advanceDecrees（有序 ops：modifier 增删与 DECREE_* 事件按 decree 遍历序保真）。
   *
   * 关键不变量（DeepSeek 二审 #4）：循环开始前对 resources 取一次快照，每个 decree
   * 都基于同一份快照评估 affordability；扣费 deltas 累积到末尾一次性应用。
   */
  private runDecreeTick(): void {
    if (this.state.activeDecrees.length === 0) return;
    const out = advanceDecrees(this.state.activeDecrees, this.decrees, { ...this.state.resources });
    for (const op of out.ops) {
      if (op.kind === 'removeModifier') {
        this.removeModifier(op.id);
      } else if (op.kind === 'addModifier') {
        this.addModifier(op.modifier);
      } else if (op.kind === 'completed') {
        // v1.0 #2：记入 completedDecreeIds（去重），给链路解锁用
        if (!this.state.completedDecreeIds.includes(op.decreeId)) {
          this.state.completedDecreeIds.push(op.decreeId);
        }
        this.emit(STATE_EVENTS.DECREE_COMPLETED, { decreeId: op.decreeId, fromStage: op.fromStage });
      } else if (op.kind === 'stalled') {
        this.emit(STATE_EVENTS.DECREE_STALLED, { decreeId: op.decreeId, stage: op.stage });
      } else {
        this.emit(STATE_EVENTS.DECREE_ADVANCED, { decreeId: op.decreeId, fromStage: op.fromStage, toStage: op.toStage });
      }
    }
    this.state.activeDecrees = out.next;
    if (Object.keys(out.accumulatedDeltas).length > 0) {
      this.applyDayDeltas(out.accumulatedDeltas);
    }
  }

  /** 朝议事件采样 + 超时回退。c1025-03：主体外迁 eventTickStep（domains/storyDomain）；pending 经 io.setPending 原位写（先于 emit）。 */
  private runEventTick(): void {
    if (this.state.pendingEventId === null) {
      if (this.events.length === 0) return;
      if (daysUntilEventWindow(this.state.currentDay - this.state.lastEventDay) > 0) return;
    }
    eventTickStep(
      {
        events: this.events,
        pendingEventId: this.state.pendingEventId,
        pendingEventDayStart: this.state.pendingEventDayStart,
        currentDay: this.state.currentDay,
        lastEventDay: this.state.lastEventDay,
        storyFlags: this.state.storyFlags,
        grain: this.state.resources['grain'] ?? 0,
        gold: this.state.resources['gold'] ?? 0,
        people: this.state.resources['people'] ?? 0,
        crisisActive: this.state.crisisActive,
        npcCountries: this.state.npcCountries,
        rngSeed: this.state.rngSeed,
        eventHistory: this.state.eventHistory,
      },
      this.io.story.eventTick,
    );
  }

  /** C1：普通朝议无戏时，唤起下一个空闲古迹阶段（与朝议共用一条叙事流，互不抢占）。c1025-03：主体外迁 triggerRelicStep。 */
  private tryTriggerRelic(): void {
    triggerRelicStep(this.state.relicSites, this.state.currentDay, this.io.story.triggerRelic);
  }

  /** 用当前 state + activeModifiers 算 DSL/事件采样所需的国家级指标快照。c1023-05：主体外迁 computeCountryMetrics。 */
  private computeMetrics(): CountryMetrics {
    return computeCountryMetrics({
      currentDay: this.state.currentDay,
      resources: this.state.resources,
      activeModifiers: this.state.activeModifiers,
      publicWrath: this.state.publicWrath,
      rngSeed: this.state.rngSeed,
      grade: this.state.grade,
      storyFlags: this.state.storyFlags,
    });
  }

  /** 玩家点 choice 或 timeout 自动 0：清掉 pendingEventId + 应用 effects + 写 history。
   *  c1025-03：主体外迁 resolveEventStep（domains/storyDomain）；公共签名保持，pending 清空经 io 原位、冷却起点经 outcome。 */
  resolveEvent(choiceIdx: number): void {
    const out = resolveEventStep(
      {
        events: this.events,
        pendingEventId: this.state.pendingEventId,
        currentDay: this.state.currentDay,
        eventHistory: this.state.eventHistory,
        storyFlags: this.state.storyFlags,
        choiceIdx,
      },
      this.io.story.resolveEvent,
    );
    if (Number.isFinite(out.lastEventDay)) {
      this.state.lastEventDay = out.lastEventDay;
    }
  }

  /** C1：结算一次古迹抉择并推进阶段；最后一阶段完成发 RELIC_RESOLVED。 */
  private applyRelicChoice(siteIdx: number, stageIdx: number, choiceIdx: number): void {
    const site = this.state.relicSites[siteIdx];
    if (!site || site.done || site.stage !== stageIdx) return;
    const adv = advanceRelic(site, choiceIdx);
    this.state.relicSites[siteIdx] = adv.site;
    const e = adv.effects;
    this.adjustWrath(e.wrathDelta, `relic_${site.chainId}`);
    this.adjustMorale(e.moraleDelta, `relic_${site.chainId}`);
    for (const [rid, v] of Object.entries(e.resources) as [ResourceId, number][]) {
      if (v) this.addResource(rid, v, 'relic');
    }
    if (e.renownDelta !== 0) {
      this.addModifier({
        id: `mod_relic_${site.id}_${stageIdx}`,
        name: `古迹之誉·${site.name}`,
        category: 'culture',
        stackable: true,
        effects: [{ target: 'country_renown', op: 'add', value: e.renownDelta }],
        visualBadge: null,
        remainingDays: -1,
        description: '探得古迹，邦誉有加。',
        descPlain: '探得古迹，邦誉有加。',
      });
    }
    this.state.eventHistory.push(`relic_${site.id}_s${stageIdx}`);
    if (adv.completed) {
      this.emit(STATE_EVENTS.RELIC_RESOLVED, { name: site.name, summary: e.summary });
    }
    this.emit(STATE_EVENTS.EVENT_RESOLVED, {
      eventId: `relic_${site.id}_s${stageIdx}`, choiceIdx, applied: true,
    });
  }

  /** 玩家采纳 policy；返回 result 给 UI（成功 / 失败原因） */
  adoptPolicy(policyId: string): AdoptPolicyResult {
    const def = this.policies.find(p => p.id === policyId);
    if (!def) return { ok: false, reason: 'unknown_policy' };
    const adoptedSet = this.getAdoptedPolicyIds();
    const result = tryAdoptPolicy(def, adoptedSet, this.state.resources);
    if (!result.ok) return result;

    // 落盘：扣资源 / 推进 policies 列表 / addModifier
    this.applyDayDeltas(result.deltas);
    const existing = this.state.policies.find(p => p.id === policyId);
    if (existing) existing.adopted = true;
    else this.state.policies.push({ id: policyId, adopted: true });
    this.adoptedPolicyRev++;
    this.addModifier(result.modifier);
    this.pushStoryAxis(def.storyAxisDelta); // Phase2：国策推双轴
    this.emit(STATE_EVENTS.POLICY_ADOPTED, { policyId });
    this.state.lastPlayerActionDay = this.state.currentDay; // c1007-30：玩家动作点，idleDays 归位点
    this.autoUnpause();
    return result;
  }

  /** 玩家采纳 decree；返回 result 给 UI */
  adoptDecree(decreeId: string): AdoptDecreeResult {
    const def = this.decrees.find(d => d.id === decreeId);
    if (!def) return { ok: false, reason: 'unknown_decree' };
    const metrics = this.computeMetrics();
    const result = tryAdoptDecree(
      def,
      this.state.activeDecrees,
      this.state.resources,
      metrics,
      this.state.completedDecreeIds,
    );
    if (!result.ok) return result;

    this.applyDayDeltas(result.deltas);
    this.state.activeDecrees.push({ ...result.activeRecord });
    this.pushStoryAxis(def.storyAxisDelta); // Phase2：朝令推双轴
    this.emit(STATE_EVENTS.DECREE_ADOPTED, { decreeId });
    this.state.lastPlayerActionDay = this.state.currentDay; // c1007-30：玩家动作点，idleDays 归位点
    this.autoUnpause();
    return result;
  }

  // ============== v1.0 #6：NPC 邦国 / 邦交 ===============================

  getNpcCountries(): readonly NpcCountryState[] {
    const src = this.state.npcCountries;
    const cached = this.npcCountriesCache;
    if (cached && cached.ref === src && cached.value.length === src.length) {
      let same = true;
      for (let i = 0; i < src.length; i++) {
        if (!sameNpcState(cached.value[i]!, src[i]!)) { same = false; break; }
      }
      if (same) return cached.value;
    }
    const value = Object.freeze(src.map(s => ({ ...s, allyIds: [...s.allyIds] })));
    this.npcCountriesCache = { ref: src, value };
    return value;
  }

  getPlayerMorale(): number { return this.state.playerMorale; }
  /** A2：各阶层当前未满足的需求名（供人口面板显示缺口）。c1023-02：主体外迁 classNeedsGaps。 */
  getClassNeedsGaps(): Record<PopulationClass, string[]> {
    const len = this.state.buildings.length;
    const grainOk = (this.state.resources.grain ?? 0) >= 1;
    const riteOk = (this.state.resources.rite ?? 0) >= 1;
    const c = this.classNeedsGapsCache;
    if (c && c.rev === this.nationalBuildingRev && c.buildingsLen === len && c.grainOk === grainOk && c.riteOk === riteOk) {
      return c.value;
    }
    const snap = this.getNationalClassNeedsSnapshot();
    const value: Record<PopulationClass, string[]> = {
      farmer: snap.farmer.unmet,
      worker: snap.worker.unmet,
      soldier: snap.soldier.unmet,
      scholar: snap.scholar.unmet,
    };
    this.classNeedsGapsCache = { rev: this.nationalBuildingRev, buildingsLen: len, grainOk, riteOk, value };
    return value;
  }
  /** 现行怨愤 = 明文状态 + country_wrath modifier 累加（让朝令/事件能推动米值），clamp 0..100。 */
  getPublicWrath(): number {
    return clampSentiment(
      this.state.publicWrath + aggregateModifiers('country_wrath', this.state.activeModifiers).addSum,
    );
  }
  getWorldWariness(): number { return this.state.worldWariness; }
  /** B1：邦交面板用的警惕值快照（值 + 档位文案 + 最近原因）。 */
  getWarinessInfo(): { value: number; band: WarinessBand; reason: string | null } {
    return {
      value: this.state.worldWariness,
      band: warinessBand(this.state.worldWariness),
      reason: this.state.lastWarinessReason,
    };
  }
  /** B2：名望（影响力）现值与上限（上限随国格涨，逼着玩家花，不然就浪费）。 */
  getInfluence(): number { return this.state.resources['influence'] ?? 0; }
  getInfluenceCap(): number { return 40 + this.state.grade * 30; }
  /** 名望支出：不足返回 false（调用方各自提示）。 */
  private spendInfluence(cost: number): boolean {
    if (this.getInfluence() < cost) return false;
    this.addResource('influence', -cost, 'influence_spend');
    return true;
  }
  /** B2·宣传：短期压民怨、涨民心；7 日内重复使用效果减半（粉饰不能持久）。 */
  spendPropaganda(): { ok: boolean; reason?: string; diminished?: boolean } {
    const COST = 20;
    if (!this.spendInfluence(COST)) return { ok: false, reason: '名望不足' };
    const recent = this.state.lastPropagandaDay !== null
      && this.state.currentDay - this.state.lastPropagandaDay < 7;
    this.adjustWrath(recent ? -6 : -12, 'propaganda');
    this.adjustMorale(recent ? 3 : 6, 'propaganda');
    this.state.lastPropagandaDay = this.state.currentDay;
    return { ok: true, diminished: recent };
  }
  /** B2·斡旋：花名望降低列国警惕值。 */
  spendDiplomacyInfluence(): { ok: boolean; reason?: string } {
    if (!this.spendInfluence(15)) return { ok: false, reason: '名望不足' };
    this.adjustWariness(-8, '遣使斡旋');
    return { ok: true };
  }
  /** B2·修史：花名望换来 30 日信誉加成（进行中不可重复）。 */
  spendChronicle(): { ok: boolean; reason?: string } {
    if (this.state.activeModifiers.some(m => m.id === 'mod_chronicle_renown')) {
      return { ok: false, reason: '修史未竟，不可重开' };
    }
    if (!this.spendInfluence(25)) return { ok: false, reason: '名望不足' };
    this.addModifier({
      id: 'mod_chronicle_renown',
      name: '修史之誉',
      category: 'culture',
      stackable: false,
      effects: [{ target: 'country_renown', op: 'add', value: 8 }],
      visualBadge: null,
      remainingDays: 30,
      description: '史官秉笔，邦誉渐隆。',
      descPlain: '史官修史，30 日内信誉 +8。',
    });
    return { ok: true };
  }
  /** 调整怨愤（clamp 0..100），变化时发 WRATH_CHANGED 供 HUD 双米刷新。 */
  private adjustWrath(delta: number, reason: string): void {
    if (!Number.isFinite(delta) || delta === 0) return;
    const before = this.state.publicWrath;
    this.state.publicWrath = clampSentiment(this.state.publicWrath + delta);
    if (this.state.publicWrath !== before) {
      this.emit(STATE_EVENTS.WRATH_CHANGED, { value: this.state.publicWrath, reason });
    }
  }
  /** 调整民心（clamp 0..100），变化时发 MORALE_CHANGED 供 HUD 米刷新。 */
  private adjustMorale(delta: number, reason: string): void {
    if (!Number.isFinite(delta) || delta === 0) return;
    const before = this.state.playerMorale;
    this.state.playerMorale = Math.max(0, Math.min(100, this.state.playerMorale + delta));
    if (this.state.playerMorale !== before) {
      this.emit(STATE_EVENTS.MORALE_CHANGED, { value: this.state.playerMorale, reason });
    }
  }
  /** 调整列国警惕值（clamp 0..100），变化时发 WORLD_WARINESS_CHANGED。 */
  private adjustWariness(delta: number, reason: string): void {
    if (!Number.isFinite(delta) || delta === 0) return;
    const before = this.state.worldWariness;
    this.state.worldWariness = clampWariness(this.state.worldWariness + delta);
    if (this.state.worldWariness !== before) {
      this.state.lastWarinessReason = reason;
      this.emit(STATE_EVENTS.WORLD_WARINESS_CHANGED, { value: this.state.worldWariness, reason });
    }
  }
  getPlayerMilitaryPower(): number { return this.state.playerMilitaryPower; }
  /** 国家级声誉（renown）：聚合 modifier 系统的 country_renown，base = 50 */
  getPlayerRenown(): number {
    const mods = this.state.activeModifiers;
    const len = mods.length;
    if (len === 0) return 50;
    const c = this.playerRenownCache;
    if (c && c.ref === mods && c.len === len) return c.value;
    const value = applyModifiers(50, 'country_renown', mods);
    this.playerRenownCache = { ref: mods, len, value };
    return value;
  }

  // Phase1 模式外壳：仅记录玩法模式，沙盒/故事外壳用；不 emit（无 UI 实时依赖）
  getMode(): 'sandbox' | 'story' { return this.state.mode; }
  setMode(mode: 'sandbox' | 'story'): void { this.state.mode = mode; }
  setFounding(founding: Founding): void { this.state.founding = { ...founding }; }

  private findNpcState(id: string): NpcCountryState | undefined {
    return this.state.npcCountries.find(s => s.id === id);
  }

  private applyDiplomacyResult(npcId: string, result: DiplomacyResult, kind: 'trade' | 'envoy' | 'war'): DiplomacyResult {
    if (!result.ok) return result;
    const npcState = this.findNpcState(npcId)!;
    Object.assign(npcState, result.stateDelta);
    // stance / militaryPower / renown clamp（防溢出）——c1023-03 外迁 clampNpcVitals
    clampNpcVitals(npcState);
    if (Object.keys(result.resourceDeltas).length > 0) {
      this.applyDayDeltas(result.resourceDeltas);
    }
    if (result.playerDeltas.morale !== undefined) {
      this.adjustMorale(result.playerDeltas.morale, 'diplomacy');
    }
    if (result.playerDeltas.militaryPower !== undefined) {
      this.state.playerMilitaryPower = Math.max(0, Math.min(500, this.state.playerMilitaryPower + result.playerDeltas.militaryPower));
    }
    // renown 通过临时 modifier 加（因为 renown 走 modifier 聚合）
    if (result.playerDeltas.renown !== undefined && result.playerDeltas.renown !== 0) {
      this.addModifier(diplomacyRenownModifier(kind, npcId, this.state.currentDay, result.playerDeltas.renown, result.message));
    }
    this.emit(STATE_EVENTS.DIPLOMACY_ACTION, { npcId, kind, result });
    // B1：宣战升警惕、通商/出使降警惕（放在结算之后，UI 读终态）——c1023-03 外迁映射
    const wariness = diplomacyWarinessAdjust(kind);
    this.adjustWariness(wariness.delta, wariness.reason);
    return result;
  }

  tradeWithNpc(npcId: string): DiplomacyResult {
    const def = getNpcDef(npcId);
    if (!def) return { ok: false, reason: 'unknown_npc' };
    const state = this.findNpcState(npcId);
    if (!state) return { ok: false, reason: 'unknown_npc' };
    const result = tryTrade(def, state, this.state.resources);
    return this.applyDiplomacyResult(npcId, result, 'trade');
  }

  sendEnvoyTo(npcId: string): DiplomacyResult {
    const def = getNpcDef(npcId);
    if (!def) return { ok: false, reason: 'unknown_npc' };
    const state = this.findNpcState(npcId);
    if (!state) return { ok: false, reason: 'unknown_npc' };
    const result = trySendEnvoy(def, state, this.state.resources, this.state.currentDay);
    return this.applyDiplomacyResult(npcId, result, 'envoy');
  }

  declareWarOn(npcId: string, rng?: () => number): DiplomacyResult {
    const def = getNpcDef(npcId);
    if (!def) return { ok: false, reason: 'unknown_npc' };
    const state = this.findNpcState(npcId);
    if (!state) return { ok: false, reason: 'unknown_npc' };
    const rngFn = rng ?? createRng(this.state.rngSeed ^ this.state.currentDay ^ 0xdeadbeef).next;
    // P4：用"军队派生军力"而非旧静态标量——兵/军事建筑/将领越强，兴师胜率越高。
    const result = tryDeclareWar(def, state, this.computeCurrentMilitaryPower(), this.state.currentDay, rngFn);
    return this.applyDiplomacyResult(npcId, result, 'war');
  }

  /** 每日：通商节拍 + stance 漂移；放在 tickDay 末尾跑。c1023-03：主体外迁 diplomacyDayTick。 */
  private runDiplomacyTick(): void {
    if (this.state.npcCountries.length === 0) return;
    const outcome = diplomacyDayTick(this.state.npcCountries, this.getPlayerRenown());
    if (outcome.hasDeltas) {
      this.applyDayDeltas(outcome.deltas);
    }
    if (outcome.tradeIncomeFired) {
      this.emit(STATE_EVENTS.TRADE_TICK, { deltas: outcome.deltas });
    }
  }

  // ============== Phase1：国格阶梯 ==============

  getGrade(): number { return this.state.grade; }
  getGradeReached(): number { return this.state.gradeReached; }
  getGradeDef() { return gradeDefAt(this.state.grade); }

  /**
   * P1 信息可视化：升格目标快照（纯读）。给 HUD 升格目标面板（GradePanel）用——
   * 玩家点国格徽章即可看见「下一格还差什么」（人口/资源/标志成就），
   * 修复「无头模拟 720 天卡国格 1」暴露的目标不可见问题。
   */
  getGradeProgress(): {
    current: ReturnType<typeof gradeDefAt>; next: ReturnType<typeof gradeDefAt> | null;
    input: GradeInput; recoveryDaysLeft: number;
  } {
    const grade = this.state.grade;
    const recoveryDaysLeft = this.state.crisisActive ? Math.max(1, CRISIS_RECOVER_DAYS - this.state.crisisRecoverDays) : 0;
    const res = this.state.resources;
    const people = res.people ?? 0;
    const gold = res.gold ?? 0;
    const cloth = res.cloth ?? 0;
    const rite = res.rite ?? 0;
    const bronze = res.bronze ?? 0;
    const working = this.getWorkingDefIds();
    const policies = this.getAdoptedPolicyIds();
    const decrees = this.getCompletedDecreeIdSet();
    const npcs = this.getNpcCountries();
    const c = this.gradeProgressCache;
    if (
      c
      && c.grade === grade
      && c.recoveryDaysLeft === recoveryDaysLeft
      && c.people === people
      && c.gold === gold
      && c.cloth === cloth
      && c.rite === rite
      && c.bronze === bronze
      && c.working === working
      && c.policies === policies
      && c.decrees === decrees
      && c.npcs === npcs
    ) {
      return c.value;
    }
    const value = Object.freeze({
      current: gradeDefAt(grade),
      next: grade < MAX_GRADE ? gradeDefAt(grade + 1) : null,
      input: this.buildGradeInput(),
      recoveryDaysLeft,
    });
    this.gradeProgressCache = {
      grade,
      recoveryDaysLeft,
      people,
      gold,
      cloth,
      rite,
      bronze,
      working,
      policies,
      decrees,
      npcs,
      value,
    };
    return value;
  }

  /**
   * P2 目标感：终局记分牌快照（纯读）。沙盒登顶 / 故事结局 / 平时点 HUD「记」随时可查。
   * 多维计分（群星胜利分启示）：里程碑事件权重高于存量数字。
   */
  getScoreCard(): ScoreCard {
    const npcs = this.state.npcCountries;
    const relics = this.state.relicSites;
    const mega = this.state.megaProjects;
    const sf = this.state.storyFlags;
    return computeScoreCard({
      grade: this.state.grade,
      gradeReached: this.state.gradeReached,
      population: this.state.resources['people'] ?? 0,
      buildingCount: this.nationalBuildings().filter(b => b.status !== 'blueprint').length,
      allyCount: npcs.filter(n => n.stance >= 60).length,
      friendlyCount: npcs.filter(n => n.stance >= 20).length,
      subjugatedCount: npcs.filter(n => n.militaryPower <= SUBJUGATE_MP_THRESHOLD).length,
      crisisCount: this.state.crisisCount,
      relicsDone: relics.filter(r => r.done).length,
      relicsTotal: relics.length,
      megaProjectsDone: mega.filter(m => m.completed).length,
      megaProjectsTotal: mega.length,
      endgameWavesSurvived: this.state.endgameWavesSurvived ?? 0,
      ending: sf?.ending ?? null,
      tianxia: this.state.tianxiaAcknowledged,
      days: this.state.currentDay,
    });
  }

  /** NPC 邦交"友好"阈值 → c1023-05 已外迁 domains/turnDomain（NPC_FRIENDLY_STANCE，值不变）。 */

  /** 收集国格判定所需快照（人口口径与 computeMetrics 一致）。c1023-05：主体外迁 buildGradeInputStep。 */
  private buildGradeInput(): GradeInput {
    return buildGradeInputStep({
      people: this.state.resources['people'] ?? 0,
      resources: this.state.resources,
      buildings: this.nationalBuildings(),
      npcCountries: this.state.npcCountries,
      adoptedPolicyIds: this.getAdoptedPolicyIds(),
      completedDecreeIds: this.state.completedDecreeIds,
      workingDefIds: this.getWorkingDefIds(),
      completedDecreeIdSet: this.getCompletedDecreeIdSet(),
    });
  }

  /** 每日：综合门槛 + 标志成就都满足 → 晋一级国格（一次最多 +1，不降级）。 */
  private runGradeTick(): void {
    // 终局免扫：已是天下共主无可再升，跳过整套建筑/资源扫描。
    if (this.state.grade >= MAX_GRADE) return;
    // 危机恢复期不晋阶：避免"国势倾颓"当 tick 又立刻"国格晋阶"的矛盾，
    // 每日结算时钱或粮至少一项为正，连续达到恢复天数后才可再晋升。
    if (this.state.crisisActive) return;
    const nextThreshold = gradeDefAt(this.state.grade + 1).threshold;
    const res = this.state.resources;
    if (
      (res.people ?? 0) < nextThreshold.population
      || (nextThreshold.gold !== undefined && (res.gold ?? 0) < nextThreshold.gold)
      || (nextThreshold.cloth !== undefined && (res.cloth ?? 0) < nextThreshold.cloth)
      || (nextThreshold.rite !== undefined && (res.rite ?? 0) < nextThreshold.rite)
      || (nextThreshold.bronze !== undefined && (res.bronze ?? 0) < nextThreshold.bronze)
    ) return;
    const next = evaluateGrade(this.state.grade, this.buildGradeInput());
    if (next <= this.state.grade) return;
    const from = this.state.grade;
    this.state.grade = next;
    if (next > this.state.gradeReached) this.state.gradeReached = next;
    this.historianGradeAscended = true;
    this.adjustWariness(WARINESS_DELTAS.gradeAscend, '国格晋阶');
    this.emit(STATE_EVENTS.GRADE_CHANGED, {
      from, to: next, def: gradeDefAt(next), reason: 'ascend',
    });
    this.unlockSettlements(true);
    if (next >= MAX_GRADE && !this.state.tianxiaAcknowledged) {
      this.state.tianxiaAcknowledged = true;
      if (this.state.endgameAscendDay === null) this.state.endgameAscendDay = this.state.currentDay;
      this.emit(STATE_EVENTS.TIANXIA_ACKNOWLEDGED, { def: gradeDefAt(next) });
    }
  }

  /** C2：登顶后的无限波次压力阶梯——每 20 日一波，烈度三阶递增，扛过给盛名。 */
  private runEndgamePhase(): void {
    if (this.state.grade < MAX_GRADE || this.state.endgameAscendDay === null) return;
    const daysSinceAscend = this.state.currentDay - this.state.endgameAscendDay;
    if (!shouldFireEndgameWave(this.state.currentDay, this.state.endgameLastWaveDay, daysSinceAscend)) return;

    const severity = endgameSeverity(daysSinceAscend);
    const rng = createRng((this.state.rngSeed ^ this.state.currentDay ^ 0xe47a) >>> 0);
    const kindIdx = Math.floor(rng.next() * ENDGAME_WAVE_KINDS.length);
    const wave = pickEndgameWave(kindIdx, severity);

    if (wave.kind === 'coalition') {
      this.adjustWariness(12 + severity * 4, '终局合纵');
      for (const n of this.state.npcCountries) {
        if (n.stance > -40) n.stance -= 5;
      }
    } else if (wave.kind === 'invasion') {
      this.addResource('gold', -(20 + severity * 20), 'endgame');
      this.state.playerMilitaryPower = Math.max(0, this.state.playerMilitaryPower - (10 + severity * 5));
      this.adjustMorale(-4, 'endgame');
    } else {
      this.addResource('grain', -(40 + severity * 40), 'endgame');
      this.addResource('wood', -(30 + severity * 30), 'endgame');
      this.adjustWrath(8 + severity * 4, 'endgame');
    }

    this.state.endgameLastWaveDay = this.state.currentDay;
    this.state.endgameWavesSurvived = (this.state.endgameWavesSurvived ?? 0) + 1;
    // 盛名：每扛过一波给永久小额信誉（软奖励，不强制结束）
    this.addModifier({
      id: `mod_endgame_prestige_${this.state.currentDay}`,
      name: '终局盛名',
      category: 'culture',
      stackable: true,
      effects: [{ target: 'country_renown', op: 'add', value: 3 + severity }],
      visualBadge: null,
      remainingDays: -1,
      description: '扛过终局波次，盛名有加。',
      descPlain: '扛过终局波次，盛名有加。',
    });
    this.emit(STATE_EVENTS.ENDGAME_WAVE, wave);
  }

  // ============== B-4.1：阶层博弈 ==============

  /**
   * 监察台（bld_censor）加成：每座 working 监察台让阶层诉求间隔拉长 30%（"处理效率 +30%"→诉求更稀、少烦你）。
   * 多座叠乘但封顶 2.0（最多间隔翻倍），避免堆监察台后诉求几乎绝迹。
   */
  private factionIntervalFactor(): number {
    const all = this.nationalBuildings();
    let censors = 0;
    for (let i = 0; i < all.length; i++) {
      const b = all[i]!;
      if (b.defId === 'bld_censor' && b.status === 'working') censors++;
    }
    if (censors <= 0) return 1;
    return Math.min(2.0, Math.pow(1.3, censors));
  }

  private runFactionTick(): void {
    const fs = this.state.factionState;
    const people = this.state.resources['people'] ?? 0;
    if (!fs.active) {
      if (!shouldActivateFactions(people)) return;
    } else if (fs.activeDemand !== null || this.state.currentDay < fs.nextEventDay) {
      return;
    }
    const hadDemand = fs.activeDemand !== null;
    const rngHandle = createRng((this.state.rngSeed ^ this.state.currentDay ^ 0xfac7) >>> 0);
    const next = tickFaction(fs, people, this.state.currentDay, rngHandle, this.factionIntervalFactor());
    this.state.factionState = next;
    // B-4.1：新诉求出现（null→有）时通知 UI 弹窗（之前从不 emit → 静默死锁，玩家永远看不到）
    if (!hadDemand && next.activeDemand) {
      this.emit(STATE_EVENTS.FACTION_DEMAND_TRIGGERED, {
        demand: next.activeDemand,
        factionName: FACTION_NAMES[next.activeDemand.factionId],
      });
    }
  }

  resolveFactionDemand(accepted: boolean): void {
    const demand = this.state.factionState.activeDemand;
    if (!demand) return;
    const { effect, demandId } = resolveDemand(demand, accepted);
    if (accepted) {
      this.state.factionState.acceptedDemands.push(demandId);
    } else {
      this.state.factionState.rejectedDemands.push(demandId);
    }
    this.adjustWrath(
      accepted ? WRATH_DEMAND_ACCEPTED : WRATH_DEMAND_REJECTED,
      accepted ? 'demand_accepted' : 'demand_rejected',
    );
    this.state.factionState.activeDemand = null;
    const fRng = createRng((this.state.rngSeed ^ this.state.currentDay ^ 0xfac8) >>> 0);
    this.state.factionState.nextEventDay = scheduleFactionEvent(this.state.currentDay, fRng, this.factionIntervalFactor());
    const moraleDelta = (effect.morale ?? 0) + (effect.loyaltyDelta ?? 0);
    if (moraleDelta !== 0) {
      this.adjustMorale(moraleDelta, 'faction');
    }
    if (effect.axisShift && this.state.storyFlags) {
      if (effect.axisShift.axis === 'power') {
        this.state.storyFlags.powerAxis = Math.max(-100, Math.min(100, this.state.storyFlags.powerAxis + effect.axisShift.delta));
      } else {
        this.state.storyFlags.resourceAxis = Math.max(-100, Math.min(100, this.state.storyFlags.resourceAxis + effect.axisShift.delta));
      }
    }
    // 资源/研究类后果（如豪强减赋 goldMul、士人拒绝 researchMul）此前被算出却从不落地——
    // 用永久 modifier 真正生效，否则选择是空的。goldMul=-0.2 → 产金 ×0.8。
    if (effect.goldMul) {
      this.addModifier(this.makeFactionModifier(demandId, 'country_gold_output', 1 + effect.goldMul, '阶层博弈·赋税'));
    }
    if (effect.researchMul) {
      this.addModifier(this.makeFactionModifier(demandId, 'country_research_speed', 1 + effect.researchMul, '阶层博弈·学问'));
    }
    this.emit(STATE_EVENTS.FACTION_DEMAND_RESOLVED, { demandId, accepted });
  }

  /** B-4.1：把阶层诉求的乘法后果包成永久 modifier。 */
  private makeFactionModifier(demandId: string, target: ModifierTargetKey, value: number, name: string): ModifierInstance {
    return {
      id: `faction_${demandId}_${target}`, name, category: 'economy', stackable: false,
      effects: [{ target, op: 'mul', value }], visualBadge: null, remainingDays: -1,
      description: name, descPlain: name,
    };
  }

  getFactionState(): Readonly<FactionState> { return { ...this.state.factionState }; }

  // ============== B-4.2：巨型工程 ==============

  private runMegaProjectTick(): void {
    if (this.state.megaProjects.length === 0) return;
    const updated: MegaProjectProgress[] = [];
    for (const prog of this.state.megaProjects) {
      if (prog.completed) { updated.push(prog); continue; }
      const def = MEGA_PROJECTS.find(p => p.id === prog.projectId);
      if (!def) { updated.push(prog); continue; }
      const phaseDef = def.phases[prog.currentPhase];
      if (!phaseDef) { updated.push(prog); continue; }
      // 阶段首日扣费（daysRemaining 等于阶段总天数 = 刚进入该阶段）
      const isPhaseStart = prog.daysRemaining === phaseDef.durationDays;
      if (isPhaseStart) {
        if (!canAffordPhase(def, prog.currentPhase, this.state.resources)) {
          updated.push(prog);
          continue;
        }
        for (const [res, amount] of Object.entries(phaseDef.cost)) {
          if (amount && amount > 0) {
            this.addResource(res as ResourceId, -amount, 'mega_project');
          }
        }
      }
      const next = tickProject(prog);
      if (next.completed && !prog.completed) {
        const reward = getProjectReward(prog.projectId);
        if (reward) {
          if (reward.renown) {
            const renowMod: ModifierInstance = {
              id: `megaproj_${prog.projectId}_renown`,
              name: def.name + '（声望）',
              category: 'economy',
              stackable: false,
              effects: [{ target: 'country_renown', op: 'add', value: reward.renown }],
              visualBadge: null,
              remainingDays: -1,
              description: def.name + '功成，天下仰望。',
              descPlain: def.name + '完工，声望大增。',
            };
            this.state.activeModifiers.push(renowMod);
          }
          if (reward.productionMul) {
            const prodMod: ModifierInstance = {
              id: `megaproj_${prog.projectId}_prod`,
              name: def.name + '（产出）',
              category: 'economy',
              stackable: false,
              effects: [{ target: 'country_grain_output', op: 'mul', value: reward.productionMul }],
              visualBadge: null,
              remainingDays: -1,
              description: def.name + '贯通四方，百工兴旺。',
              descPlain: def.name + '完工，产出提升。',
            };
            this.state.activeModifiers.push(prodMod);
          }
          if (reward.tradeMul) {
            const tradeMod: ModifierInstance = {
              id: `megaproj_${prog.projectId}_trade`,
              name: def.name + '（贸易）',
              category: 'economy',
              stackable: false,
              effects: [{ target: 'country_gold_output', op: 'mul', value: reward.tradeMul }],
              visualBadge: null,
              remainingDays: -1,
              description: def.name + '通达天下，商贾辐辏。',
              descPlain: def.name + '完工，贸易收入提升。',
            };
            this.state.activeModifiers.push(tradeMod);
          }
        }
        this.emit(STATE_EVENTS.MEGA_PROJECT_COMPLETED, { projectId: prog.projectId, def, reward });
      }
      updated.push(next);
    }
    this.state.megaProjects = updated;
  }

  getMegaProjects(): readonly MegaProjectProgress[] { return this.state.megaProjects; }

  startMegaProject(projectId: string): boolean {
    const def = MEGA_PROJECTS.find(p => p.id === projectId);
    if (!def || def.phases.length === 0) return false;
    if (this.state.megaProjects.some(p => p.projectId === projectId)) return false;
    if (def.prerequisiteBuilding && !this.nationalBuildings().some(b => b.defId === def.prerequisiteBuilding && b.status !== 'blueprint')) return false;
    this.state.megaProjects.push({
      projectId,
      currentPhase: 0,
      daysRemaining: def.phases[0]!.durationDays,
      completed: false,
    });
    this.emit(STATE_EVENTS.MEGA_PROJECT_STARTED, { projectId, def });
    return true;
  }

  // ============== B-1 / B-2：军事 + 将领（P4 接入，此前为死代码） ==============

  private militaryContext(): MilitaryContext {
    return {
      grade: this.state.grade,
      buildings: this.nationalBuildings(),
      adoptedPolicies: this.getAdoptedPolicyIds(),
      soldierCount: this.availableSoldiers(),
      grain: this.state.resources['grain'] ?? 0,
      workingDefIds: this.getWorkingDefIds(),
    };
  }

  /** 可调遣的兵 = 兵阶层 − 已在出征中的兵（防重复派同一批）。c1023-03：主体外迁 availableSoldiersOf。 */
  private availableSoldiers(): number {
    const available = availableSoldiersOf(this.state.populationClasses.soldier, this.state.activeExpeditions);
    const routes = this.state.tradeRoutes;
    let escorts = 0;
    for (let i = 0; i < routes.length; i++) {
      const route = routes[i]!;
      if (route.escorted && !route.paused) escorts++;
    }
    return Math.max(0, available - escorts * freight.TRADE_ESCORT_SOLDIERS);
  }

  /**
   * 常备军力：基础征召 + 兵阶层×可用最强兵种攻击×最强将领指挥，再经 country_military_power modifier。
   * 让"兵阶层 + 军事建筑 + 将领"真正驱动军力（此前是与之无关的标量）。
   * c1023-03：主体外迁 militaryPowerOf。
   */
  computeCurrentMilitaryPower(): number {
    const soldier = this.state.populationClasses.soldier;
    const grade = this.state.grade;
    const working = this.getWorkingDefIds();
    const policies = this.getAdoptedPolicyIds();
    const generals = this.state.generals;
    const modifiers = this.state.activeModifiers;
    const modLen = modifiers.length;
    const c = this.militaryPowerCache;
    if (
      c
      && c.soldier === soldier
      && c.grade === grade
      && c.working === working
      && c.policies === policies
      && c.generalsRef === generals
      && c.generalsLen === generals.length
      && c.modifiersRef === modifiers
      && c.modifiersLen === modLen
    ) {
      let hit = true;
      for (let i = 0; i < modLen; i++) {
        const m = modifiers[i]!;
        if (c.modIds[i] !== m.id || c.modRemainingDays[i] !== m.remainingDays) {
          hit = false;
          break;
        }
      }
      if (hit) return c.value;
    }
    const value = militaryPowerOf(
      soldier,
      this.militaryContext(),
      generals,
      modifiers,
    );
    const modIds = new Array<string>(modLen);
    const modRemainingDays = new Array<number>(modLen);
    for (let i = 0; i < modLen; i++) {
      const m = modifiers[i]!;
      modIds[i] = m.id;
      modRemainingDays[i] = m.remainingDays;
    }
    this.militaryPowerCache = {
      soldier,
      grade,
      working,
      policies,
      generalsRef: generals,
      generalsLen: generals.length,
      modifiersRef: modifiers,
      modifiersLen: modLen,
      modIds,
      modRemainingDays,
      value,
    };
    return value;
  }

  getGenerals(): readonly GeneralState[] { return this.state.generals; }
  hasAvailableGeneral(): boolean { return this.state.generals.some(g => !g.deployed); }
  getActiveExpeditions(): readonly ActiveExpedition[] { return this.state.activeExpeditions; }
  getDefenseAlerts(): readonly DefenseAlert[] { return this.state.defenseAlerts; }
  getAvailableUnitTypesForUi(): readonly UnitType[] {
    const grade = this.state.grade;
    const working = this.getWorkingDefIds();
    const policies = this.getAdoptedPolicyIds();
    const c = this.availableUnitTypesCache;
    if (c && c.grade === grade && c.working === working && c.policies === policies) {
      return c.value;
    }
    const value = Object.freeze(getAvailableUnitTypes(this.militaryContext()));
    this.availableUnitTypesCache = { grade, working, policies, value };
    return value;
  }
  getDeployableSoldiers(): number { return this.availableSoldiers(); }

  /** 可招募将领（池中未招 + 未满编）。 */
  getRecruitableGenerals(): readonly { id: string; name: string; command: number }[] {
    const generals = this.state.generals;
    const c = this.recruitableGeneralsCache;
    if (c && c.ref === generals && c.len === generals.length) {
      return c.value;
    }
    if (!canRecruit(generals)) {
      this.recruitableGeneralsCache = { ref: generals, len: generals.length, value: GameStore.EMPTY_RECRUITABLE_GENERALS };
      return GameStore.EMPTY_RECRUITABLE_GENERALS;
    }
    const have = new Set(generals.map(g => g.id));
    const value = Object.freeze(GENERAL_POOL.filter(g => !have.has(g.id)).map(g => ({ id: g.id, name: g.name, command: g.command })));
    this.recruitableGeneralsCache = { ref: generals, len: generals.length, value };
    return value;
  }

  recruitGeneral(id: string): boolean {
    if (!canRecruit(this.state.generals)) return false;
    if (this.state.generals.some(g => g.id === id) || !getGeneralDef(id)) return false;
    const COST = 40;
    if ((this.state.resources['gold'] ?? 0) < COST) return false;
    this.addResource('gold', -COST, 'recruit_general');
    this.state.generals = recruitGeneralFn(id, this.state.generals);
    this.emit(STATE_EVENTS.GENERALS_CHANGED, { id });
    return true;
  }

  dismissGeneral(id: string): boolean {
    const g = this.state.generals.find(x => x.id === id);
    if (!g) return false;
    if (g.deployed) return false; // 出征中不可遣散（防 activeExpeditions 悬空 generalId）
    this.state.generals = dismissGeneralFn(id, this.state.generals);
    this.emit(STATE_EVENTS.GENERALS_CHANGED, { id });
    return true;
  }

  launchExpedition(config: ExpeditionConfig): { ok: boolean; reason?: string } {
    const check = canLaunchExpedition(config, this.militaryContext());
    if (!check.ok) return check;
    if (config.generalId && !this.state.generals.some(g => g.id === config.generalId && !g.deployed)) {
      return { ok: false, reason: 'general_unavailable' };
    }
    this.addResource('grain', -config.grainAllocated, 'expedition');
    if (config.generalId) this.state.generals = deployGeneralFn(config.generalId, this.state.generals);
    const rng = createRng((this.state.rngSeed ^ this.state.currentDay ^ 0x6217) >>> 0);
    this.state.activeExpeditions.push(createExpedition(config, rng));
    this.emit(STATE_EVENTS.MILITARY_CHANGED, {});
    return { ok: true };
  }

  private runMilitaryTick(): void {
    // 1. 常备军力随兵/建筑/将领刷新（NPC/外交据此判断）
    this.state.playerMilitaryPower = this.computeCurrentMilitaryPower();
    // 2. 出征推进 + 到期结算
    if (this.state.activeExpeditions.length > 0) {
      const grain = this.state.resources['grain'] ?? 0;
      const ongoing: ActiveExpedition[] = [];
      for (const exp of this.state.activeExpeditions) {
        const ticked = tickExpedition(exp, grain);
        if (ticked.daysRemaining > 0) { ongoing.push(ticked); continue; }
        this.resolveExpedition(ticked);
      }
      this.state.activeExpeditions = ongoing;
    }
    // 3. 来犯预警倒计时 + 结算
    if (this.state.defenseAlerts.length > 0) {
      const remaining: DefenseAlert[] = [];
      for (const alert of this.state.defenseAlerts) {
        const next = { ...alert, daysUntilAttack: alert.daysUntilAttack - 1 };
        if (next.daysUntilAttack > 0) { remaining.push(next); continue; }
        this.resolveIncomingAttack(next);
      }
      this.state.defenseAlerts = remaining;
    }
    // 4. 每月将领忠诚衰减 + 叛逃
    if (this.state.currentDay > 0 && this.state.currentDay % 30 === 0 && this.state.generals.length > 0) {
      const rng = createRng((this.state.rngSeed ^ this.state.currentDay ^ 0x10a1) >>> 0);
      const { generals, defected } = tickLoyalty(this.state.generals, rng);
      this.state.generals = generals;
      if (defected.length > 0) this.emit(STATE_EVENTS.GENERALS_CHANGED, { defected });
    }
    // 5. 偶发来犯预警：敌对(stance<-40)且更强的邻国可能来犯，给 3 日反应窗口。低频，避免压垮玩家。
    //    玩家的"应对"=平时养兵——有兵则守土结算，无兵则被劫掠（见 resolveIncomingAttack）。
    if (this.state.defenseAlerts.length === 0 && this.state.currentDay > 0) {
      const rng = createRng((this.state.rngSeed ^ this.state.currentDay ^ 0xa1e27) >>> 0);
      if (rng.next() < 0.012) {
        const hostile = this.state.npcCountries.filter(n => n.stance < -40 && n.militaryPower > this.state.playerMilitaryPower);
        if (hostile.length > 0) {
          const pick = hostile[rng.nextInt(0, hostile.length - 1)]!;
          const alert: DefenseAlert = { npcId: pick.id, daysUntilAttack: 3, npcStrength: pick.militaryPower };
          this.state.defenseAlerts.push(alert);
          this.emit(STATE_EVENTS.DEFENSE_ALERT, { alert });
        }
      }
    }
  }

  private resolveExpedition(exp: ActiveExpedition): void {
    const npc = this.findNpcState(exp.config.npcId);
    const bonus = exp.config.generalId ? computeGeneralBonus(exp.config.generalId) : null;
    const myStrength = computeArmyStrength(exp.config.units, exp.morale, bonus?.command) * (bonus?.attackMul ?? 1);
    const enemyStrength = npc?.militaryPower ?? 30;
    const totalUnits = Object.values(exp.config.units).reduce((s, n) => s + (n ?? 0), 0);
    const rng = createRng((this.state.rngSeed ^ this.state.currentDay ^ 0xba77e) >>> 0);
    const r = resolveBattle(myStrength, enemyStrength, totalUnits, rng, false);
    if (r.lootGrain > 0) this.addResource('grain', r.lootGrain, 'war_loot');
    if (r.lootGold > 0) this.addResource('gold', r.lootGold, 'war_loot');
    if (r.unitsLost > 0) this.killSoldiers(r.unitsLost);
    if (npc) npc.stance = Math.max(-100, Math.min(100, npc.stance + r.npcStanceDelta));
    if (r.renownGain !== 0) {
      this.addModifier({
        id: `war_renown_${this.state.currentDay}_${exp.config.npcId}`, name: '战功声望', category: 'military', stackable: true,
        effects: [{ target: 'country_renown', op: 'add', value: r.renownGain }], visualBadge: null,
        remainingDays: -1, description: '战功声望', descPlain: '战功声望',
      });
    }
    if (exp.config.generalId) {
      this.state.generals = applyBattleResult(this.state.generals, exp.config.generalId, r.outcome !== 'defeat');
      this.state.generals = returnGeneralFn(exp.config.generalId, this.state.generals);
    }
    this.emit(STATE_EVENTS.EXPEDITION_RESOLVED, { result: r, npcId: exp.config.npcId, target: exp.config.target });
  }

  private resolveIncomingAttack(alert: DefenseAlert): void {
    // 守土只算"不在外出征的兵"（出征在外的兵不能同时守家——修 DeepSeek 一兵两用）。
    const soldiers = this.availableSoldiers();
    const rng = createRng((this.state.rngSeed ^ this.state.currentDay ^ 0xdefe2) >>> 0);
    if (soldiers <= 0) {
      const loss = computeNoInterceptLoss({
        grain: this.state.resources['grain'] ?? 0, gold: this.state.resources['gold'] ?? 0, people: this.state.resources['people'] ?? 0,
      }, rng);
      if (loss.grainLost > 0) this.addResource('grain', -loss.grainLost, 'raided');
      if (loss.goldLost > 0) this.addResource('gold', -loss.goldLost, 'raided');
      if (loss.peopleLost > 0) {
        this.shrinkPopulationClasses(loss.peopleLost);
        this.setResourceClamped('people', totalPopulation(this.state.populationClasses));
      }
      this.emit(STATE_EVENTS.EXPEDITION_RESOLVED, { defense: true, intercepted: false, npcId: alert.npcId });
      return;
    }
    // 守军以"现有最强可用兵种"列阵（而非恒按民兵），让练兵场/马厩等防御也增益。
    // c1023-03：选型段外迁 bestDefenseUnit。
    const bestDef: UnitType = bestDefenseUnit(this.militaryContext());
    const myDef = computeDefenseStrength({ [bestDef]: soldiers }, 80);
    const r = resolveBattle(myDef, alert.npcStrength, soldiers, rng, true);
    if (r.unitsLost > 0) this.killSoldiers(r.unitsLost);
    this.emit(STATE_EVENTS.EXPEDITION_RESOLVED, { defense: true, intercepted: true, result: r, npcId: alert.npcId });
  }

  /** 战损：从兵阶层扣，并同步 people。 */
  private killSoldiers(n: number): void {
    const lost = Math.min(this.state.populationClasses.soldier, Math.max(0, Math.floor(n)));
    if (lost <= 0) return;
    this.state.populationClasses.soldier -= lost;
    this.addResource('people', -lost, 'war_loss');
  }

  // ============== B-4.3：互斥国策 ==============

  getExclusivePolicies(): readonly string[] { return this.state.exclusivePolicies; }

  adoptExclusivePolicy(policyId: string): boolean {
    const excluded = getExcludedPolicyId(policyId);
    if (excluded === undefined) return false;
    const group = POLICY_EXCLUSION_GROUPS.find(g =>
      g.policies[0].id === policyId || g.policies[1].id === policyId);
    if (!group) return false;
    if (this.state.grade < group.minGrade) return false;
    if (this.state.exclusivePolicies.includes(policyId)) return false;
    const idx = this.state.exclusivePolicies.indexOf(excluded);
    if (idx >= 0) this.state.exclusivePolicies.splice(idx, 1);
    this.state.exclusivePolicies.push(policyId);
    return true;
  }

  // ============== Phase2：故事导演层（仅 story 模式） ==============

  getStoryFlags(): Readonly<StoryFlags> | null {
    return this.state.storyFlags ? { ...this.state.storyFlags } : null;
  }

  /** 进故事模式：初始化 storyFlags = 序章态 + 应用故事双表起始资源（覆盖沙盒基线）。IntroScene 立国时调。 */
  startStoryMode(): void {
    this.state.mode = 'story';
    this.state.storyFlags = {
      chapter: 0,
      unifyPath: null,
      unified: false,
      powerAxis: 0,
      resourceAxis: 0,
      storyEventsTriggered: [],
      chapterStartDay: this.state.currentDay,
      ending: null,
    };
    // §8.1 双表：故事起始资源覆盖（main.ts 已发沙盒基线，这里改写为故事 drama 基线）
    const start = getBalanceConfig('story').startingResources;
    for (const id of RESOURCE_IDS) {
      const v = start[id];
      if (v !== undefined) this.setResourceClamped(id, v);
    }
    // 本入口只在立邦时调用。故事初始户籍与起始资源同步，不沿用沙盒人口。
    this.state.populationClasses = createDefaultPopulation(this.state.resources.people ?? 0);
  }

  /** 每日故事 tick：序章未统一时判定多途径统一，达成则播种双轴 + emit STORY_UNIFIED（场景接管跳变）。
   *  c1025-02：主体外迁 storyTickStep（domains/storyDomain）；瞬态 storyTransitionPending 经 outcome 写回。 */
  private runStoryTick(): void {
    if (this.state.mode !== 'story' || !this.state.storyFlags) return;
    const out = storyTickStep(
      {
        mode: this.state.mode,
        storyFlags: this.state.storyFlags,
        npcCountries: this.state.npcCountries,
        playerRenown: this.getPlayerRenown(),
        currentDay: this.state.currentDay,
        storyTransitionPending: this.storyTransitionPending,
      },
      this.io.story.storyTick,
    );
    this.storyTransitionPending = out.storyTransitionPending;
  }

  private runBreathingTick(): void {
    const day = this.state.currentDay;
    if (
      day - this.breathingState.lastToastDay < DEFAULT_BREATHING_CONFIG.toastIntervalMin
      && day - this.breathingState.lastBulletinDay < DEFAULT_BREATHING_CONFIG.bulletinIntervalMin
    ) {
      return;
    }
    const cal = dayToCalendar(day);
    const buildingDefIds = this.getWorkingDefIds();
    const totalPop = this.state.resources.people ?? 0;
    const idleLabor = this.getIdleLabor();
    const populationRatio = totalPop > 0 ? idleLabor / totalPop : 1;
    const npcs = this.state.npcCountries;
    let hasHostileNpc = false;
    let hasFriendlyNpc = false;
    for (let i = 0; i < npcs.length; i++) {
      const stance = npcs[i]!.stance;
      if (stance <= -30) hasHostileNpc = true;
      if (stance >= 30) hasFriendlyNpc = true;
      if (hasHostileNpc && hasFriendlyNpc) break;
    }
    const ctx: BreathingContext = {
      currentDay: this.state.currentDay,
      season: cal.season,
      resources: this.state.resources as Record<string, number>,
      populationRatio,
      buildingDefIds,
      buildingProduced: (defId, resource) => buildingDefIds.has(defId) && this.state.settlements.some(town => {
        const actual = this.lastTownProduction.get(town);
        return town.unlocked && actual !== undefined && town.buildings.some((building, index) =>
          building.defId === defId && building.status === 'working'
          && (actual.buildingDetails[index]?.actualOutput[resource] ?? 0) > 0,
        );
      }),
      hasHostileNpc,
      hasFriendlyNpc,
      crisisActive: this.state.crisisActive,
      grade: this.state.grade,
      lastEventDay: this.state.lastEventDay,
    };
    const rng = createRng(this.state.rngSeed ^ (this.state.currentDay * 0x2B57));
    const rngFn = () => rng.next();
    const toast = tickBreathingToast(this.breathingState, ctx, rngFn);
    if (toast.entry) {
      this.emit(STATE_EVENTS.BREATHING_TOAST, { entry: toast.entry });
    }
    const bulletin = tickBreathingBulletin(this.breathingState, ctx, rngFn);
    if (bulletin.entry) {
      this.emit(STATE_EVENTS.BREATHING_BULLETIN, { entry: bulletin.entry });
    }
  }

  private runHistorianTick(): void {
    // c925-db58：缺粮天数取**存档明文字段**，不再用运行时计数器。
    // 旧写法 `this.historianGrainNegDays = (resources.grain < 0) ? +1 : 0` 恒为 0——
    // 存粮经 setResourceClamped 已 clamp≥0，`grain < 0` 永假 ⇒ hist_02_grain_low（"粮已见底"）
    // 在真实跑图里根本发不出；且该计数器不持久化、replaceState 读档后归零，与存档不同源。
    const seenCache = this.getSeenJitHintsCache();
    if (seenCache.allHistorianSeen) return;

    const cal = dayToCalendar(this.state.currentDay);
    const buildings = this.nationalBuildings();
    const workingDefIds = this.getWorkingDefIds();
    let hasGoldCostBuilding = false;
    let nonBlueprintCount = 0;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i]!;
      if (b.status === 'constructing') hasGoldCostBuilding = true;
      if (b.status !== 'blueprint') nonBlueprintCount++;
    }
    const npcs = this.state.npcCountries;
    let hasHostileNpc = false;
    for (let i = 0; i < npcs.length; i++) {
      if (npcs[i]!.stance <= -30) { hasHostileNpc = true; break; }
    }
    const housingCap = this.getHousingCap();
    const ctx: HistorianContext = {
      currentDay: this.state.currentDay,
      isFirstDay: this.state.currentDay === 1,
      grainNegativeDays: this.state.grainNegativeDays,
      gold: this.state.resources.gold ?? 0,
      hasGoldCostBuilding,
      policyPanelUnlocked: this.state.grade >= 1 && this.getAdoptedPolicyIds().size === 0,
      hasHostileNpc,
      populationAtCap: (this.state.resources.people ?? 0) >= housingCap && housingCap > 0,
      gradeJustAscended: this.historianGradeAscended,
      idleDays: this.state.currentDay - this.state.lastPlayerActionDay, // c1007-30 派生式
      crisisActive: this.state.crisisActive,
      noAdjacentBonus: workingDefIds.has('bld_farm') && !workingDefIds.has('bld_well') && nonBlueprintCount >= 5,
      isFirstWinter: cal.season === 3,
      hasAvailableGeneral: this.hasAvailableGeneral(),
      seenIds: seenCache.value,
    };
    const result = checkHistorian(ctx);
    if (result.advice) {
      this.state.seenJitHints.push(result.advice.id);
      this.emit(STATE_EVENTS.HISTORIAN_ADVICE, { advice: result.advice });
    }
    if (result.advice?.id === 'hist_07_grade_ascend') {
      this.historianGradeAscended = false;
    }
  }

  /**
   * P2 通牒状态机（每日，在怨愤自然回落之前判定）：
   * 无通牒 + 怨愤 ≥85 → 开启 10 日倒计时；
   * 通牒中 + 怨愤 ≤55 → 解除（人心可挽回）；
   * 通牒中 + 到期仍高企 → 民变爆发：掉人口（复用 planUnrestEffects）、挫士气、怨愤重置 60。
   */
  private runUltimatumPhase(): void {
    const wrath = this.state.publicWrath;
    const endDay = this.state.wrathUltimatumEndDay;

    if (shouldStartUltimatum(wrath, endDay)) {
      this.state.wrathUltimatumEndDay = this.state.currentDay + ULTIMATUM_DAYS;
      this.emit(STATE_EVENTS.ULTIMATUM_STARTED, {
        endDay: this.state.wrathUltimatumEndDay,
        days: ULTIMATUM_DAYS,
      });
      return;
    }

    if (shouldLiftUltimatum(wrath, endDay)) {
      this.state.wrathUltimatumEndDay = null;
      this.emit(STATE_EVENTS.ULTIMATUM_LIFTED, { wrath });
      return;
    }

    if (shouldExplodeUltimatum(this.state.currentDay, endDay)) {
      const currentPeople = this.state.resources['people'] ?? 0;
      const eff = planUnrestEffects(currentPeople, this.state.crisisCount);
      // 流失必须落在阶层上（shrinkPopulationClasses 农→工→兵→士级联扣减）：
      // 只减 people 资源会被次日人口阶段的阶层同步回写，等于没流失（与危机民变同源坑）。
      if (eff.peopleDelta < 0) {
        this.shrinkPopulationClasses(Math.min(currentPeople, -eff.peopleDelta));
        this.setResourceClamped('people', totalPopulation(this.state.populationClasses));
      }
      this.adjustMorale(eff.moraleDelta, 'ultimatum_revolt');
      this.state.publicWrath = ULTIMATUM_EXPLOSION_WRATH_RESET;
      this.state.wrathUltimatumEndDay = null;
      this.emit(STATE_EVENTS.ULTIMATUM_EXPLODED, {
        lostPeople: -eff.peopleDelta,
        moraleDrop: -eff.moraleDelta,
        wrath: this.state.publicWrath,
      });
      this.emit(STATE_EVENTS.WRATH_CHANGED, {
        value: this.state.publicWrath,
        reason: 'ultimatum_revolt',
      });
    }
  }

  /** P2 通牒快照（HUD 倒计时 / UI 展示用；纯读）。 */
  getUltimatum(): { active: boolean; daysLeft: number; endDay: number | null } {
    const endDay = this.state.wrathUltimatumEndDay;
    return {
      active: endDay !== null,
      daysLeft: ultimatumDaysLeft(this.state.currentDay, endDay),
      endDay,
    };
  }

  /** A1：每日民心/怨愤沉淀——怨愤自然回落、颂声加成可逆、怨愤临界强推阶层诉求。 */
  private runSentimentSettlePhase(): void {
    // B2：名望每日产出（随国格递增；有上限，逼着玩家花，否则溢出浪费）
    const influenceCap = this.getInfluenceCap();
    const influenceCur = this.getInfluence();
    if (influenceCur < influenceCap) {
      this.addResource('influence', Math.min(this.getBaseInfluenceGain(this.state.currentDay), influenceCap - influenceCur), 'influence');
    }
    // 怨愤临界 → 强推阶层诉求（复用 factionSystem 诉求模态）+ 可见警示
    // 注意：判定必须在「自然回落」之前，否则 70 阈值当天会先掉到 69 漏判。
    if (shouldForceWrathDemand(this.getPublicWrath(), this.state.lastWrathDemandDay, this.state.currentDay)) {
      this.state.lastWrathDemandDay = this.state.currentDay;
      this.state.factionState.nextEventDay = Math.min(this.state.factionState.nextEventDay, this.state.currentDay + 1);
      this.emit(STATE_EVENTS.WRATH_ALERT, { text: '民怨沸腾，举国侧目——不日必有诉求上达，速思抚民之策。' });
    }
    // P2 通牒：怨愤 ≥85 → 限期倒计时；期内压回 55 解除；到期未解 → 民变爆发。
    // 同样必须在自然回落之前判定（85 当天不能被 1 点回落吞掉）。
    this.runUltimatumPhase();
    // 太平日子怨愤每天自然回落（危机期间不回落）
    if (!this.state.crisisActive && this.state.publicWrath > 0) {
      this.adjustWrath(-WRATH_PASSIVE_DECAY_PER_DAY, 'settle');
    }
    // 民心鼎盛给「颂声」加成（可逆：民心回落即移除）
    const praiseId = 'mod_praise_of_people';
    const mods = this.state.activeModifiers;
    let hasPraise = false;
    for (let i = 0; i < mods.length; i++) {
      if (mods[i]!.id === praiseId) { hasPraise = true; break; }
    }
    if (this.state.playerMorale >= PRAISE_MORALE_THRESHOLD && !hasPraise) {
      this.addModifier({
        id: praiseId,
        name: '民心颂声',
        category: 'culture',
        stackable: false,
        effects: [{ target: 'population_happiness', op: 'add', value: 5 }],
        visualBadge: null,
        remainingDays: -1,
        description: '民心鼎盛，百姓颂声载道。',
        descPlain: '民心鼎盛，百姓颂声载道。',
      });
    } else if (this.state.playerMorale < PRAISE_MORALE_FALLBACK && hasPraise) {
      this.removeModifier(praiseId);
    }
  }

  /** 推进到指定章节并发 banner 事件（GameScene 跳变过场结束 / runStoryTick 占位推进调用）。
   *  c1025-02：主体外迁 advanceChapterStep（domains/storyDomain）；公共签名保持。 */
  advanceStoryChapter(chapter: number): void {
    advanceChapterStep(
      this.state.storyFlags,
      chapter,
      this.state.currentDay,
      this.io.story.advanceChapter,
    );
  }

  /**
   * 隐性双轴累积（仅 story 模式）：抉择（国策/朝令/事件）携带的 storyAxisDelta 累加，
   * 跨档位时发一条史官氛围评语（半可视化反馈）。
   *  c1025-02：主体外迁 pushStoryAxisStep（domains/storyDomain）。
   */
  private pushStoryAxis(delta: { power?: number; production?: number } | undefined): void {
    pushStoryAxisStep(this.state.mode, this.state.storyFlags, delta, this.io.story.pushStoryAxis);
  }

  // ============== Phase1：NPC 动态成长 ==============

  /**
   * 沙盒新局随机地图重生成（仅在开局第 0 日且尚未建任何建筑时生效）。
   * 保持 makeDefaultState() 默认种子 12345 不变以守护单测确定性；真正进入沙盒新局时由此方法
   * 同步更新 rngSeed、王都地图、worldMapAccessor、古迹点与古迹事件。
   */
  reseedNewGameWorld(seed: number): boolean {
    if (this.state.currentDay > 0 || this.state.buildings.length > 0) return false;
    const normalized = Number.isFinite(seed) ? ((Math.floor(Math.abs(seed)) >>> 0) || 1) : 1;
    const { width, height } = this.state.worldMap;
    const freshMap = generateMap({ width, height, seed: normalized });
    this.state.rngSeed = normalized;
    this.state.worldMap = freshMap;
    this.active.worldMap = freshMap;
    const capital = this.state.settlements.find(t => t.id === 'capital');
    if (capital) {
      capital.worldMap = freshMap;
      this.fields.set(capital, {});
    }
    this.worldMapAccessor = new WorldMapAccessor(freshMap);
    this.state.relicSites = generateRelicSites(normalized, width, height);
    this.events = [...this.baseEvents, ...this.buildRelicEvents()];
    return true;
  }

  /** 新局重置 NPC 阵容（用随机种子从池中选 4，含 ≥1 蛮夷）。IntroScene 立国时调，使每局不同。 */
  startNewGameNpcs(seed: number): void {
    this.state.npcCountries = selectNpcsForGame(seed);
    // A-3：新游戏注入当前季节 modifier
    if (!this.state.activeModifiers.some(isSeasonModifier)) {
      const cal = dayToCalendar(this.state.currentDay);
      this.state.activeModifiers = applySeasonTransition(this.state.activeModifiers, cal.season);
    }
  }

  /** story 固定 roster 注入（PLAN#2 接线·c1023-06）：story 立国用固定名单（8 国池全量）；sandbox 仍走 startNewGameNpcs 种子随机。 */
  startStoryRosterNpcs(): void {
    this.state.npcCountries = makeRosterNpcStates();
  }

  /**
   * 每日：NPC 军力随季成长 + 玩家强弱驱动合纵/骚扰/内斗。
   * c1025-01：编排/结算主体外迁 npcDynamicsTickStep（domains/storyDomain）；副作用经 io 回调
   * 保留在此，emit 次序逐字保真；瞬态 lastActId 与标量 playerMilitaryPower/worldWariness 经 outcome 写回。
   */
  private runNpcDynamicsTick(): void {
    const warinessBeforeDrift = this.state.worldWariness;
    const out = npcDynamicsTickStep(
      {
        npcCountries: this.state.npcCountries,
        currentDay: this.state.currentDay,
        grade: this.state.grade,
        playerMilitaryPower: this.state.playerMilitaryPower,
        renown: this.getPlayerRenown(),
        people: this.state.resources['people'] ?? 0,
        rngSeed: this.state.rngSeed,
        worldWariness: this.state.worldWariness,
        lastActId: this.lastActId,
      },
      this.io.story.npcDynamics,
    );
    this.lastActId = out.lastActId;
    this.state.playerMilitaryPower = out.playerMilitaryPower;
    this.state.worldWariness = out.worldWariness;
    const routes = this.state.tradeRoutes;
    let hasActiveRoute = false;
    for (let i = 0; i < routes.length; i++) {
      if (!routes[i]!.paused) { hasActiveRoute = true; break; }
    }
    if (hasActiveRoute) {
      this.advanceTradeRoutes(out.tribalHarassment, warinessBeforeDrift);
    }
  }

  // ============== Phase1：人口增长 ==============

  /**
   * BUG-A：负增长（超住房上限的"无家可归"流失）唯一出口——从农→工→兵→士级联扣减、不扣穿 0。
   * 与 applyStarvation 的 STARVATION_ORDER 同序，保证负增长口径单一、不分裂。返回实际扣减数。
   * c1023-02：主体外迁 shrinkClasses。
   */
  private shrinkPopulationClasses(n: number): number {
    return shrinkClasses(this.state.populationClasses, n);
  }

  /**
   * 每日：有余粮 + 未满住房上限 → 人口渐增。缺粮减员**不在此**（由 runStarvationTick 独家负责，
   * 避免双重扣减）。余粮正反馈：粮储够的天数越多增长越快，封顶 ×1.5。
   * c1023-02：主体外迁 populationTickStep（库存/阶层副作用经 io 回调保留在 store，emit 归位）。
   */
  private getNationalClassNeedsSnapshot(): Record<PopulationClass, ClassNeedState> {
    const len = this.state.buildings.length;
    const grainOk = (this.state.resources.grain ?? 0) >= 1;
    const riteOk = (this.state.resources.rite ?? 0) >= 1;
    const c = this.nationalClassNeedsCache;
    if (c && c.rev === this.nationalBuildingRev && c.buildingsLen === len && c.grainOk === grainOk && c.riteOk === riteOk) {
      return c.value;
    }
    const value = classNeedsSnapshotFromWorking(this.getWorkingDefIds(), this.state.resources);
    this.nationalClassNeedsCache = { rev: this.nationalBuildingRev, buildingsLen: len, grainOk, riteOk, value };
    return value;
  }

  private runPopulationTick(): void {
    const outcome = populationTickStep(
      {
        mode: this.state.mode,
        resources: this.state.resources,
        populationClasses: this.state.populationClasses,
        buildings: this.nationalBuildings(),
        activeModifiers: this.state.activeModifiers,
        populationCarry: this.state.populationCarry,
        housingCap: this.getHousingCap(),
        classNeeds: this.getNationalClassNeedsSnapshot(),
      },
      this.io.population.populationTick,
    );
    this.state.populationCarry = outcome.carry;
    this.capital.populationCarry = outcome.carry;
    this.state.populationTrend = { day: this.state.currentDay, reason: outcome.reason, rawNet: outcome.rawNet };
  }

  /**
   * 人口状态快照（供 HUD 顶栏 + 详情面板）。reason 含 UI 专用的 'starve'：
   * 缺粮时（即便仍在 applyStarvation 宽限期内）也提前飘红预警，让玩家及时补粮。
   */
  getPopulationStatus(): {
    total: number;
    idle: number;
    laborGap: number;
    cap: number;
    reason: 'grow' | 'cap' | 'idle' | 'starve' | 'overflow';
    dailyRaw: number;
    classes: Readonly<PopulationClasses>;
    occupation: ClassOccupation;
    grainDays: number;
    grainCharge: number;
    shortageDays: number;
  } {
    const total = this.state.resources['people'] ?? 0;
    const employed = this.getEmployedLabor();
    const grainStock = this.state.resources['grain'] ?? 0;
    const cap = this.getHousingCap();
    const currentDay = this.state.currentDay;
    const trend = this.state.populationTrend?.day === currentDay ? this.state.populationTrend : undefined;
    const trendReason = trend?.reason;
    const trendRaw = trend?.rawNet ?? 0;
    const shortageDays = this.state.grainNegativeDays;
    const cls = this.state.populationClasses;
    const rev = this.nationalBuildingRev;
    const buildingsLen = this.state.buildings.length;
    const c = this.populationStatusCache;
    if (
      c
      && c.total === total
      && c.grainStock === grainStock
      && c.employed === employed
      && c.cap === cap
      && c.currentDay === currentDay
      && c.trendReason === trendReason
      && c.trendRaw === trendRaw
      && c.shortageDays === shortageDays
      && c.farmer === cls.farmer
      && c.worker === cls.worker
      && c.soldier === cls.soldier
      && c.scholar === cls.scholar
      && c.rev === rev
      && c.buildingsLen === buildingsLen
    ) {
      return c.value;
    }
    const grainPerDay = residentStockCharges(cls).totalGrain;
    const grainDays = grainPerDay > 0 ? grainStock / grainPerDay : Infinity;
    let reason: PopulationTickOutcome['reason'] | 'starve' = trendReason ?? 'idle';
    if (grainStock <= 0 && total > 0) reason = 'starve';
    const value = Object.freeze({
      total,
      idle: idleLaborOf(total, employed),
      laborGap: Math.max(0, employed - total),
      cap,
      reason,
      dailyRaw: trendRaw,
      classes: { farmer: cls.farmer, worker: cls.worker, soldier: cls.soldier, scholar: cls.scholar },
      occupation: this.getClassOccupation(),
      grainDays,
      grainCharge: grainPerDay,
      shortageDays,
    });
    this.populationStatusCache = {
      total,
      grainStock,
      employed,
      cap,
      currentDay,
      trendReason,
      trendRaw,
      shortageDays,
      farmer: cls.farmer,
      worker: cls.worker,
      soldier: cls.soldier,
      scholar: cls.scholar,
      rev,
      buildingsLen,
      value,
    };
    return value;
  }

  /** B-0：每日转化队列推进（4 天完成一批转化） */
  private runConversionTick(): void {
    if (this.state.conversionQueue.length === 0) return;
    const { completed, remaining } = tickConversionQueue(this.state.conversionQueue);
    this.state.conversionQueue = remaining;
    for (const order of completed) {
      this.state.populationClasses[order.to] += order.count;
    }
  }

  /** B-0：缺粮饥饿减员（宽限 5 日 → 温和 2% → 15 日后严重 5%）。c1023-02：主体外迁 starvationTickStep。 */
  private runStarvationTick(): void {
    const out = starvationTickStep(
      {
        resources: this.state.resources,
        populationClasses: this.state.populationClasses,
        grainNegativeDays: this.state.grainNegativeDays,
      },
      this.io.population.starvationTick,
    );
    this.state.grainNegativeDays = out.grainNegativeDays;
    this.state.populationClasses = out.populationClasses;
  }

  // ============== Phase1：可翻身低谷（无 Game Over） ==============

  /** 每日：国库+存粮双零累计达 §7 阈值 → 触发危机；资源回正连续 N 日 → 解除危机态。附庸态每季抽成。 */
  private runCrisisTick(): void {
    if (isDualZero(this.state.resources)) {
      this.state.dualZeroDays += 1;
      this.state.crisisRecoverDays = 0;
      if (this.state.dualZeroDays >= CRISIS_GRACE_DAYS && !this.state.crisisActive) {
        this.applyCrisis();
      }
    } else {
      this.state.dualZeroDays = 0;
      if (this.state.crisisActive) {
        this.state.crisisRecoverDays += 1;
        if (this.state.crisisRecoverDays >= CRISIS_RECOVER_DAYS) {
          this.state.crisisActive = false;
          this.state.crisisRecoverDays = 0;
        }
      }
    }
    // 纳贡附庸：每季（30 日）向宗主抽成 gold/grain，直到赎身（redeemVassalage）
    if (this.state.vassalOf !== null && this.state.currentDay > 0 && this.state.currentDay % 30 === 0) {
      const goldTribute = planTribute(this.state.resources['gold'] ?? 0);
      const grainTribute = planTribute(this.state.resources['grain'] ?? 0);
      if (goldTribute > 0) this.addResource('gold', -goldTribute, 'tribute');
      if (grainTribute > 0) this.addResource('grain', -grainTribute, 'tribute');
    }
  }

  /** 核心建筑（不可被割让）→ c1023-04 已外迁 domains/constructionDomain（CORE_BUILDING_IDS，值不变）。 */

  /** 可被割让的 working 非核心建筑（最近建的在数组末尾）。c1023-04：主体外迁 cedableWorkingBuildings。 */
  private cedableBuildings(): BuildingInstance[] {
    return cedableWorkingBuildings(this.nationalBuildings());
  }

  /** 是否存在军力远超玩家(≥2×)的敌对 NPC——可逼为附庸。 */
  private findStrongHostileNpc(): NpcCountryState | undefined {
    const pmp = this.state.playerMilitaryPower;
    return this.state.npcCountries.find(n => n.stance < 0 && n.militaryPower >= Math.max(20, pmp * 2));
  }

  /**
   * 施加低谷危机（§7）：按情境选 民变/纳贡附庸/割地，防刷递增。无 Game Over、同局可恢复。
   * emit 顺序：先施加后果 → 末发 CRISIS_TRIGGERED（带 kind + summary），保证 UI 读到终态。
   */
  private applyCrisis(): void {
    this.state.crisisActive = true;
    this.state.dualZeroDays = 0;
    this.state.crisisRecoverDays = 0;

    const strongHostile = this.findStrongHostileNpc();
    const cedable = this.cedableBuildings();
    const kind: CrisisKind = chooseCrisisKind({
      hasStrongHostileNpc: !!strongHostile && this.state.vassalOf === null,
      cedableBuildingCount: cedable.length,
    });
    this.adjustWrath(WRATH_CRISIS_DELTA[kind], `crisis_${kind}`);
    const n = this.state.crisisCount; // 本次之前的危机数（用于递增）

    let summary = '';
    if (kind === 'vassalage' && strongHostile) {
      // 纳贡附庸：强邻趁火打劫逼为附庸，每季抽成，可赎身
      this.state.vassalOf = strongHostile.id;
      strongHostile.stance = Math.max(-100, Math.min(100, strongHostile.stance + 30)); // 宗主缓和
      this.adjustMorale(-(10 + n * 5), 'crisis_vassalage');
      const lord = getNpcDef(strongHostile.id)?.name ?? '强邻';
      summary = `国弱不能自立，「${lord}」陈兵压境，迫我称臣纳贡。岁输其半，可待来日赎身自主。`;
    } else if (kind === 'cession' && cedable.length > 0) {
      // 割地：丢最近建的非核心 working 建筑
      const lost = cedable[cedable.length - 1]!;
      lost.status = 'derelict';
      const owner = this.state.settlements.find(town => town.buildings.includes(lost))!;
      this.invalidateBuildingFields(owner);
      this.invalidateBuildingProduction(owner, owner.buildings.indexOf(lost));
      const lostName = getBuildingDef(lost.defId)?.name ?? '城邑';
      const moraleDrop = planCessionMoraleDrop(n);
      this.adjustMorale(moraleDrop, 'crisis_cession');
      if (owner === this.active) this.emit(STATE_EVENTS.BUILDING_UPGRADED, lost); // 复用刷新建筑视觉
      summary = `国库空、仓廪罄，旷日逾月。无力守土，「${lostName}」就此荒废。励精图治，尚可再起。`;
    } else {
      // 民变（默认）：掉人口 + 挫士气 + 降格
      const currentPeople = this.state.resources['people'] ?? 0;
      const eff = planUnrestEffects(currentPeople, n);
      // 流失落阶层（否则次日人口阶段同步回写，掉人无效）
      if (eff.peopleDelta < 0) {
        this.shrinkPopulationClasses(Math.min(currentPeople, -eff.peopleDelta));
        this.setResourceClamped('people', totalPopulation(this.state.populationClasses));
      }
      this.adjustMorale(eff.moraleDelta, 'crisis_unrest');
      const gradeFrom = this.state.grade;
      let gradeTo = gradeFrom;
      if (this.state.grade > 0) {
        gradeTo = this.state.grade - 1;
        this.state.grade = gradeTo;
        this.emit(STATE_EVENTS.GRADE_CHANGED, {
          from: gradeFrom, to: gradeTo, def: gradeDefAt(gradeTo), reason: 'crisis',
        });
      }
      const demoted = gradeTo !== gradeFrom ? `，国格降为「${gradeDefAt(gradeTo).name}」` : '';
      summary = `国库空、仓廪罄，旷日逾月。民有流散、士气大挫${demoted}。励精图治，尚可再起。`;
    }

    this.state.crisisCount += 1; // 防刷递增：下次更狠
    this.emit(STATE_EVENTS.CRISIS_TRIGGERED, { kind, summary, crisisCount: this.state.crisisCount });
  }

  /** 赎身：附庸态下攒够 gold 可一次性恢复自主。 */
  redeemVassalage(): { ok: boolean; reason?: string } {
    if (this.state.vassalOf === null) return { ok: false, reason: 'not_vassal' };
    if ((this.state.resources['gold'] ?? 0) < VASSAL_REDEEM_GOLD) return { ok: false, reason: 'insufficient_resources' };
    this.addResource('gold', -VASSAL_REDEEM_GOLD, 'redeem_vassalage');
    this.state.vassalOf = null;
    this.adjustMorale(10, 'redeem_vassalage');
    this.emit(STATE_EVENTS.NPC_DYNAMICS_TICK, undefined);
    return { ok: true };
  }

  isVassal(): boolean { return this.state.vassalOf !== null; }
  getVassalOf(): string | null { return this.state.vassalOf; }
  isCrisisActive(): boolean { return this.state.crisisActive; }

  setLastSeenNow(now: number = Date.now()): void {
    this.state.lastSeenTimestamp = now;
  }

  /**
   * c1028-04（OFFLINE_REWARD 甲案接线，D1025-nod #6）：读档/回归路径调用——
   * 按离线时长一次性结算快照资源收益（纯计算在 offlineReward.ts）。
   * 同一局的结算和时间戳共用同一时钟。读取其他快照时以该档时间戳为准。
   * 分城核对容量，仅实际到账量进入库存与 RESOURCES_CHANGED 通知。
   */
  settleOfflineReward(now: number = Date.now()): OfflineReport {
    const report: OfflineReport = { hours: 0, towns: [] };
    const lastSeen = this.state.lastSeenTimestamp;
    if (!Number.isFinite(now) || now <= 0 || now <= lastSeen) return report;
    this.setLastSeenNow(now);
    if (!Number.isFinite(lastSeen) || lastSeen <= 0) return report;
    for (const town of this.state.settlements) {
      if (!town.unlocked) continue;
      const context = town.id === 'capital' ? {} : { resources: town.localStockpile, worldMap: town.worldMap,
        logistics: this.getRoadNetwork(town).buildings, settlementBiomeMul: SETTLEMENT_DEFS[town.id].productionMul };
      const { hours, deltas } = settleOfflineReward(now, lastSeen, town.buildings, this.state.activeModifiers,
        getBuildingDef, context);
      report.hours = hours;
      if (!Object.keys(deltas).length) continue;
      const receipt = offlineDeposit(town, deltas);
      this.applyTownDeltas(town, receipt.received);
      report.towns.push(receipt);
    }
    return report;
  }

  replaceState(newState: GameState): void {
    this.saveTilesCache = new WeakMap();
    this.adoptedPolicyRev++;
    this.adoptedPolicySetCache = undefined;
    this.completedDecreeIdsCache = undefined;
    this.completedDecreeSetCache = undefined;
    this.seenJitHintsSetCache = undefined;
    this.npcCountriesCache = undefined;
    this.availableUnitTypesCache = undefined;
    this.militaryPowerCache = undefined;
    this.recruitableGeneralsCache = undefined;
    this.populationStatusCache = undefined;
    this.gradeProgressCache = undefined;
    this.treasuryResourcesCache = undefined;
    this.activeResourcesCache = undefined;
    this.activeModifiersCache = undefined;
    this.activeBuildingsCache = undefined;
    this.playerRenownCache = undefined;
    this.housingCapCache = undefined;
    this.employedLaborCache = undefined;
    this.populationClassesCache = undefined;
    this.classOccupationCache = undefined;
    this.nationalClassNeedsCache = undefined;
    // Slice G hardening：deserialize 已经在 saveLoad.ts 做过深度校验，但 replaceState
    // 也可能从内存里灌进 quick-save / 测试场景。运行时 modifier shape 出错会让 tickDay
    // NaN 蔓延，所以这里再过一道：每条 activeModifier.effects 走一遍 validateModifierEffect。
    for (const m of newState.activeModifiers) {
      try { validateModifierInstance(m); }
      catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`[GameStore.replaceState] invalid activeModifier "${m.id}": ${msg}`);
      }
    }
    // productionCarry 在旧存档里可能不存在 — saveLoad 会注入 {}，但内存路径要兜一道
    if (!newState.productionCarry) newState.productionCarry = {};
    // v0.9：旧存档没有 panelCollapsed —— 兜底默认全展开
    if (!newState.panelCollapsed) newState.panelCollapsed = { left: false, right: false };
    // v1.0 #2：旧存档没有 completedDecreeIds —— 兜底空数组
    if (!Array.isArray(newState.completedDecreeIds)) newState.completedDecreeIds = [];
    // v1.0 #6：旧存档没有 NPC 邦国字段 —— 兜底初始化
    if (!Array.isArray(newState.npcCountries) || newState.npcCountries.length === 0) {
      newState.npcCountries = makeInitialNpcStates();
    }
    if (typeof newState.playerMorale !== 'number') newState.playerMorale = 50;
    if (typeof newState.playerMilitaryPower !== 'number') newState.playerMilitaryPower = 30;
    // A1：怨愤与警示冷却字段（内存/旧测试路径可能缺）
    if (typeof newState.publicWrath !== 'number') newState.publicWrath = 0;
    if (typeof newState.lastWrathDemandDay !== 'number') newState.lastWrathDemandDay = null;
    // B1：警惕值/原因字段（内存/旧测试路径可能缺）
    if (typeof newState.worldWariness !== 'number') newState.worldWariness = WARINESS_BASELINE;
    if (typeof newState.lastWarinessReason !== 'string') newState.lastWarinessReason = null;
    // B2：宣传冷却字段（内存/旧测试路径可能缺）
    if (typeof newState.lastPropagandaDay !== 'number') newState.lastPropagandaDay = null;
    // C1：古迹点（旧档/内存路径可能缺 → 空数组，不重新生成以尊重存档）
    if (!Array.isArray(newState.relicSites)) newState.relicSites = [];
    // C2：终局字段兜底
    if (typeof newState.endgameAscendDay !== 'number') newState.endgameAscendDay = null;
    if (typeof newState.endgameLastWaveDay !== 'number') newState.endgameLastWaveDay = null;
    // Phase1：国格/低谷/模式字段——内存路径（quick-save/旧测试态）可能缺，兜底
    if (typeof newState.grade !== 'number') newState.grade = 0;
    if (typeof newState.gradeReached !== 'number') newState.gradeReached = newState.grade;
    if (typeof newState.tianxiaAcknowledged !== 'boolean') newState.tianxiaAcknowledged = false;
    if (typeof newState.dualZeroDays !== 'number') newState.dualZeroDays = 0;
    if (typeof newState.crisisActive !== 'boolean') newState.crisisActive = false;
    if (typeof newState.crisisRecoverDays !== 'number') newState.crisisRecoverDays = 0;
    if (newState.mode !== 'story' && newState.mode !== 'sandbox') newState.mode = 'sandbox';
    if (typeof newState.populationCarry !== 'number' || !Number.isFinite(newState.populationCarry)) newState.populationCarry = 0;
    // §7 / Phase2 字段兜底
    if (typeof newState.crisisCount !== 'number' || !Number.isFinite(newState.crisisCount)) newState.crisisCount = 0;
    if (typeof newState.vassalOf !== 'string') newState.vassalOf = newState.vassalOf === null ? null : null;
    if (newState.storyFlags === undefined) newState.storyFlags = null;
    // B-0：人口阶层（内存路径可能缺 → 全归 farmer）
    const curPeople = newState.resources.people ?? 0;
    const recordedZero = newState.resources.people === 0
      && POPULATION_CLASSES.every(cls => newState.populationClasses?.[cls] === 0);
    const hasCensus = !!newState.populationClasses && typeof newState.populationClasses === 'object'
      && totalPopulation(newState.populationClasses) > 0;
    if (!hasCensus) newState.populationClasses = createDefaultPopulation(curPeople);
    if (!Array.isArray(newState.conversionQueue)) newState.conversionQueue = [];
    if (typeof newState.grainNegativeDays !== 'number') newState.grainNegativeDays = 0;
    // 内存入口仍兜底缺失或冲突的旧状态；总口和四阶层明确为零时保留真实减员。
    if (!recordedZero && (!hasCensus || curPeople <= 0)) {
      const buildings = [...newState.buildings, ...(newState.settlements ?? [])
        .filter(town => town.unlocked && town.id !== (newState.activeSettlementId ?? 'capital'))
        .flatMap(town => town.buildings)];
      const employed = employedLaborOf(buildings);
      if (curPeople < employed) {
        const census = { ...newState.populationClasses };
        const missing = employed - totalPopulation(census);
        if (missing > 0) census.farmer += missing;
        else if (missing < 0) shrinkClasses(census, -missing);
        newState.populationClasses = census;
        newState.resources.people = employed;
      }
    }
    // A-3：存档加载时强制修正季节 modifier（防重复/损坏堆叠）
    {
      const cal = dayToCalendar(newState.currentDay);
      newState.activeModifiers = applySeasonTransition(newState.activeModifiers, cal.season);
    }
    this.state = newState;
    this.initializeSettlements(newState);
    this.worldMapAccessor = new WorldMapAccessor(newState.worldMap);
    // C1：读档后按新 state 的古迹点重建合成事件表（避免旧种子事件残留）
    this.events = [...this.baseEvents, ...this.buildRelicEvents()];
    // 已下架的事件没有可显示的选项，不能继续占用待处理槽。
    if (!this.getPendingEvent()) {
      newState.pendingEventId = null;
      newState.pendingEventDayStart = null;
    } else {
      const start = newState.pendingEventDayStart;
      if (typeof start !== 'number' || !Number.isFinite(start) || start < 0 || start > newState.currentDay) {
        // 旧档缺少起始日时，从存档日重新计时，避免加载后立即替玩家作选择。
        newState.pendingEventDayStart = newState.currentDay;
      }
    }
    // 瞬态字段重置：防止旧会话的暂停/呼吸/史官状态泄漏到新存档
    this.pauseHolders.clear();
    this.storyTransitionPending = false;
    this.breathingState = createBreathingState();
    this.historianGradeAscended = false;
    this.emit(STATE_EVENTS.STATE_REPLACED, undefined);
  }
}

function sameNpcState(a: NpcCountryState, b: NpcCountryState): boolean {
  if (
    a.id !== b.id
    || a.stance !== b.stance
    || a.militaryPower !== b.militaryPower
    || a.renown !== b.renown
    || a.tradeRoute !== b.tradeRoute
    || a.tradeCooldown !== b.tradeCooldown
    || a.warStatus !== b.warStatus
    || a.lastEnvoyDay !== b.lastEnvoyDay
    || a.lastWarDay !== b.lastWarDay
    || a.aggression !== b.aggression
    || a.lastActionDay !== b.lastActionDay
    || a.allyIds.length !== b.allyIds.length
  ) return false;
  for (let i = 0; i < a.allyIds.length; i++) {
    if (a.allyIds[i] !== b.allyIds[i]) return false;
  }
  return true;
}

interface ResourceBagSnapshotCache {
  ref: Partial<Record<ResourceId, number>>;
  keyCount: number;
  snap: Readonly<Partial<Record<ResourceId, number>>>;
}

function sameResourceBagSnapshot(
  cache: ResourceBagSnapshotCache,
  stock: Partial<Record<ResourceId, number>>,
): boolean {
  if (cache.ref !== stock) return false;
  const snap = cache.snap;
  let count = 0;
  for (const k in stock) {
    if (!Object.prototype.hasOwnProperty.call(stock, k)) continue;
    count++;
    if (!(k in snap) || snap[k as ResourceId] !== stock[k as ResourceId]) return false;
  }
  return count === cache.keyCount;
}

function makeResourceBagSnapshot(
  stock: Partial<Record<ResourceId, number>>,
): ResourceBagSnapshotCache {
  const copy: Partial<Record<ResourceId, number>> = {};
  let keyCount = 0;
  for (const k in stock) {
    if (!Object.prototype.hasOwnProperty.call(stock, k)) continue;
    copy[k as ResourceId] = stock[k as ResourceId];
    keyCount++;
  }
  return { ref: stock, keyCount, snap: Object.freeze(copy) };
}

interface ArraySnapshotCache<T> {
  ref: readonly T[];
  len: number;
  snap: readonly T[];
}

function sameArraySnapshot<T>(cache: ArraySnapshotCache<T>, arr: readonly T[]): boolean {
  if (cache.ref !== arr || cache.len !== arr.length) return false;
  const snap = cache.snap;
  for (let i = 0; i < arr.length; i++) {
    if (snap[i] !== arr[i]) return false;
  }
  return true;
}
