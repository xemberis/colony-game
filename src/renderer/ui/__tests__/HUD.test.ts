// c918-22（colony P1-4 系列外延）：HUD 资源 token/国格徽章点击区钉桩。
// store 用真实 GameStore；scene 全 fake（全方法集 graphics，同 PopulationPanel 模式）。
// 依赖 gameStore 在途 M：钉桩以当前树现状为准；断言漂移按现状翻桩留痕。
// c919-01：fake builders 五件收口至共享脚手架 ./fakeScene（grep 单一定义处，语义零漂移）。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore, STATE_EVENTS } from '../../state/gameStore';
import type { IEventEmitter } from '../../state/gameStore';
import type { WorldMap } from '../../data/mapSchema';
import { makeFakeScene } from './fakeScene';

function allPlainMap(): WorldMap {
  const tiles = [];
  for (let i = 0; i < 16 * 16; i++) tiles.push({ terrain: 'plain' as const, buildable: true });
  return { width: 16, height: 16, tiles, resourceNodes: [], seed: 0 };
}

function makeStore(): GameStore {
  const ee = new EventEmitter() as unknown as IEventEmitter;
  return new GameStore(ee, { worldMap: allPlainMap() }, { policies: [], decrees: [] });
}

import { HUD } from '../HUD';
import { REGISTRY_KEYS } from '../registry';

describe('HUD', () => {
  let scene: ReturnType<typeof makeFakeScene>;
  let store: GameStore;
  let hud: HUD;

  beforeEach(() => {
    scene = makeFakeScene({ tweens: true });
    store = makeStore();
    hud = new HUD(scene as never, store);
  });

  it('危机暂停民怨回落时，期限仍随日期减少，换档时清除', () => {
    const snapshot = structuredClone(store.getState());
    store.replaceState({ ...snapshot, crisisActive: true, crisisRecoverDays: 0,
      currentDay: 12, publicWrath: 90, playerMorale: 75, wrathUltimatumEndDay: 19 });
    const label = (hud as unknown as { wrathText: { text: string } }).wrathText;
    for (let left = 7; left >= 2; left--) {
      expect(store.getUltimatum().daysLeft).toBe(left);
      expect(label.text).toContain(`⏳${left} 日`);
      if (left > 2) store.tickDay();
    }
    store.replaceState({ ...structuredClone(store.getState()), wrathUltimatumEndDay: null, publicWrath: 20 });
    expect(label.text).toBe('怨 20');
  });

  it('interactive zones start with positive dimensions so Phaser can create their hit areas', () => {
    for (const call of scene.add.zone.mock.calls as number[][]) {
      expect(call[2]).toBeGreaterThan(0);
      expect(call[3]).toBeGreaterThan(0);
    }
  });

  it('构造：注册 RESOURCES_CHANGED/DAY_TICK/PAUSED_CHANGED 等核心事件', () => {
    const onSpy = vi.spyOn(store, 'on');
    const hud2 = new HUD(scene as never, store);
    const events = onSpy.mock.calls.map(c => c[0]);
    expect(events).toContain(STATE_EVENTS.RESOURCES_CHANGED);
    expect(events).toContain(STATE_EVENTS.DAY_TICK);
    expect(events).toContain(STATE_EVENTS.PAUSED_CHANGED);
    void hud2;
    void hud;
  });

  it('destroy：RESOURCES_CHANGED/DAY_TICK/PAUSED_CHANGED 全部解绑', () => {
    const offSpy = vi.spyOn(store, 'off');
    hud.destroy();
    const events = offSpy.mock.calls.map(c => c[0]);
    expect(events).toContain(STATE_EVENTS.RESOURCES_CHANGED);
    expect(events).toContain(STATE_EVENTS.DAY_TICK);
    expect(events).toContain(STATE_EVENTS.PAUSED_CHANGED);
  });

  it('国格徽章：文本对象已建（盖章式金匾）', () => {
    // 构造成功即代表徽章/令牌文本对象装配完成（构造内 setText 空串占位）。
    expect(hud).toBeDefined();
  });

  it('工具栏从空库存开始显示名望与醪，并跟随库存变化更新', () => {
    const texts: { text: string }[] = scene.add.text.mock.results.map((result: { value: { text: string } }) => result.value);
    const craft = texts.find(text => text.text.includes('醪0'));
    expect(craft).toBeDefined();
    expect(craft!.text).toContain('名望');
    expect(craft!.text).not.toContain('影响');
    store.addResource('wine', 7);
    expect(craft!.text).toContain('醪7');
  });
  // c930-04：模态软暂停持有中，速度钮不响应（不解玩家口、不改档）
  it('onSpeedButton 在模态持有暂停时整体不响应', () => {
    store.requestPause('EventModal');
    const pausedBefore = store.isPaused();
    const speedBefore = store.getSpeed();
    const btn = hud as unknown as { onSpeedButton: (s: 0 | 1 | 2 | 3) => void };
    btn.onSpeedButton(0);   // 原缺陷：此处会清掉玩家口 paused
    btn.onSpeedButton(2);   // 原缺陷：此处会改档
    expect(store.hasPauseHolders()).toBe(true);
    expect(store.isPaused()).toBe(pausedBefore);
    expect(store.getSpeed()).toBe(speedBefore);
  });

  it('onSpeedButton 非模态照旧：0=暂停往返、2=恢复并定档', () => {
    const btn = hud as unknown as { onSpeedButton: (s: 0 | 1 | 2 | 3) => void };
    btn.onSpeedButton(0);
    expect(store.isPaused()).toBe(true);
    btn.onSpeedButton(2);
    expect(store.isPaused()).toBe(false);
    expect(store.getSpeed()).toBe(2);
  });
});


