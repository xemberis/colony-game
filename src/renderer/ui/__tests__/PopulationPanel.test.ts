// c918-19：PopulationPanel 阶层行/缺口文案/undefined 容错钉桩。
// store 用真实 GameStore；scene 全 fake（同 PolicyTreePanel 模式）。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore, STATE_EVENTS } from '../../state/gameStore';
import type { IEventEmitter } from '../../state/gameStore';
import type { WorldMap } from '../../data/mapSchema';

function makeFakeScene() {
  return {
    scale: { width: 1366, height: 800 },
    add: {
      container: vi.fn(() => ({ setScrollFactor: vi.fn().mockReturnThis(), setDepth: vi.fn().mockReturnThis(), setVisible: vi.fn().mockReturnThis(), add: vi.fn(), destroy: vi.fn() })),
      graphics: vi.fn(() => {
        const g: Record<string, unknown> = {};
        const methods = ['clear', 'fillStyle', 'lineStyle', 'fillRect', 'strokeRect', 'fillCircle', 'strokeCircle',
          'beginPath', 'moveTo', 'lineTo', 'strokePath', 'closePath', 'fillPath', 'fillRoundedRect',
          'strokeRoundedRect', 'generateTexture', 'setPosition', 'setVisible', 'destroy'];
        for (const name of methods) g[name] = vi.fn().mockReturnThis();
        return g;
      }),
      text: vi.fn(() => makeFakeText()),
      zone: vi.fn(() => makeFakeZone()),
    },
    input: { on: vi.fn(), off: vi.fn() },
    registry: { get: vi.fn(), set: vi.fn() },
  };
}

function allPlainMap(): WorldMap {
  const tiles = [];
  for (let i = 0; i < 16 * 16; i++) tiles.push({ terrain: 'plain' as const, buildable: true });
  return { width: 16, height: 16, tiles, resourceNodes: [], seed: 0 };
}

function makeStore(): GameStore {
  const ee = new EventEmitter() as unknown as IEventEmitter;
  return new GameStore(ee, { worldMap: allPlainMap() }, { policies: [], decrees: [] });
}

import { PopulationPanel } from '../PopulationPanel';
import { COLORS_HEX } from '../palette';
import { makeFakeGraphics, makeFakeText, makeFakeZone } from './fakeScene';

