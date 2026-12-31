import { COLORS_HEX } from '../palette';
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore, STATE_EVENTS } from '../../state/gameStore';
import type { IEventEmitter } from '../../state/gameStore';
import { POLICIES, EVENTS, DECREES } from '../../data';
import { ProductionPanel } from '../ProductionPanel';
import { GradePanel } from '../GradePanel';
import { CRISIS_RECOVER_DAYS } from '../../state/crisis';
import { MAX_CALENDAR_DAY } from '../../state/calendar';
import { getBuildingDef } from '../../data/buildingRegistry';
import { makeFakeContainer, makeFakeGraphics, makeFakeText, makeFakeZone } from './fakeScene';

type FakeZone = ReturnType<typeof makeFakeZone>;

/**
 * P1 信息可视化面板（供需速率 / 升格目标）纯逻辑测试。Phaser 全 mock。
 * 验证：供需面板的净亏点名与配色 / 名望特行 / 升格面板的逐项 ✓✗ 与页脚引导。
 */

// c923-02（批五）：本地 makeFakeText/makeFakeGraphics 副本收编进共享 fakeScene。
// 本文件 :106/:109 断言 `t.color === COLORS_HEX.LACQUER_ALERT`，原副本靠自定义 setColor 记色——
// 该能力已并入共享 makeFakeText（fakeScene.ts:37），故配色断言不降级；graphics 方法表为共享件子集。

function makeFakeScene() {
  return {
    scale: { width: 1366, height: 800 },
    add: {
      container: vi.fn(makeFakeContainer),
      graphics: vi.fn(makeFakeGraphics),
      text: vi.fn(makeFakeText),
      zone: vi.fn(makeFakeZone),
    },
    registry: { get: vi.fn(() => undefined), set: vi.fn() },
  };
}

function makeStore(): GameStore {
  const ee = new EventEmitter() as unknown as IEventEmitter;
  return new GameStore(ee, { rngSeed: 20260814 }, { policies: POLICIES, events: EVENTS, decrees: DECREES });
}