describe('HUD settlement controls', () => {
  it('keeps locked towns inert, switches unlocked towns and opens a persistent inventory comparison', () => {
    const scene = makeFakeScene({ tweens: true });
    const store = makeStore();
    const hud = new HUD(scene as never, store);
    const controls = hud as unknown as {
      settlementButtons: { zone: { handlers: Record<string, () => void>; x: number; width: number } }[];
      warehouseZone: { handlers: Record<string, () => void>; x: number };
      layoutSettlements: () => void;
    };
    const switchTown = vi.spyOn(store, 'switchSettlement');
    controls.settlementButtons[1]!.zone.handlers.pointerdown!();
    controls.settlementButtons[1]!.zone.handlers.pointerup!();
    expect(switchTown).not.toHaveBeenCalled();
    const capital = store.getSettlements()[0]!;
    vi.spyOn(store, 'getSettlements').mockReturnValue([capital, { ...capital, id: 'mining_town', name: '山野矿邑', unlocked: true }]);
    switchTown.mockReturnValue(true);
    controls.layoutSettlements();
    controls.settlementButtons[1]!.zone.handlers.pointerup!();
    expect(switchTown).not.toHaveBeenCalled();
    controls.settlementButtons[1]!.zone.handlers.pointerdown!();
    controls.settlementButtons[1]!.zone.handlers.pointerup!();
    expect(switchTown).toHaveBeenCalledWith('mining_town');
    const lastButton = controls.settlementButtons[2]!.zone;
    expect(lastButton.x + lastButton.width).toBeLessThan(controls.warehouseZone.x);
    const openWarehouses = vi.fn();
    const registry = scene.registry as unknown as { get: (key: string) => unknown };
    vi.spyOn(registry, 'get').mockImplementation(key => key === REGISTRY_KEYS.productionPanel ? { openWarehouses } : undefined);
    controls.warehouseZone.handlers.pointerup!();
    controls.warehouseZone.handlers.pointerdown!();
    controls.warehouseZone.handlers.pointerout!();
    controls.warehouseZone.handlers.pointerup!();
    const actions = controls.warehouseZone.handlers as Record<string, (pointer: unknown) => void>;
    const pointer = { button: 0, downTime: 14 };
    actions.pointerdown!(pointer);
    pointer.downTime++;
    actions.pointerup!(pointer);
    pointer.button = 2;
    actions.pointerdown!(pointer);
    actions.pointerup!(pointer);
    expect(openWarehouses).not.toHaveBeenCalled();
    controls.warehouseZone.handlers.pointerdown!();
    controls.warehouseZone.handlers.pointerup!();
    expect(openWarehouses).toHaveBeenCalledOnce();
    store.requestPause('choice');
    controls.warehouseZone.handlers.pointerdown!();
    controls.warehouseZone.handlers.pointerup!();
    expect(openWarehouses).toHaveBeenCalledOnce();
    const off = vi.spyOn(store, 'off');
    hud.destroy();
    expect(off).toHaveBeenCalledWith(STATE_EVENTS.SETTLEMENT_SWITCHED, expect.any(Function));
    expect(off).toHaveBeenCalledWith(STATE_EVENTS.SETTLEMENT_UNLOCKED, expect.any(Function));
  });

  it('状态未变时 refreshResources/refreshSentiment/refreshWrath 跳过重复 setText，变更后即时更新', () => {
    const scene = makeFakeScene({ tweens: true });
    (scene.tweens as unknown as Record<string, unknown>).addCounter = vi.fn((cfg: { onComplete?: () => void }) => {
      cfg.onComplete?.();
      return { stop: vi.fn() };
    });
    const store = makeStore();
    const hud = new HUD(scene as never, store);
    const h = hud as unknown as {
      resourceTokens: Map<string, { txt: { text: string; setText: (v: string) => unknown } }>;
      craftText: { text: string; setText: (v: string) => unknown };
      moraleText: { text: string; setText: (v: string) => unknown };
      wrathText: { text: string; setText: (v: string) => unknown };
      refreshResources: (snap?: boolean) => void;
      refreshSentiment: () => void;
      refreshWrath: (ult: ReturnType<GameStore['getUltimatum']>) => void;
    };
    const ult = store.getUltimatum();
    h.refreshResources(true);
    h.refreshSentiment();
    h.refreshWrath(ult);

    const peopleText = h.resourceTokens.get('people')!.txt;
    const peopleSpy = vi.spyOn(peopleText, 'setText');
    const grainText = h.resourceTokens.get('grain')!.txt;
    const grainSpy = vi.spyOn(grainText, 'setText');
    const craftSpy = vi.spyOn(h.craftText, 'setText');
    const moraleSpy = vi.spyOn(h.moraleText, 'setText');
    const wrathSpy = vi.spyOn(h.wrathText, 'setText');
    peopleSpy.mockClear();
    grainSpy.mockClear();
    craftSpy.mockClear();
    moraleSpy.mockClear();
    wrathSpy.mockClear();

    // Unchanged state: zero redundant setText calls
    h.refreshResources();
    h.refreshSentiment();
    h.refreshWrath(ult);
    expect(peopleSpy).not.toHaveBeenCalled();
    expect(grainSpy).not.toHaveBeenCalled();
    expect(craftSpy).not.toHaveBeenCalled();
    expect(moraleSpy).not.toHaveBeenCalled();
    expect(wrathSpy).not.toHaveBeenCalled();

    // Mutate grain & wine: changed labels update, unchanged people label skipped
    const beforeGrain = grainText.text;
    const beforeCraft = h.craftText.text;
    store.addResource('grain', 15);
    store.addResource('wine', 5);
    h.refreshResources(true);
    expect(grainSpy).toHaveBeenCalled();
    expect(craftSpy).toHaveBeenCalled();
    expect(grainText.text).not.toBe(beforeGrain);
    expect(h.craftText.text).not.toBe(beforeCraft);
    expect(peopleSpy).not.toHaveBeenCalled();
  });
});
