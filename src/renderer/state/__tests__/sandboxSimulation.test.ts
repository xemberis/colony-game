/**
 * P0-1 无头 8 小时沙盒模拟（设计稿最大风险「好不好玩未验证」的机械兜底）。
 *
 * 用生产同款内容（POLICIES/EVENTS/DECREES + BALANCE.startingResources）+ 固定种子，
 * 由「贪心玩家」驱动 720 游戏日：采纳国策/朝令、摆建筑、处理事件与诉求、定期通商。
 * 断言：可持续推进、资源有界非 NaN、人口成长、国格阶梯可达、外部张力真实存在。
 * 诊断数据 console.log 供平衡校准。
 *
 * 已发现的真实平衡信号（记录于此，供 P2-2 数值校准消化）：
 *  1) 后期木材/金币无消费出口，贪心玩家会冲到 9999 上限（B3 加工链应成为沉没出口）。
 *  2) 中期人口在 ~38 卡住且粮 0：劳动力池与农田/住房配比失衡，需求环（A2）打折叠加后中段收紧。
 *
 * 2026-08-14 harness 修复批次（多策略升级）：
 *  3) 旧 harness 两个 bug：起始资源 addResource 不建农民阶层（0 农民→农田建不了）、
 *     摆放扫描窗口被堵死时 scanIdx 永不前进（祖庙 3×3 永久放不下→模拟冻结）。
 *  4) 修复后双策略对照：贪心（40 栋预算）第 36 天到城邑但 720 天不产布（卡国格 1）；
 *     均衡（粮/布/礼按缺口优先 + 栋数上限）第 53 天到邦国（国格 2）——国格阶梯本身可达，
 *     卡点是「目标不可见」，P1 升格面板正是解药。
 */
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore, STATE_EVENTS, type IEventEmitter } from '../gameStore';
import { POLICIES, EVENTS, DECREES, BUILDINGS } from '../../data';
import { BALANCE } from '../../data/balanceConfig';
import type { ResourceId } from '../../data/resourceRegistry';
import { RESOURCE_IDS } from '../../data/resourceRegistry';
import { COUNTRY_GRADES } from '../../data/countryGrades';
import { getBuildingDef } from '../../data/buildingRegistry';
import { computeTerrainOutputMul, meetsTerrainPlacement } from '../terrainOutput';
import { computeRoadNetwork, getSettlementAnchor } from '../roadNetwork';

const HORIZON_DAYS = 720;

function makeStore(): GameStore {
  const ee = new EventEmitter() as unknown as IEventEmitter;
  // 起始资源走构造函数 initialState：people 会同步成农民阶层（构造器 L384 的 B-0 逻辑）。
  // 旧写法 addResource 只加数字不加阶层 → 0 农民 → 农田等劳动建筑永远建不了，
  // 模拟只会「水井流」——这是 harness 偏差，不是游戏平衡信号。
  const store = new GameStore(ee, {
    rngSeed: 20260813,
    resources: { ...BALANCE.startingResources },
  }, {
    policies: POLICIES,
    events: EVENTS,
    decrees: DECREES,
  });
  return store;
}

function affordable(
  resources: Readonly<Partial<Record<ResourceId, number>>>,
  cost: Partial<Record<ResourceId, number>>,
): boolean {
  return Object.entries(cost).every(
    ([rid, v]) => (resources[rid as ResourceId] ?? 0) >= (v as number),
  );
}

interface SimStats {
  finalDay: number;
  finalPopulation: number;
  finalBuildings: number;
  gradeReached: number;
  crisisCount: number;
  hostileNpcActions: number;
  gradeMilestones: { day: number; grade: number }[];
  finalResources: Partial<Record<ResourceId, number>>;
  peakWood: number;
  charcoalKilns: number;
  minResource: number;
  maxResource: number;
  badResource: string[];
  saturatedResources: string[];
  roadCells: number;
  roadStoneSpent: number;
  connectedProducers: number;
  totalProducers: number;
  meanLogisticsFactor: number;
}