describe('ProductionPanel — 供需速率面板', () => {
  it('keeps the production tab and panel open on secondary press', () => {
    const panel = new ProductionPanel(makeFakeScene() as never, makeStore());
    const props = panel as unknown as { tabs: ReturnType<typeof makeFakeText>[]; closeZone: FakeZone };
    const event = { stopPropagation: vi.fn() };
    const right = { button: 2 };
    const left = { button: 0 };
    panel.openOverview();
    props.tabs[1]!.handlers.pointerdown!(right, 0, 0, event);
    expect(panel['view']).toBe('overview');
    props.closeZone.handlers.pointerdown!(right, 0, 0, event);
    expect(panel.isVisible()).toBe(true);
    expect(event.stopPropagation).toHaveBeenCalledTimes(2);
    props.tabs[1]!.handlers.pointerdown!(left, 0, 0, event);
    expect(panel['view']).toBe('chains');
    props.closeZone.handlers.pointerdown!(left, 0, 0, event);
    expect(panel.isVisible()).toBe(false);
    panel.destroy();
  });

  it('uses a shape as well as color for the active production tab', () => {
    const panel = new ProductionPanel(makeFakeScene() as never, makeStore());
    const tabs = panel['tabs'] as unknown as ReturnType<typeof makeFakeText>[];
    const labels = () => tabs.map(tab => tab.text);
    panel.open();
    expect(labels()).toEqual(['▸ 总览', '产链配比', '只看净亏', '备粮试算', '各邑仓储']);
    tabs[1]!.handlers.pointerdown!();
    expect(labels()).toEqual(['总览', '▸ 产链配比', '只看净亏', '备粮试算', '各邑仓储']);
    const before = tabs.map(tab => tab.setText.mock.calls.length);
    panel['refresh']();
    expect(tabs.map(tab => tab.setText.mock.calls.length)).toEqual(before);
    panel.openFarmPlan();
    expect(labels()).toEqual(['总览', '产链配比', '只看净亏', '▸ 备粮试算', '各邑仓储']);
    panel.openWarehouses();
    expect(labels()).toEqual(['总览', '产链配比', '只看净亏', '备粮试算', '▸ 各邑仓储']);
    panel.close();
    panel.open();
    expect(labels()).toEqual(['▸ 总览', '产链配比', '只看净亏', '备粮试算', '各邑仓储']);
    panel.destroy();
  });

  it('分城对照区分全国数值与各邑库存，类型切换不跳图，换档清空旧行与页签', async () => {
    const scene = makeFakeScene();
    const store = new GameStore(new EventEmitter(), {
      grade: 3, gradeReached: 3, resources: { people: 150, grain: 0, influence: 47, wood: 300, gold: 200 },
    });
    store.switchSettlement('mining_town');
    store.getSettlements().find(t => t.id === 'mining_town')!.localStockpile.grain = 5703.75;
    store.getSettlements().find(t => t.id === 'jiangnan_town')!.localStockpile.grain = 9999;
    const snapshots = vi.spyOn(store, 'getState');
    const rates = vi.spyOn(store, 'getDailyRates');
    const panel = new ProductionPanel(scene as never, store);
    panel.openWarehouses();
    const view = panel['warehouses']!;
    const grain = () => view['rows'][0]!.map(t => t.text);
    const click = (text: unknown) => (text as ReturnType<typeof makeFakeText>).handlers.pointerdown!();
    expect(view['national'].text).toBe('全国人口 150　名望 47');
    expect(grain()).toEqual(['0', '5703.75', '9999 满']);
    click(view['buttons'][1]);
    expect(grain()).toEqual(['9999', '4295.25', '0']);
    const mining = store.getSettlements().find(t => t.id === 'mining_town')!;
    mining.localStockpile.grain = 9998.95;
    view.show();
    expect(grain()[1]).toBe('0.05');
    mining.localStockpile.grain = 9998.001;
    view.show();
    expect(grain()[1]).toBe('0.99');
    mining.localStockpile.grain = 5703.75;
    click(view['buttons'][2]);
    const count = scene.add.text.mock.calls.length;
    expect(store.createTradeRoute({ name: '运粮', mode: 'caravan', fromId: 'mining_town', toId: 'jiangnan_town',
      outboundCargo: [{ resource: 'grain', amount: 40 }], returnCargo: [] })).toBe(true);
    await Promise.resolve();
    expect(grain()[2]).toContain('40 / 0');
    expect(view['advice'].text).toContain('江南桑渔邑收粮需再腾出 40 仓位');
    expect(store.toggleTradeRoutePause('route-1')).toBe(true);
    await Promise.resolve();
    expect(grain()[2]).toBe('0 / 40');
    expect(store.getActiveSettlementId()).toBe('mining_town');
    expect(snapshots).not.toHaveBeenCalled();
    expect(rates).not.toHaveBeenCalled();
    expect(scene.add.text.mock.calls.length).toBe(count);
    store.replaceState(structuredClone(makeStore().getState()));
    expect(grain().slice(1)).toEqual(['—', '—']);
    expect(view['mode']).toBe('库存');
    panel.close();
    panel.open();
    expect(panel['view']).toBe('overview');
    expect(view['root'].visible).toBe(false);
    click(panel['tabs'][4]);
    expect(view['root'].visible).toBe(true);
    panel.destroy();
  });

  it('试算提示木料、劳力缺口，换页和关闭后旧按钮失效，选址前重新核算', () => {
    const scene = makeFakeScene();
    const store = new GameStore(new EventEmitter() as unknown as IEventEmitter, {
      resources: { people: 20, grain: 250, wood: 30 },
    });
    const select = vi.fn();
    const panel = new ProductionPanel(scene as never, store, select);
    panel.open();
    const click = (obj: unknown) => {
      const stopPropagation = vi.fn();
      (obj as ReturnType<typeof makeFakeText>).handlers.pointerdown!(null, 0, 0, { stopPropagation });
      expect(stopPropagation).toHaveBeenCalledOnce();
    };
    click(panel['tabs'][3]);
    const view = panel['farmPlan']!;
    const copy = () => view['line'].map(text => text.text).join('\n');
    expect(copy()).toContain('再建 2 块田');
    expect(copy()).toContain('还缺 木 10');
    click(view['decrease']);
    expect(copy()).toContain('再建 1 块田');
    click(view['increase']);
    expect(copy()).toContain('再建 2 块田');
    click(panel['tabs'][0]);
    click(view['build']);
    expect(select).not.toHaveBeenCalled();
    click(panel['tabs'][3]);
    store.addResource('wood', -30);
    click(view['build']);
    expect(select).not.toHaveBeenCalled();
    store.addResource('wood', 40);
    click(view['build']);
    expect(select).toHaveBeenCalledExactlyOnceWith(getBuildingDef('bld_farm'));
    expect(panel.isVisible()).toBe(false);
    expect(store.getResources().wood).toBe(40);
    click(view['build']);
    expect(select).toHaveBeenCalledOnce();
    panel.destroy();
  });

  it('按见底时间、同日净耗排序，库存变化重排，补建沿用选址入口', () => {
    const scene = makeFakeScene();
    const store = makeStore();
    const makeRate = (loss: number) => ({ produced: 0, consumed: loss, net: -loss });
    const rates = vi.spyOn(store, 'getDailyRates').mockReturnValue({
      grain: makeRate(10), wood: makeRate(2), stone: makeRate(8), gold: makeRate(3),
    });
    store.addResource('grain', 60);
    store.addResource('wood', 2);
    store.addResource('stone', 4);
    store.addResource('gold', 20);
    const select = vi.fn();
    const panel = new ProductionPanel(scene as never, store, select);
    panel.open();
    const ui = panel as unknown as {
      tabs: ReturnType<typeof makeFakeText>[];
      hintTexts: ReturnType<typeof makeFakeText>[];
      forecastNote: ReturnType<typeof makeFakeText>;
      rowOrder: string[];
      rows: Map<string, { label: ReturnType<typeof makeFakeText>; stock: ReturnType<typeof makeFakeText> }>;
    };
    ui.tabs[2]!.handlers.pointerdown!();
    expect(ui.rowOrder).toEqual(['stone', 'wood', 'grain', 'gold']);
    expect(ui.rows.get('stone')!.stock.text).toBe('4');
    expect(ui.rows.get('cloth')!.label.setVisible).toHaveBeenLastCalledWith(false);
    store.addResource('grain', -60);
    expect(ui.rowOrder).toEqual(['grain', 'stone', 'wood', 'gold']);
    expect(ui.hintTexts[0]!.text).toContain('补粮：农田可建');
    const stopPropagation = vi.fn();
    ui.hintTexts[0]!.handlers.pointerdown!(null, 0, 0, { stopPropagation });
    expect(select).toHaveBeenCalledWith(getBuildingDef('bld_farm'));
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(panel.isVisible()).toBe(false);
    rates.mockReturnValue({});
    panel.open();
    expect(ui.rowOrder).toEqual([]);
    expect(ui.forecastNote.text).toContain('暂无净亏');
    ui.hintTexts[0]!.handlers.pointerdown!();
    expect(select).toHaveBeenCalledOnce();
    ui.tabs[0]!.handlers.pointerdown!();
    expect(ui.rowOrder).toHaveLength(12);
    panel.destroy();
  });

  it('分邑按本地条件显示民足和名望，日内只展示最终库存，关闭后取消待刷任务', async () => {
    const scene = makeFakeScene();
    const store = makeStore();
    vi.spyOn(store, 'getActiveSettlementId').mockReturnValue('mining_town');
    vi.spyOn(store, 'getPopulationClasses').mockReturnValue({ farmer: 1, worker: 0, scholar: 0, soldier: 0 });
    const rates = vi.spyOn(store, 'getDailyRates');
    const panel = new ProductionPanel(scene as never, store);
    panel.open();
    const ui = panel as unknown as {
      fulfillmentText: ReturnType<typeof makeFakeText>;
      rows: Map<string, { produced: ReturnType<typeof makeFakeText>; stock: ReturnType<typeof makeFakeText> }>;
    };
    expect(ui.rows.get('influence')!.produced.text).toBe('+0');
    expect(ui.fulfillmentText.text).toContain('50%');
    expect(ui.fulfillmentText.text).not.toContain('工缺');
    store.emit(STATE_EVENTS.DAY_TICK, 1);
    store.addResource('grain', 5);
    store.addResource('grain', 2);
    store.emit(STATE_EVENTS.ROAD_CHANGED, { changed: 1, stoneCost: 0 });
    await Promise.resolve();
    expect(rates).toHaveBeenCalledTimes(2);
    expect(ui.rows.get('grain')!.stock.text).toBe('7');
    expect(ui.fulfillmentText.text).toContain('75%');
    store.emit(STATE_EVENTS.DAY_TICK, 2);
    panel.close();
    await Promise.resolve();
    expect(rates).toHaveBeenCalledTimes(2);
    panel.destroy();
  });

  it('初始无建筑：全部行归零、页脚报安稳', () => {
    const scene = makeFakeScene();
    const store = makeStore();
    const panel = new ProductionPanel(scene as never, store);
    panel.open();
    const texts = (scene.add.text as unknown as ReturnType<typeof vi.fn>).mock.results.map(r => r.value);
    const grain = texts.find((t: { text: string }) => t.text === '粮');
    expect(grain).toBeDefined();
    // 名望行：国格 0 → 日产 1
    const influenceRow = texts.find((t: { text: string }) => t.text === '1' && panel.isVisible());
    expect(influenceRow).toBeDefined();
    const footer = texts.find((t: { text: string }) => t.text.includes('诸资源出入相抵'));
    expect(footer).toBeDefined();
    // P1-4 民足行：空国（无人口）→ 十成力，不给开局惩罚
    const fuf = texts.find((t: { text: string }) => t.text.startsWith('民足：十成力'));
    expect(fuf).toBeDefined();
    panel.destroy();
  });

  it('粮耗 mod → 粮行净亏标红、页脚点名缺粮', () => {
    const scene = makeFakeScene();
    const store = makeStore();
    store.addModifier({
      id: 't_grain_hunger', name: 't', category: 'economy', stackable: true,
      effects: [{ target: 'country_grain_consumption', op: 'add', value: 10 }],
      visualBadge: null, remainingDays: -1, description: '', descPlain: '',
    });
    const panel = new ProductionPanel(scene as never, store);
    panel.open();
    const texts = (scene.add.text as unknown as ReturnType<typeof vi.fn>).mock.results.map(r => r.value);
    // 粮行 net = -10，应为红色文本 '-10'
    const netMinus10 = texts.find((t: { text: string; color?: string }) => t.text === '-10' && t.color === COLORS_HEX.LACQUER_ALERT);
    expect(netMinus10).toBeDefined();
    const footer = texts.find((t: { text: string; color?: string }) =>
      t.text.includes('眼下入不敷出：粮') && t.color === COLORS_HEX.LACQUER_ALERT);
    expect(footer).toBeDefined();
    // 补阙因果链：缺粮 → 点出可建的产粮建筑
    const hint = texts.find((t: { text: string }) => t.text.startsWith('补粮：') && t.text.includes('农田可建'));
    expect(hint).toBeDefined();
    panel.destroy();
  });

  it('projects stockout from live net loss, and updates as stock changes', () => {
    const scene = makeFakeScene();
    const store = makeStore();
    store.addResource('grain', 25);
    store.addModifier({
      id: 't_grain_forecast', name: 't', category: 'economy', stackable: true,
      effects: [{ target: 'country_grain_consumption', op: 'add', value: 10 }],
      visualBadge: null, remainingDays: -1, description: '', descPlain: '',
    });
    const panel = new ProductionPanel(scene as never, store);
    panel.toggle();
    const rows = (panel as unknown as { rows: Map<string, { runway: { text: string } }> }).rows;
    expect(rows.get('grain')?.runway?.text).toBe('约 3 日');
    expect(rows.get('wood')?.runway?.text).toBe('—');
    expect(rows.get('influence')?.runway?.text).toBe('—');

    store.addResource('grain', 15);
    expect(rows.get('grain')?.runway?.text).toBe('约 4 日');
    store.addResource('grain', -40);
    expect(rows.get('grain')?.runway?.text).toBe('已见底');
    panel.destroy();
  });

  it('toggle 开关 + destroy 解绑不抛错', () => {
    const scene = makeFakeScene();
    const store = makeStore();
    const panel = new ProductionPanel(scene as never, store);
    expect(panel.isVisible()).toBe(false);
    panel.toggle();
    expect(panel.isVisible()).toBe(true);
    panel.toggle();
    expect(panel.isVisible()).toBe(false);
    panel.destroy();
    // 销毁后再开关不抛错
    panel.toggle();
    expect(panel.isVisible()).toBe(false);
  });
});

