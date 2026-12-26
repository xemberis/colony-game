/**
 * CodexPanel（典册/百科）纯逻辑测试。Phaser scene/graphics/text/zone/container 全 mock。
 * 验证：构建全部主题 / open 时停 + close 恢复 / 切换主题 / toggle / destroy 释放 pause。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore } from '../../state/gameStore';
import type { IEventEmitter } from '../../state/gameStore';
import type { WorldMap } from '../../data/mapSchema';
import { CodexPanel } from '../CodexPanel';
import { CourtChoiceJournal } from '../courtChoiceJournal';
import { makeFakeContainer, makeFakeGraphics, makeFakeText, makeFakeZone } from './fakeScene';

function makeFakeScene() {
  return {
    scale: { width: 1366, height: 800 },
    add: {
      container: vi.fn(makeFakeContainer),
      graphics: vi.fn(makeFakeGraphics),
      text: vi.fn(makeFakeText),
      zone: vi.fn(makeFakeZone),
    },
    registry: { get: vi.fn(), set: vi.fn() },
  } as never;
}

function allPlainMap(): WorldMap {
  const tiles = [];
  for (let i = 0; i < 16 * 16; i++) tiles.push({ terrain: 'plain' as const, buildable: true });
  return { width: 16, height: 16, tiles, resourceNodes: [], seed: 0 };
}

function makeStore(): GameStore {
  const ee = new EventEmitter() as unknown as IEventEmitter;
  return new GameStore(ee, { worldMap: allPlainMap() });
}

describe('CodexPanel', () => {
  let scene: ReturnType<typeof makeFakeScene>;
  let store: GameStore;
  let panel: CodexPanel;

  beforeEach(() => {
    scene = makeFakeScene();
    store = makeStore();
    panel = new CodexPanel(scene, store);
  });

  it('构建了全部主题（≥8 条）', () => {
    expect(panel.topicCount()).toBeGreaterThanOrEqual(8);
  });

  it('open 时停、close 恢复', () => {
    expect(store.isPaused()).toBe(false);
    panel.open();
    expect(panel.isVisible()).toBe(true);
    expect(store.isPaused()).toBe(true);
    panel.close();
    expect(panel.isVisible()).toBe(false);
    expect(store.isPaused()).toBe(false);
  });

  it('toggle 在开/关之间切换', () => {
    panel.toggle();
    expect(panel.isVisible()).toBe(true);
    panel.toggle();
    expect(panel.isVisible()).toBe(false);
  });

  it('destroy 后释放 pause（不残留软暂停）', () => {
    panel.open();
    expect(store.isPaused()).toBe(true);
    panel.destroy();
    expect(store.isPaused()).toBe(false);
  });

  // Exercise the registered pointer handlers, not the panel methods.
  type HandlerHost = { handlers: Record<string, (...a: unknown[]) => void> };
  const internals = (p: CodexPanel) =>
    p as unknown as {
      selected: number;
      content: { text: string };
      closeZone: HandlerHost;
      overlayZone: HandlerHost;
      planAction: HandlerHost;
      saveAction: HandlerHost;
      tabs: Array<{ txt: { color: string }; zone: HandlerHost }>;
    };
  function clickOf(host: HandlerHost, ev: string): (...a: unknown[]) => void {
    const h = host.handlers[ev];
    expect(h, `面板未在该对象上登记 ${ev}（断线即红）`).toBeTypeOf('function');
    return h!;
  }

  function click(host: HandlerHost): () => void {
    return () => {
      const pointer = { button: 0, downTime: 123 };
      clickOf(host, 'pointerdown')(pointer);
      clickOf(host, 'pointerup')(pointer);
    };
  }

  it('引导给出真实存档步骤，跳转前先释放典册暂停，跳转本身不改进度', () => {
    const save = vi.fn(() => expect(store.hasPauseHolders()).toBe(false));
    const plan = vi.fn();
    panel = new CodexPanel(scene, store, undefined, { plan, save });
    panel.open();
    const box = internals(panel);
    expect(box.content.text).toContain('不会自动保存');
    click(box.tabs.at(-2)!.zone)();
    expect(box.content.text).toMatch(/「档」.*「存档」.*3 秒.*「保存？」/);
    expect(box.content.text).not.toContain('**');
    const before = store.getSaveProgress();
    const goSave = click(box.saveAction);
    goSave();
    goSave();
    expect(save).toHaveBeenCalledOnce();
    expect(plan).not.toHaveBeenCalled();
    expect(panel.isVisible()).toBe(false);
    expect(store.isPaused()).toBe(false);
    expect(store.getSaveProgress()).toEqual(before);
  });

  it('供养页重开时读取当前王都口粮，隐藏的跳转按钮不生效', () => {
    const plan = vi.fn();
    panel = new CodexPanel(scene, store, undefined, { plan, save: vi.fn() });
    store.setPaused(true);
    const status = store.getPopulationStatus();
    const readStatus = vi.spyOn(store, 'getPopulationStatus').mockReturnValue({
      ...status, grainCharge: 20, grainDays: 5.95,
    });
    panel.open();
    const box = internals(panel);
    const goPlan = click(box.planAction);
    click(box.tabs.at(-1)!.zone)();
    goPlan();
    expect(plan).not.toHaveBeenCalled();
    click(box.tabs.at(-3)!.zone)();
    expect(box.content.text).toMatch(/每日口粮 20.*够 5 整日/);
    panel.closeFromKeyboard();
    readStatus.mockReturnValue({ ...status, grainCharge: 0, grainDays: Infinity });
    panel.open();
    expect(box.content.text).toContain('每日口粮 0。');
    expect(box.content.text).not.toContain('Infinity');
    goPlan();
    expect(plan).toHaveBeenCalledOnce();
    expect(panel.isVisible()).toBe(false);
    expect(store.isPaused()).toBe(true);
    expect(store.hasPauseHolders()).toBe(false);
  });

  it('其他模态仍需处理时 Esc 和跳转都不能穿透', () => {
    const save = vi.fn();
    panel = new CodexPanel(scene, store, undefined, { plan: vi.fn(), save });
    panel.open();
    store.requestPause('event');
    panel.closeFromKeyboard();
    click(internals(panel).saveAction)();
    expect(panel.isVisible()).toBe(true);
    expect(save).not.toHaveBeenCalled();
    store.releasePause('event');
    panel.closeFromKeyboard();
    expect(panel.isVisible()).toBe(false);
    expect(store.isPaused()).toBe(false);
  });

  it('真路径：点主题条 zone 的 pointerup → selected 换、正文换、选中色互换', () => {
    panel.open();
    const box = internals(panel);
    const activeColor = box.tabs[0]!.txt.color; // open()→layout() 后第 0 条是选中态
    const inactiveColor = box.tabs[3]!.txt.color;
    expect(activeColor).not.toBe(inactiveColor); // 前提：布局确实区分选中态，否则本例无判别力
    const bodyBefore = box.content.text;
    const click3 = click(box.tabs[3]!.zone);
    expect(box.selected).toBe(0); // 动手前基线
    click3();
    expect(box.selected).toBe(3);
    expect(box.content.text).not.toBe(bodyBefore);
    expect(box.tabs[3]!.txt.color).toBe(activeColor);
    expect(box.tabs[0]!.txt.color).toBe(inactiveColor);
    const bodyAfter = box.content.text;
    click3(); // 反向：重复点同一条 → 状态与文案都不再变
    expect(box.selected).toBe(3);
    expect(box.content.text).toBe(bodyAfter);
  });

  it('ignores a bare release, a cancel by moving off, and a secondary button', () => {
    panel.open();
    const box = internals(panel);
    const target = box.tabs[3]!.zone;
    const pointer = { button: 0, downTime: 123 };
    clickOf(target, 'pointerup')(pointer);
    clickOf(target, 'pointerdown')(pointer);
    clickOf(target, 'pointerout')(pointer);
    clickOf(target, 'pointerup')(pointer);
    const secondary = { button: 2, downTime: 124 };
    clickOf(target, 'pointerdown')(secondary);
    clickOf(target, 'pointerup')(secondary);
    clickOf(box.overlayZone, 'pointerup')(pointer);
    clickOf(box.closeZone, 'pointerup')(pointer);
    expect(panel.isVisible()).toBe(true);
    expect(box.selected).toBe(0);
    click(target)();
    expect(box.selected).toBe(3);
  });

  it('shows the live session journal when its actual tab is selected', () => {
    const journal = new CourtChoiceJournal();
    panel = new CodexPanel(scene, store, journal);
    panel.open();
    const box = internals(panel);
    const tab = box.tabs.at(-1)!;
    click(tab.zone)();
    expect(box.content.text).toContain('尚无已结算的朝议抉择');
    journal.record(5, '邻邦遣使', '婉拒。');
    expect(box.content.text).toContain('第 5 日 · 邻邦遣使');
    expect(box.content.text).toContain('结算选项：婉拒。');
    journal.clear();
    expect(box.content.text).toContain('尚无已结算的朝议抉择');
    panel.destroy();
    journal.record(6, '新事件', '新选项');
    expect(box.content.text).not.toContain('新事件');
  });

  it('真路径：✕ 与遮罩两条 zone 的 pointerup 各自关面板并释放暂停；关闭态重放无副作用', () => {
    const { closeZone, overlayZone } = internals(panel);
    const clickClose = click(closeZone);
    const clickOverlay = click(overlayZone);
    panel.open();
    expect(panel.isVisible()).toBe(true);
    expect(store.isPaused()).toBe(true);
    clickClose();
    expect(panel.isVisible()).toBe(false);
    expect(store.isPaused()).toBe(false);
    clickClose(); // 反向：close() 早退，不得把面板再打开、也不得多还一次暂停
    expect(panel.isVisible()).toBe(false);
    expect(store.isPaused()).toBe(false);
    panel.open();
    clickOverlay();
    expect(panel.isVisible()).toBe(false);
    expect(store.isPaused()).toBe(false);
  });
});