export function runSimulation(days: number, opts: { diversify?: boolean; roads?: boolean } = {}): { store: GameStore; stats: SimStats } {
  const store = makeStore();
  const world = store.getWorldMap();
  const bounds = world.getDimensions();
  const tileCount = bounds.width * bounds.height;
  let peakWood = store.getResources().wood ?? 0;
  store.on(STATE_EVENTS.RESOURCES_CHANGED, () => {
    peakWood = Math.max(peakWood, store.getResources().wood ?? 0);
  });
  let hostileNpcActions = 0;
  const gradeMilestones: { day: number; grade: number }[] = [];
  store.on(STATE_EVENTS.NPC_ACTION, (p: unknown) => {
    const kind = (p as { kind?: string }).kind;
    if (kind === 'harass_player' || kind === 'assault_player') hostileNpcActions++;
  });
  store.on(STATE_EVENTS.GRADE_CHANGED, (p: unknown) => {
    const g = p as { to?: number };
    if (g.to !== undefined) gradeMilestones.push({ day: store.getCurrentDay(), grade: g.to });
  });

  // 解锁链国策（出现在建筑 upgradeRequires 里的国策）豁免攒金规则，否则「通市→市集→产金」会死锁
  const unlockPolicies = new Set(BUILDINGS.flatMap((b) => b.upgradeRequires));

  let scanIdx = 0;
  let roadStoneSpent = 0;
  for (let day = 0; day < days; day++) {
    // 1) 事件 / 诉求：确定性决策（选第一项 / 接受诉求）
    if (store.getPendingEventId() !== null) store.resolveEvent(0);
    if (store.getFactionState().activeDemand) store.resolveFactionDemand(true);

    // 2) 国策：每天最多 2 条，先低阶后高阶；攒金冲格——金币支出不得击穿下一国格的金币门槛
    const adopted = store.getAdoptedPolicyIds();
    const res = store.getResources();
    const grade = store.getGrade();
    const goldTarget = COUNTRY_GRADES[Math.min(grade + 1, COUNTRY_GRADES.length - 1)]!.threshold.gold ?? 0;
    const reserveOk = (cost: Partial<Record<ResourceId, number>>): boolean =>
      ((cost.wood ?? 0) <= 0 || (res.wood ?? 0) - (cost.wood ?? 0) >= 20)
      && ((cost.stone ?? 0) <= 0 || (res.stone ?? 0) - (cost.stone ?? 0) >= 15);
    const policyCandidates = store.getPolicies()
      .filter((p) => !adopted.has(p.id) && store.isPolicyUnlocked(p) && affordable(res, p.cost)
        && (unlockPolicies.has(p.id) || day > 90)
        && reserveOk(p.cost)
        && (unlockPolicies.has(p.id) || (p.cost.gold ?? 0) === 0
          || (res.gold ?? 0) - (p.cost.gold ?? 0) >= goldTarget))
      .sort((a, b) => a.tier - b.tier);
    let adoptedToday = 0;
    for (const p of policyCandidates) {
      if (adoptedToday >= 1) break;
      if (store.adoptPolicy(p.id).ok) adoptedToday++;
    }

    // 3) 朝令：国力雄厚才动手（人口>80 且粮>200 且金>300），每天最多 1 条——早期乱下政令是死局主因
    if ((store.getResources().people ?? 0) > 80
      && (store.getResources().grain ?? 0) > 200
      && (store.getResources().gold ?? 0) > 300) {
      for (const d of DECREES) {
        if ((d.stages[0]!.cost.gold ?? 0) > 0
          && (store.getResources().gold ?? 0) - (d.stages[0]!.cost.gold ?? 0) < goldTarget) continue;
        if (store.adoptDecree(d.id).ok) break;
      }
    }

    // 4) 建筑：每天最多 2 栋，先低阶后高阶；再走一次升级链（纪元式：水井→市集、民居→宫室）
    const signatureIds = new Set(['bld_market', 'bld_ancestor_shrine', 'bld_palace']);
    // 均衡策略：同种建筑最多 3 栋（逼玩家多样化，不再无限堆农田），
    // 且「下一国格缺哪种资源 → 优先建产它的建筑」——修复贪心玩家 720 天不产布、卡国格 1 的模拟偏差。
    const counts = new Map<string, number>();
    for (const b of store.getBuildings()) counts.set(b.defId, (counts.get(b.defId) ?? 0) + 1);
    const shortfallRes = new Set<string>();
    if (opts.diversify) {
      const nextDef = COUNTRY_GRADES[Math.min(grade + 1, COUNTRY_GRADES.length - 1)]!;
      const resNow = store.getResources();
      // 粮食安全优先：粮储低于警戒线时农田最优先（合理玩家不会让自己饿死）
      if ((resNow.grain ?? 0) < 120) shortfallRes.add('grain');
      if (nextDef.threshold.cloth !== undefined && (resNow.cloth ?? 0) < nextDef.threshold.cloth) shortfallRes.add('cloth');
      if (nextDef.threshold.rite !== undefined && (resNow.rite ?? 0) < nextDef.threshold.rite) shortfallRes.add('rite');
      if (nextDef.threshold.bronze !== undefined && (resNow.bronze ?? 0) < nextDef.threshold.bronze) shortfallRes.add('bronze');
    }
    // 均衡策略栋数上限：农田 8 / 民居 6 / 其余 3。
    // 农田无上限时会把全部劳力吸走（37 栋里农田占大头 → 0 闲民 → 桑园 4 人永远建不起来）；
    // 合理玩家按需种田，留出劳力给布/铜/礼生产链。
    const capOf = (id: string): number => {
      if (id === 'bld_farm') return 8;
      if (id === 'bld_house') return 6;
      return 3;
    };
    // 贪心基线给 40 栋总预算（合理玩家不会无限盖房；也防无上限狂盖把模拟拖慢）。
    // 均衡策略无总预算，靠栋数上限自然收敛。
    const GREEDY_TOTAL_CAP = 40;
    // 库中留足营造用木后，若每日结余够养一座炭窑，优先烧炭。
    const kiln = getBuildingDef('bld_charcoal_kiln')!;
    const woodRate = store.getDailyRates().wood;
    const kilnWood = kiln.consumes!.wood!;
    const useSurplusWood = (res.wood ?? 0) >= 200 && (woodRate?.net ?? 0) >= kilnWood;
    // 按当前木材净产量为加工预留位置，计入同一份 40 栋预算。
    const kilnSites = Math.ceil(Math.max(0, woodRate?.net ?? 0) / kilnWood);
    const buildingCandidates = BUILDINGS
      .filter((b) => store.isBuildingUnlocked(b) && affordable(store.getResources(), b.cost))
      .filter((b) => b.id !== kiln.id || useSurplusWood)
      .filter((b) => !opts.diversify || (counts.get(b.id) ?? 0) < capOf(b.id) || (useSurplusWood && b.id === kiln.id))
      .sort((a, b) => {
        if (useSurplusWood && (a.id === kiln.id || b.id === kiln.id)) return Number(b.id === kiln.id) - Number(a.id === kiln.id);
        const pa = signatureIds.has(a.id) ? 0 : (opts.diversify && a.output.some(o => shortfallRes.has(o.resource)) ? 1 : 2);
        const pb = signatureIds.has(b.id) ? 0 : (opts.diversify && b.output.some(o => shortfallRes.has(o.resource)) ? 1 : 2);
        if (pa !== pb) return pa - pb;
        return a.tier - b.tier;
      });
    let placed = 0;
    for (const def of buildingCandidates) {
      if (placed >= 2 || (!opts.diversify && store.getBuildings().length >= GREEDY_TOTAL_CAP)) break;
      if (!opts.diversify && def.id !== kiln.id && store.getBuildings().length >= GREEDY_TOTAL_CAP - kilnSites) continue;
      if (!store.hasLaborForPlacement(def.cost.people ?? 0)) continue;
      let hit = false;
      let broke = false;
      const sites = [];
      for (let k = 0; k < 60; k++) {
        const idx = (scanIdx + k) % tileCount;
        const x = idx % bounds.width;
        const y = Math.floor(idx / bounds.width);
        if (world.isBuildable(x, y, def.size.width, def.size.height) && meetsTerrainPlacement(def, x, y, world)) {
          sites.push({ x, y, idx, mul: computeTerrainOutputMul(def, x, y, world) });
        }
      }
      for (const { x, y, idx } of sites.sort((a, b) => b.mul - a.mul)) {
        const r = store.placeBuilding(def, x, y, bounds);
        if (r.ok) {
          placed++;
          scanIdx = (idx + 1) % tileCount;
          hit = true;
          break;
        }
        if (r.reason === 'insufficient_resources' || r.reason === 'insufficient_labor') { broke = true; break; }
      }
      // 修复摆放死锁：60 格窗口全被 overlap/出界堵死时，扫描指针跳过这片死区——
      // 否则 scanIdx 永不前进、后续大建筑（祖庙 3×3）永远放不下，模拟永久冻结。
      if (!hit && !broke) scanIdx = (scanIdx + 60) % tileCount;
    }
    // 每天最多 1 次升级，且只走标志成就链（水井→市集 / 民居→宫室 等），不随意烧资源
    let upgraded = false;
    for (const inst of store.getBuildings()) {
      if (upgraded) break;
      if (inst.status !== 'working') continue;
      const def = getBuildingDef(inst.defId);
      // c1012-01 案a 数组化随动：旧标量归一（迁移例同款读法）
      if (!def) continue;
      const rawTo = def.upgradesTo;
      const firstTo = rawTo == null ? undefined : Array.isArray(rawTo) ? rawTo[0] : rawTo;
      if (!firstTo) continue;
      const target = getBuildingDef(firstTo);
      if (!target) continue;
      if (!signatureIds.has(target.id)) continue;
      if (!affordable(store.getResources(), def.upgradeCost ?? {})) continue;
      if (store.upgradeBuilding(inst.position.x, inst.position.y).ok) upgraded = true;
    }

    // 5) 通商：每 30 天一次，且不击穿下一国格的金币门槛（通商是投资，不能把国库抽干）
    if (day % 30 === 0) {
      const r = store.getResources();
      if ((r.gold ?? 0) - 50 >= goldTarget && (r.cloth ?? 0) >= 2) store.tradeWithNpc('npc_qi');
    }

    if (opts.roads && day % 30 === 0) roadStoneSpent += connectSettlement(store);
    store.tickDay();
  }

  const state = store.getState();
  let minResource = Number.POSITIVE_INFINITY;
  let maxResource = Number.NEGATIVE_INFINITY;
  const badResource: string[] = [];
  const saturatedResources: string[] = [];
  const logistics = computeRoadNetwork(state.worldMap, state.buildings, state.mode === 'story');
  const producers = state.buildings.map((b, i) => ({ b, row: logistics.buildings[i]! }))
    .filter(({ b }) => b.status === 'working' && (getBuildingDef(b.defId)?.output.length ?? 0) > 0);
  for (const id of RESOURCE_IDS) {
    const v = state.resources[id] ?? 0;
    if (!Number.isFinite(v) || v < 0 || v > 9999) badResource.push(`${id}=${v}`);
    if (v >= 9999) saturatedResources.push(id);
    if (Number.isFinite(v)) {
      minResource = Math.min(minResource, v);
      maxResource = Math.max(maxResource, v);
    }
  }

  return {
    store,
    stats: {
      finalDay: state.currentDay,
      finalPopulation: state.resources['people'] ?? 0,
      finalBuildings: state.buildings.length,
      gradeReached: state.gradeReached,
      crisisCount: state.crisisCount,
      hostileNpcActions,
      gradeMilestones,
      finalResources: { ...state.resources },
      peakWood,
      charcoalKilns: state.buildings.filter(b => b.defId === 'bld_charcoal_kiln' && b.status === 'working').length,
      minResource,
      maxResource,
      badResource,
      saturatedResources,
      roadCells: (state.worldMap.roads ?? []).filter(r => r > 0).length,
      roadStoneSpent,
      connectedProducers: producers.filter(({ row }) => row.distance !== null).length,
      totalProducers: producers.length,
      meanLogisticsFactor: producers.reduce((sum, { row }) => sum + row.logisticsFactor, 0) / Math.max(1, producers.length),
    },
  };
}