describe('GradePanel — 升格目标面板', () => {
  const readGrade = (panel: GradePanel) => panel as unknown as {
    footerText: { text: string };
    itemTexts: Array<{ gap: { text: string }; value: { text: string }; mark: { text: string } }>;
    peopleAction: FakeZone;
    ratesAction: FakeZone;
    overlayZone: FakeZone;
  };

  it('分清人口和住房的缺口，点框内空白不丢进度，跳转只执行一次', () => {
    const store = new GameStore(new EventEmitter() as unknown as IEventEmitter, {
      resources: { people: 20, gold: 40 },
    });
    vi.spyOn(store, 'getHousingCap').mockReturnValue(26);
    const people = vi.fn();
    const rates = vi.fn();
    const panel = new GradePanel(makeFakeScene() as never, store, { people, rates });
    const ui = readGrade(panel);
    panel.open();
    expect(ui.itemTexts.slice(0, 3).map(t => t.gap.text)).toEqual(['还差 10', '还差 40', '需建成运作']);
    expect(ui.footerText.text).toContain('还需容纳 4 人');
    expect(ui.footerText.text).toContain('水井或陶窑');
    ui.overlayZone.handlers.pointerdown!(null, 680, 380);
    expect(panel.isVisible()).toBe(true);
    ui.peopleAction.handlers.pointerdown!();
    ui.peopleAction.handlers.pointerdown!();
    expect(people).toHaveBeenCalledOnce();
    expect(panel.isVisible()).toBe(false);
    panel.open();
    ui.ratesAction.handlers.pointerdown!();
    expect(rates).toHaveBeenCalledOnce();
    panel.open();
    ui.overlayZone.handlers.pointerdown!(null, 65, 340);
    expect(panel.isVisible()).toBe(false);
    panel.destroy();
  });

  it('危机中条件全绿仍需恢复，结算满期时按真实判定晋升', async () => {
    const store = new GameStore(new EventEmitter() as unknown as IEventEmitter, {
      crisisActive: true, crisisRecoverDays: CRISIS_RECOVER_DAYS - 2,
      resources: { people: 35, gold: 100, grain: 500 },
      buildings: [{ defId: 'bld_market', status: 'working', position: { x: 2, y: 2 },
        tier: 1, constructionProgress: 100, modifiers: [] }],
    });
    const panel = new GradePanel(makeFakeScene() as never, store);
    const ui = readGrade(panel);
    panel.open();
    expect(ui.itemTexts.slice(0, 3).every(row => row.mark.text === '✓')).toBe(true);
    expect(ui.footerText.text).toContain('危机恢复还需 2 日');
    store.tickDay();
    await Promise.resolve();
    expect(store.getGrade()).toBe(0);
    expect(ui.footerText.text).toContain('危机恢复还需 1 日');
    store.tickDay();
    await Promise.resolve();
    expect(store.getGrade()).toBe(1);
    expect(store.getGradeProgress().recoveryDaysLeft).toBe(0);
    expect(ui.footerText.text).not.toContain('危机恢复');
    expect(ui.itemTexts[0]!.value.text).toContain('/ 60');
    panel.destroy();
  });

  it('只剩一项结余也可恢复，两项同时耗尽后从头计天，日历上限优先显示', async () => {
    const store = new GameStore(new EventEmitter() as unknown as IEventEmitter, {
      resources: { people: 0, grain: 0, gold: 12 },
      crisisActive: true, crisisRecoverDays: 12, currentDay: MAX_CALENDAR_DAY - 3,
    });
    const panel = new GradePanel(makeFakeScene() as never, store);
    const ui = readGrade(panel);
    panel.open();
    store.tickDay();
    await Promise.resolve();
    expect(store.getGradeProgress().recoveryDaysLeft).toBe(CRISIS_RECOVER_DAYS - 13);
    store.addResource('gold', -12);
    store.tickDay();
    await Promise.resolve();
    expect(ui.footerText.text).toContain(`还需 ${CRISIS_RECOVER_DAYS} 日`);
    store.tickDay();
    await Promise.resolve();
    expect(ui.footerText.text).toContain('日历已到上限');
    panel.destroy();
  });

  it('连续四日结算只读一次最终进度，手动资源变化立即显示，关闭和销毁取消排队刷新', async () => {
    const store = makeStore();
    const panel = new GradePanel(makeFakeScene() as never, store);
    panel.open();
    const reads = vi.spyOn(store, 'getGradeProgress');
    for (let i = 0; i < 4; i++) store.tickDay();
    await Promise.resolve();
    expect(reads).toHaveBeenCalledOnce();
    store.addResource('gold', 5);
    expect(reads).toHaveBeenCalledTimes(2);
    store.tickDay();
    panel.close();
    panel.open();
    await Promise.resolve();
    expect(reads).toHaveBeenCalledTimes(3);
    store.tickDay();
    panel.destroy();
    await Promise.resolve();
    store.addResource('gold', 5);
    expect(reads).toHaveBeenCalledTimes(3);
  });

  it('初始聚落：下一格城邑，人口/钱未达标标 ✗，标志行显示市集名', () => {
    const scene = makeFakeScene();
    const store = makeStore();
    const panel = new GradePanel(scene as never, store);
    panel.open();
    const texts = (scene.add.text as unknown as ReturnType<typeof vi.fn>).mock.results.map(r => r.value);
    const current = texts.find((t: { text: string }) => t.text.includes('当前：聚落'));
    expect(current).toBeDefined();
    const next = texts.find((t: { text: string }) => t.text.includes('下一格 · 城邑'));
    expect(next).toBeDefined();
    const popRow = texts.find((t: { text: string }) => t.text === '0 / 30');
    expect(popRow).toBeDefined();
    const marks = texts.filter((t: { text: string }) => t.text === '✗' || t.text === '✓');
    expect(marks.length).toBeGreaterThanOrEqual(2); // 人口 + 钱 至少两 ✗
    expect(marks.every(m => m.text === '✗')).toBe(true);
    const marketName = getBuildingDef('bld_market')?.name ?? '设市通货';
    const sigRow = texts.find((t: { text: string }) => t.text === marketName);
    expect(sigRow).toBeDefined();
    panel.destroy();
  });

  it('人口与钱达标后：对应行转 ✓、页脚提示唯欠标志', () => {
    const scene = makeFakeScene();
    const store = makeStore();
    const panel = new GradePanel(scene as never, store);
    panel.open();
    store.addResource('people', 35); // 0→35 ≥ 30
    store.addResource('gold', 80);    // 0→80 ≥ 80
    const texts = (scene.add.text as unknown as ReturnType<typeof vi.fn>).mock.results.map(r => r.value);
    const popRow = texts.find((t: { text: string }) => t.text === '35 / 30');
    expect(popRow).toBeDefined();
    const goldRow = texts.find((t: { text: string }) => t.text === '80 / 80');
    expect(goldRow).toBeDefined();
    const checks = texts.filter((t: { text: string }) => t.text === '✓');
    expect(checks.length).toBe(2); // 人口 + 钱 达标
    const footer = texts.find((t: { text: string }) => t.text.includes('唯欠标志一事'));
    expect(footer).toBeDefined();
    panel.destroy();
  });
});