describe('PopulationPanel', () => {
  let scene: ReturnType<typeof makeFakeScene>;
  let store: GameStore;
  let panel: PopulationPanel;

  beforeEach(() => {
    scene = makeFakeScene();
    store = makeStore();
    panel = new PopulationPanel(scene as never, store);
  });

  it('open 后各阶层行渲染含名称与数量（初始无 undefined/NaN 字样）', () => {
    panel.open();
    const texts = (scene.add.text as ReturnType<typeof vi.fn>).mock.results
      .map(r => r.value?.text ?? '');
    const all = texts.join('\n');
    expect(all).not.toMatch(/undefined|NaN/);
  });

  it('居民少于岗位时，区分总口、岗位需求与实际缺工', () => {
    const status = store.getPopulationStatus();
    vi.spyOn(store, 'getPopulationStatus').mockReturnValue({
      ...status, total: 5, idle: 0, laborGap: 3, classes: { ...status.classes, farmer: 5 },
      occupation: { ...status.occupation, farmer: 8 },
    });
    panel.open();
    const texts = (scene.add.text as ReturnType<typeof vi.fn>).mock.results.map(r => r.value.text).join('\n');
    expect(texts).toContain('全国总口 5 人　用工缺 3 人');
    expect(texts).toContain('岗位 8 · 缺工 3');
    expect(texts).not.toContain('耕作 8');
  });

  it('getClassNeedsGaps 缺口文案进阶层行（缺：安居·市集）', () => {
    vi.spyOn(store, 'getClassNeedsGaps').mockImplementation(() => {
      const record: Record<string, string[]> = { worker: ['安居', '市集'] };
      return new Proxy(record, {
        get: (target, prop) => (prop in target ? target[prop as string] : []),
      }) as Record<string, string[]>;
    });
    panel.open();
    const texts = (scene.add.text as ReturnType<typeof vi.fn>).mock.results
      .map(r => r.value?.text ?? '');
    expect(texts.some(t => t.includes('缺：安居·市集'))).toBe(true);
  });

  it('undefined 容错：某阶层键缺失时按 0 计而非 NaN', () => {
    const summary = store.getPopulationStatus() as unknown as {
      classes: Record<string, number | undefined>;
    };
    // 删掉一个阶层键模拟脏数据，行渲染仍不出现 undefined/NaN
    const firstKey = Object.keys(summary.classes)[0] as string;
    delete summary.classes[firstKey];
    panel.open();
    const texts = (scene.add.text as ReturnType<typeof vi.fn>).mock.results
      .map(r => r.value?.text ?? '');
    expect(texts.join('\n')).not.toMatch(/undefined|NaN/);
    void firstKey;
  });

  it('destroy 解绑 RESOURCES_CHANGED/DAY_TICK/STATE_REPLACED', () => {
    const offSpy = vi.spyOn(store, 'off');
    panel.destroy();
    const events = offSpy.mock.calls.map(c => c[0]);
    expect(events).toContain(STATE_EVENTS.RESOURCES_CHANGED);
    expect(events).toContain(STATE_EVENTS.DAY_TICK);
    expect(events).toContain(STATE_EVENTS.STATE_REPLACED);
  });

  it('超出居所容量时展示回落与缺口，日内连发的事件只重算一次', async () => {
    const status = store.getPopulationStatus();
    vi.spyOn(store, 'getPopulationStatus').mockReturnValue({
      ...status, total: 50, idle: 8, cap: 40, reason: 'overflow', dailyRaw: -2, grainDays: 0.6,
    });
    const gaps = vi.spyOn(store, 'getClassNeedsGaps');
    panel.open();
    const text = scene.add.text.mock.results.map(r => r.value.text).join('\n');
    expect(text).toContain('闲置 8 人');
    expect(text).toContain('约 -2 口');
    expect(text).toContain('尚缺 10 人居室');
    expect(text).toContain('王都粮储不足一日');
    expect(gaps).toHaveBeenCalledOnce();
    store.emit(STATE_EVENTS.DAY_TICK, 1);
    store.addResource('grain', 5);
    store.emit(STATE_EVENTS.DAY_TICK, 2);
    await Promise.resolve();
    expect(gaps).toHaveBeenCalledTimes(2);
    store.emit(STATE_EVENTS.DAY_TICK, 3);
    panel.destroy();
    await Promise.resolve();
    expect(gaps).toHaveBeenCalledTimes(2);
  });

  it('一键晋升只在有达标住宅时执行，完成后刷新数量和颜色', async () => {
    const eligibility = vi.spyOn(store, 'getHousingUpgradeSummary').mockReturnValue({
      eligible: 0, candidates: 1, missing: [{ reason: 'market', count: 1 }],
    });
    const upgrade = vi.spyOn(store, 'upgradeAllEligibleHousing').mockImplementation(() => {
      eligibility.mockReturnValue({ eligible: 0, candidates: 0, missing: [] });
      return { upgraded: 1, skipped: 0 };
    });
    panel.open();
    const label = scene.add.text.mock.results.map(r => r.value).find(t => t.text === '× 暂不可晋升')!;
    expect(scene.add.text.mock.results.some(r => r.value.text.includes('市集未及 1 栋'))).toBe(true);
    const button = scene.add.zone.mock.results[1]!.value;
    expect(label.color).toBe(COLORS_HEX.PAPER_DIM);
    button.handlers.pointerdown();
    expect(upgrade).not.toHaveBeenCalled();
    eligibility.mockReturnValue({ eligible: 1, candidates: 1, missing: [] });
    store.emit(STATE_EVENTS.ROAD_CHANGED, { changed: 1, stoneCost: 0 });
    await Promise.resolve();
    expect(label.text).toContain('（1）');
    expect(label.color).toBe(COLORS_HEX.GOLD);
    button.handlers.pointerdown();
    expect(upgrade).toHaveBeenCalledOnce();
    expect(label.text).toBe('× 暂不可晋升');
    expect(label.color).toBe(COLORS_HEX.PAPER_DIM);
  });

  it('缺粮宽限、即将减员、加重和恢复均有独立提示，人口下限只提示民心', () => {
    const status = store.getPopulationStatus();
    const current = vi.spyOn(store, 'getPopulationStatus');
    const warning = (days: number, total = 24) => {
      current.mockReturnValue({ ...status, reason: 'starve', total, grainDays: 0, grainCharge: 20,
        shortageDays: days, classes: { ...status.classes, farmer: total } });
      if (panel.isVisible()) store.emit(STATE_EVENTS.STATE_REPLACED, undefined);
      else panel.open();
      return scene.add.text.mock.results.map(r => r.value.text).join('\n');
    };
    expect(warning(0)).toContain('王都空仓');
    expect(warning(1)).toContain('再缺 4 日');
    expect(warning(4)).toContain('约流散 1 人');
    expect(warning(14, 80)).toContain('约流散 4 人、民心 -3');
    expect(warning(15, 5)).toContain('明日若仍缺粮，民心 -3');
    current.mockReturnValue({ ...status, reason: 'idle', shortageDays: 0 });
    store.emit(STATE_EVENTS.STATE_REPLACED, undefined);
    expect(scene.add.text.mock.results.map(r => r.value.text).join('')).not.toContain('连续缺粮');
  });

  it('分邑存粮可预览调粮，库存变化和重复点击不会误开', async () => {
    panel.destroy();
    const open = vi.fn();
    const source = vi.spyOn(store, 'getCapitalGrainSupply');
    panel = new PopulationPanel(scene as never, store, undefined, open);
    panel.open();
    const button = scene.add.text.mock.results.at(-1)!.value;
    expect(button.setVisible).toHaveBeenLastCalledWith(false);
    source.mockReturnValue({ id: 'mining_town', name: '山野矿邑', available: 93, amount: 40, existing: 0, paused: 0, incoming: 0, ration: 12 });
    store.emit(STATE_EVENTS.TRADE_ROUTE_CHANGED, { id: 'route-1', name: '运粮' });
    await Promise.resolve();
    expect(button.text).toContain('山野矿邑粮 93');
    source.mockReturnValueOnce(null);
    button.handlers.pointerdown();
    button.handlers.pointerup();
    button.handlers.pointerdown();
    button.handlers.pointerout();
    button.handlers.pointerup();
    expect(open).not.toHaveBeenCalled();
    button.handlers.pointerdown();
    expect(open).not.toHaveBeenCalled();
    button.handlers.pointerup();
    button.handlers.pointerdown();
    button.handlers.pointerup();
    expect(open).toHaveBeenCalledOnce();
    expect(panel.isVisible()).toBe(false);
  });

  it('王都可从人口页直达试算，分邑与已关闭面板不触发', () => {
    const openPlan = vi.fn();
    panel.destroy();
    panel = new PopulationPanel(scene as never, store, openPlan);
    const zone = scene.add.zone.mock.results.at(-1)!.value;
    const place = vi.spyOn(store, 'getActiveSettlementId').mockReturnValue('mining_town');
    panel.open();
    zone.handlers.pointerdown();
    expect(openPlan).not.toHaveBeenCalled();
    expect(zone.setVisible).toHaveBeenLastCalledWith(false);
    place.mockReturnValue('capital');
    store.emit(STATE_EVENTS.STATE_REPLACED, undefined);
    expect(zone.setVisible).toHaveBeenLastCalledWith(true);
    zone.handlers.pointerdown();
    zone.handlers.pointerdown();
    expect(openPlan).toHaveBeenCalledOnce();
    expect(panel.isVisible()).toBe(false);
  });

  it('阶层转职按钮：缺前置建筑时提示所需建筑，满足条件后点击触发转职并显示在途队列', () => {
    const startSpy = vi.spyOn(store, 'startConversion');
    const s = store.getState();
    store.replaceState({
      ...s,
      resources: { ...s.resources, people: 20 },
      populationClasses: { farmer: 20, worker: 0, soldier: 0, scholar: 0 },
    });
    panel.open();
    const btns = (panel as unknown as {
      conversionButtons: { def: { to: string }; button: { text: string; handlers: Record<string, () => void> } }[];
      conversionText: { text: string };
    });
    const soldierBtn = btns.conversionButtons.find(b => b.def.to === 'soldier')!.button;
    expect(soldierBtn.text).toBe('需兵营');
    soldierBtn.handlers.pointerdown!();
    soldierBtn.handlers.pointerup!();
    expect(startSpy).not.toHaveBeenCalled();

    // 建好兵营后可募兵
    const s2 = structuredClone(store.getState());
    s2.buildings.push({ defId: 'bld_barracks', position: { x: 2, y: 2 }, status: 'working', tier: 2, constructionProgress: 100, modifiers: [] });
    s2.settlements[0]!.buildings = s2.buildings;
    store.replaceState(s2);
    expect(soldierBtn.text).toBe('募兵 +1');
    soldierBtn.handlers.pointerdown!();
    soldierBtn.handlers.pointerup!();
    expect(startSpy).toHaveBeenCalledWith('farmer', 'soldier', 1);
    expect(btns.conversionText.text).toContain('转职在途');
    expect(btns.conversionText.text).toContain('农→兵 1人');
  });
});