describe('P0-1 无头 8 小时沙盒模拟', () => {
  it('720 日贪心经营：持续推进、资源有界、人口成长、国格可达、外部张力存在', () => {
    const { stats } = runSimulation(HORIZON_DAYS);

    // 诊断输出（校准锚点）
    // eslint-disable-next-line no-console
    console.log('[P0-1]', JSON.stringify(stats, null, 0));

    // 不变量
    expect(stats.finalDay).toBe(HORIZON_DAYS);
    expect(stats.badResource).toEqual([]); // 无 NaN / 越界资源
    expect(stats.maxResource).toBeLessThanOrEqual(9999);
    expect(stats.minResource).toBeGreaterThanOrEqual(0);
    expect(stats.finalPopulation).toBeGreaterThan(20); // 从 20 民成长
    expect(stats.finalBuildings).toBeGreaterThanOrEqual(8); // 邦国有相当城建
    expect(stats.gradeReached).toBeGreaterThanOrEqual(1); // 8h 弧线至少到城邑（贪心策略实测第 33 天）
    expect(stats.hostileNpcActions).toBeGreaterThanOrEqual(1); // 钩子 3：外部张力真实存在
    expect(stats.crisisCount).toBeGreaterThanOrEqual(0);
    expect(stats.gradeMilestones.length).toBeGreaterThanOrEqual(1);
    expect(stats.peakWood).toBeLessThan(9999);
  }, 120000);

  it('720 日均衡经营（产布策略）：国格阶梯至少爬到邦国（第 2 格）——修复贪心卡布的证据', () => {
    const { stats } = runSimulation(HORIZON_DAYS, { diversify: true });

    // 诊断输出（校准锚点）
    // eslint-disable-next-line no-console
    console.log('[P0-1-diversify]', JSON.stringify(stats, null, 0));

    // 不变量（与贪心基线同款）
    expect(stats.finalDay).toBe(HORIZON_DAYS);
    expect(stats.badResource).toEqual([]);
    expect(stats.maxResource).toBeLessThanOrEqual(9999);
    expect(stats.minResource).toBeGreaterThanOrEqual(0);
    // 均衡策略的关键证据：会产布 → 越过邦国门槛（布 40 + 祖庙）
    expect(stats.finalResources.cloth ?? 0).toBeGreaterThanOrEqual(40);
    expect(stats.gradeReached).toBeGreaterThanOrEqual(2);
    expect(stats.peakWood).toBeLessThan(9999);
    expect(stats.charcoalKilns).toBeGreaterThan(0);
    expect(stats.hostileNpcActions).toBeGreaterThanOrEqual(1);
  }, 120000);
});