describe('ProductionPanel — 产链配比', () => {
  it('切换页签显示满产日需并通过回调选建，返回总览恢复资源行', () => {
    const scene = makeFakeScene();
    const store = makeStore();
    vi.spyOn(store, 'getBuildings').mockReturnValue([
      { defId: 'bld_charcoal_kiln', status: 'working', tier: 1, position: { x: 1, y: 1 }, constructionProgress: 100, modifiers: [] },
    ]);
    vi.spyOn(store, 'getProductionForecast').mockReturnValue({ buildingDetails: [], deltas: {}, detail: {}, fractionalCarry: {} });
    const select = vi.fn();
    const panel = new ProductionPanel(scene as never, store, select);
    panel.open();
    const internals = panel as unknown as {
      tabs: ReturnType<typeof makeFakeText>[];
      chainTexts: ReturnType<typeof makeFakeText>[];
      chainActions: ReturnType<typeof makeFakeText>[];
      rows: Map<string, { label: ReturnType<typeof makeFakeText> }>;
    };
    internals.tabs[1]!.handlers.pointerdown!();
    expect(internals.chainTexts.some(t => t.text.includes('炭窑 1栋 · 供货0% / 日产配比0%') && t.text.includes('日需12'))).toBe(true);
    const action = internals.chainActions.find(t => t.text.includes('补建伐木场'))!;
    expect(action).toBeDefined();
    action.handlers.pointerdown!({ button: 2 });
    expect(select).not.toHaveBeenCalled();
    expect(panel.isVisible()).toBe(true);
    action.handlers.pointerdown!();
    expect(select).toHaveBeenCalledWith(getBuildingDef('bld_woodcutter'));
    expect(panel.isVisible()).toBe(false);
    panel.open();
    internals.tabs[0]!.handlers.pointerdown!();
    expect(internals.rows.get('wood')!.label.setVisible).toHaveBeenLastCalledWith(true);
    panel.destroy();
  });
});

it('产链页签与补建阻止事件穿透，多投入优先可选的已解锁产家', () => {
  const scene = makeFakeScene();
  const store = makeStore();
  vi.spyOn(store, 'getBuildings').mockReturnValue([
    { defId: 'bld_ancestor_shrine', status: 'working', tier: 2, position: { x: 1, y: 1 }, constructionProgress: 100, modifiers: [] },
  ]);
  vi.spyOn(store, 'getProductionForecast').mockReturnValue({ buildingDetails: [{ buildingIndex: 0, logisticsFactor: 1, roadStatus: 'unrestricted' as const, inputSupplyRatio: 1, shortageResource: null, limitingResource: null, actualOutput: { rite: 2 }, actualConsumption: { bronze: 1, gold: 1 } }], deltas: {}, detail: {}, fractionalCarry: {} });
  vi.spyOn(store, 'getBuildingUnlockInfo').mockImplementation(def => ({ state: def.output.some(o => o.resource === 'bronze') ? 'grade_locked' : 'buildable', reason: '' }));
  const select = vi.fn();
  const panel = new ProductionPanel(scene as never, store, select);
  panel.open();
  const ui = panel as unknown as { tabs: ReturnType<typeof makeFakeText>[]; chainTexts: ReturnType<typeof makeFakeText>[]; chainActions: ReturnType<typeof makeFakeText>[] };
  const event = { stopPropagation: vi.fn() };
  ui.tabs[1]!.handlers.pointerdown!(undefined, 0, 0, event);
  expect(event.stopPropagation).toHaveBeenCalledOnce();
  expect(ui.chainTexts.some(t => t.text.includes('祖庙 1栋 · 供货100% / 日产配比0%'))).toBe(true);
  const action = ui.chainActions.find(t => t.text.includes('选建') && t.text.includes('补建'))!;
  expect(action).toBeDefined();
  action.handlers.pointerdown!(undefined, 0, 0, event);
  expect(event.stopPropagation).toHaveBeenCalledTimes(2);
  expect(select).toHaveBeenCalledOnce();
  expect(select.mock.calls[0]![0].output.some((o: { resource: string }) => o.resource === 'gold')).toBe(true);
  panel.destroy();
});