/** A road-building player uses real placement and finite stone, preserving a 15-stone reserve.
 * BFS routes around terrain and all building footprints. Road placement can then change
 * subsequent building sites, costs and economic choices: this is a paired strategy trial.
 */
function connectSettlement(store: GameStore): number {
  const world = store.getWorldMap().toRaw();
  const { width, height } = world;
  const buildings = store.getBuildings();
  const blocked = new Set<number>();
  for (const b of buildings) {
    const def = getBuildingDef(b.defId);
    if (!def) continue;
    for (let dy = 0; dy < def.size.height; dy++) for (let dx = 0; dx < def.size.width; dx++) {
      blocked.add((b.position.y + dy) * width + b.position.x + dx);
    }
  }
  const passable = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height
    && world.tiles[y * width + x]!.buildable && !blocked.has(y * width + x);
  const edges = (b: (typeof buildings)[number]): number[] => {
    const d = getBuildingDef(b.defId)!;
    const out: number[] = [];
    for (let y = b.position.y - 1; y <= b.position.y + d.size.height; y++) {
      for (let x = b.position.x - 1; x <= b.position.x + d.size.width; x++) {
        const onX = x >= b.position.x && x < b.position.x + d.size.width;
        const onY = y >= b.position.y && y < b.position.y + d.size.height;
        if (onX !== onY && passable(x, y)) out.push(y * width + x);
      }
    }
    return out;
  };
  const hubs = buildings.filter(b => b.status === 'working' && ['bld_granary', 'bld_market', 'bld_palace'].includes(b.defId));
  const anchor = getSettlementAnchor(world);
  const sources = hubs.length ? hubs.flatMap(edges) : [anchor.y * width + anchor.x];
  const previous = new Int32Array(width * height).fill(-1);
  const queue: number[] = [];
  for (const i of sources) if (passable(i % width, Math.floor(i / width))) { previous[i] = i; queue.push(i); }
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head]!, x = i % width, y = Math.floor(i / width);
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const nx = x + dx!, ny = y + dy!, next = ny * width + nx;
      if (passable(nx, ny) && previous[next] === -1) { previous[next] = i; queue.push(next); }
    }
  }
  const depth = new Int32Array(width * height);
  for (const i of queue) if (previous[i] !== i) depth[i] = depth[previous[i]!]! + 1;
  let stoneSpent = 0;
  for (const b of buildings.filter(b => b.status === 'working')) {
    const end = edges(b).filter(i => previous[i] !== -1).sort((a, c) => depth[a]! - depth[c]!)[0];
    if (end === undefined) continue;
    const cells: { x: number; y: number }[] = [];
    let current = end;
    while (true) {
      cells.push({ x: current % width, y: Math.floor(current / width) });
      if (previous[current] === current) break;
      current = previous[current]!;
    }
    const needed = cells.filter(c => world.roads?.[c.y * width + c.x] !== 2).length * 2;
    const stone = (store.getResources().stone ?? 0) - needed >= 15;
    // Do not downgrade earlier stone segments when extending a dirt path.
    const batch = stone ? cells : cells.filter(c => !world.roads?.[c.y * width + c.x]);
    const placed = store.placeRoadBatch(batch, stone ? 2 : 1);
    if (placed.ok) stoneSpent += placed.stoneCost;
  }
  return stoneSpent;
}