it('skips redundant text updates on unchanged state for ProductionPanel and GradePanel, updates on change', () => {
  const store = makeStore();
  const prod = new ProductionPanel(makeFakeScene() as never, store);
  prod.open();
  const grainStock = (prod as unknown as { rows: Map<string, { stock: ReturnType<typeof makeFakeText> }> }).rows.get('grain')!.stock;
  const prodCalls = grainStock.setText.mock.calls.length;
  (prod as unknown as { refresh(): void }).refresh();
  expect(grainStock.setText.mock.calls.length).toBe(prodCalls);
  store.addResource('grain', 15);
  (prod as unknown as { refresh(): void }).refresh();
  expect(grainStock.setText.mock.calls.length).toBeGreaterThan(prodCalls);
  prod.destroy();

  const grade = new GradePanel(makeFakeScene() as never, store);
  grade.open();
  const curText = (grade as unknown as { currentText: ReturnType<typeof makeFakeText> }).currentText;
  const gradeCalls = curText.setText.mock.calls.length;
  (grade as unknown as { refresh(): void }).refresh();
  expect(curText.setText.mock.calls.length).toBe(gradeCalls);
  store.addResource('gold', 50);
  (grade as unknown as { refresh(): void }).refresh();
  expect(curText.setText.mock.calls.length).toBeGreaterThan(gradeCalls);
  grade.destroy();
});