describe('720-day road strategy paired experiment', () => {
  it('reports construction spend, network coverage and economic outcomes using real road placement', () => {
    const baseline = runSimulation(HORIZON_DAYS, { diversify: true }).stats;
    const roads = runSimulation(HORIZON_DAYS, { diversify: true, roads: true }).stats;
    process.stdout.write('[720-road-pair] ' + JSON.stringify({ baseline, roads, delta: {
      population: roads.finalPopulation - baseline.finalPopulation,
      grain: (roads.finalResources.grain ?? 0) - (baseline.finalResources.grain ?? 0),
      stone: (roads.finalResources.stone ?? 0) - (baseline.finalResources.stone ?? 0),
      grade: roads.gradeReached - baseline.gradeReached,
    } }) + '\n');
    expect(baseline.roadCells).toBe(0);
    expect(baseline.meanLogisticsFactor).toBe(1);
    expect(roads.finalDay).toBe(HORIZON_DAYS);
    expect(roads.badResource).toEqual([]);
    expect(roads.roadCells).toBeGreaterThan(0);
    expect(roads.roadStoneSpent).toBeGreaterThan(0);
    expect(roads.connectedProducers).toBeGreaterThan(0);
    expect(roads.meanLogisticsFactor).toBeGreaterThanOrEqual(.65);
    expect(roads.meanLogisticsFactor).toBeLessThanOrEqual(1);
  }, 120000);
});
