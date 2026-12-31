// c919-01：UIScene 钉桩（c918-23 遗留段点名项）——面板注册进 registry＋SHUTDOWN 触发后
// 注册面板逐一 destroy、toast 注册位清空。沿 ModeSelectScene.test 的 phaser-mock 类式路线
//（c919-01 起共享脚手架 sceneClassMock），store/buildMode 用真实类（GameScene 在真实流程
// 于 create 前写入 registry，此处同构预备）。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'eventemitter3';

vi.mock('phaser', async () => {
  const mod = await import('../../ui/__tests__/fakeScene');
  return mod.makePhaserMock() as never;
});

import { UIScene } from '../UIScene';
import { REGISTRY_KEYS } from '../../ui/registry';
import { sceneClassMock } from '../../ui/__tests__/fakeScene';
import { GameStore, STATE_EVENTS } from '../../state/gameStore';
import type { IEventEmitter } from '../../state/gameStore';
import type { WorldMap } from '../../data/mapSchema';
import { BuildMode } from '../../state/buildMode';
import { chapterAt } from '../../data/storyChapters';
import { deserialize, serialize } from '../../state/saveLoad';
import { SPEED_MS_PER_DAY, TimeSystem } from '../../state/timeSystem';
import { loadBestScore, ScoreCardPanel } from '../../ui/ScoreCardPanel';

const { registryStore, shutdownHandlers } = sceneClassMock;

function allPlainMap(): WorldMap {
  const tiles = [];
  for (let i = 0; i < 16 * 16; i++) tiles.push({ terrain: 'plain' as const, buildable: true });
  return { width: 16, height: 16, tiles, resourceNodes: [], seed: 0 };
}

function makeStore(): GameStore {
  const ee = new EventEmitter() as unknown as IEventEmitter;
  return new GameStore(ee, { worldMap: allPlainMap() }, { policies: [], decrees: [] });
}

/** 与 GameScene→UIScene 真实装配序同构：store/buildMode 先进 registry，再 create。 */
function makeReadyScene(): UIScene {
  registryStore.set(REGISTRY_KEYS.store, makeStore());
  registryStore.set(REGISTRY_KEYS.buildMode, new BuildMode());
  const scene = new UIScene();
  scene.create();
  return scene;
}

describe('UIScene 面板注册/销毁钉桩', () => {
  beforeEach(() => {
    registryStore.clear();
    shutdownHandlers.length = 0;
  });

  it.each([1, 2])('同日登顶与公天下结局只记录完整的 3308 分（单帧推进 %i 日）', frameDays => {
    const store = makeStore();
    store.startStoryMode();
    const goal = chapterAt(7).advanceGoal;
    if (goal?.kind !== 'story_events') throw new Error('终章缺少故事事件目标');
    const { eventIds } = goal;
    if (!eventIds?.length) throw new Error('终章故事事件目标至少需要一个事件编号');
    store.replaceState({
      ...store.getState(), rngSeed: 7, currentDay: 119, grade: 4, gradeReached: 4,
      paused: false, speed: 1,
      completedDecreeIds: ['decree_cast_ding'],
      resources: { ...store.getState().resources, people: 400, gold: 2500, rite: 100, grain: 2500 },
      populationClasses: { farmer: 400, worker: 0, soldier: 0, scholar: 0 },
      storyFlags: {
        ...store.getStoryFlags()!, chapter: 7, chapterStartDay: 0, unified: true,
        powerAxis: 90, resourceAxis: 90, storyEventsTriggered: [...eventIds],
      },
    });
    const scene = new UIScene();
    // Exercise the real callbacks with only the score card attached to the scene stub.
    const ui = scene as unknown as {
      scoreCardPanel: ScoreCardPanel;
      onTianxia: () => void;
      onStoryEnding: (payload: { ending: string }) => void;
    };
    const panel = new ScoreCardPanel(scene, store);
    const totalText = vi.mocked(scene.add.text).mock.results[2]!.value!;
    ui.scoreCardPanel = panel;
    store.on(STATE_EVENTS.TIANXIA_ACKNOWLEDGED, ui.onTianxia);
    store.on(STATE_EVENTS.STORY_ENDING, ui.onStoryEnding);
    const records = new Map<string, string>();
    const storeBest = vi.fn((key: string, data: string) => records.set(key, data));
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => records.get(key) ?? null, setItem: storeBest } });
    const endings = vi.fn();
    store.on(STATE_EVENTS.STORY_ENDING, endings);
    try {
      new TimeSystem(store).update(SPEED_MS_PER_DAY[1] * frameDays);
      expect(store.getCurrentDay()).toBe(119 + frameDays);
      expect(panel.isVisible()).toBe(true);
      expect(totalText.setText).toHaveBeenNthCalledWith(1, '总分　3308');
      expect(JSON.parse(storeBest.mock.calls[0]![1])).toEqual({ total: 3308, day: 120 });
      expect(storeBest.mock.calls.filter(([, bytes]) => JSON.parse(bytes).day === 120)).toHaveLength(1);
      expect(endings).toHaveBeenCalledExactlyOnceWith({ ending: 'gong' });

      panel.close();
      const best = loadBestScore();
      const writes = storeBest.mock.calls.length;
      store.replaceState(deserialize(serialize(store.getState())));
      store.tickDay();
      expect(panel.isVisible()).toBe(false);
      expect(endings).toHaveBeenCalledOnce();
      expect(storeBest).toHaveBeenCalledTimes(writes);
      expect(loadBestScore()).toEqual(best);
    } finally {
      store.off(STATE_EVENTS.TIANXIA_ACKNOWLEDGED, ui.onTianxia);
      store.off(STATE_EVENTS.STORY_ENDING, ui.onStoryEnding);
      panel.destroy();
      vi.unstubAllGlobals();
    }
  });

  it('create：全套面板/管理器注册进 registry（策略树/军务/典册/邦交/人口/供需/升格/记分牌/设置/存读档/史官/toast/音频）', () => {
    makeReadyScene();
    const keys = [
      'policyTreePanel', 'megaProjectPanel', 'militaryPanel', 'codexPanel', 'toast',
      'diplomacyPanel', 'populationPanel', 'productionPanel', 'gradePanel', 'scoreCardPanel',
      'settingsPanel', 'saveLoadPanel', 'influencePanel', 'tradeRoutePanel', 'audioManager',
    ] as const;
    for (const k of keys) {
      expect(registryStore.get(REGISTRY_KEYS[k]), `registry 缺 ${k}`).toBeDefined();
    }
  });

  it('SHUTDOWN：注册面板逐一 destroy 且不抛（hud/legend 私有位同销毁）', () => {
    const scene = makeReadyScene();
    const policyTree = registryStore.get(REGISTRY_KEYS.policyTreePanel) as { destroy: () => void };
    const spy = vi.spyOn(policyTree, 'destroy');
    const hud = (scene as unknown as { hud: { destroy: () => void } }).hud;
    expect(hud).toBeDefined();
    const hudSpy = vi.spyOn(hud!, 'destroy');
    expect(() => {
      for (const h of shutdownHandlers.splice(0)) h.cb.call(h.ctx);
    }).not.toThrow();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(hudSpy).toHaveBeenCalledTimes(1);
  });

  it('SHUTDOWN：toast 注册位清空（registry 写 undefined，防热重载幽灵引用）', () => {
    makeReadyScene();
    expect(registryStore.get(REGISTRY_KEYS.toast)).toBeDefined();
    for (const h of shutdownHandlers.splice(0)) h.cb.call(h.ctx);
    expect(registryStore.get(REGISTRY_KEYS.toast)).toBeUndefined();
    expect(registryStore.get(REGISTRY_KEYS.tradeRoutePanel)).toBeUndefined();
  });

  it('商路遇袭在面板关闭时仍提示清剿、护航与斡旋入口', () => {
    makeReadyScene();
    const store = registryStore.get(REGISTRY_KEYS.store) as GameStore;
    const toast = registryStore.get(REGISTRY_KEYS.toast) as { show: ReturnType<typeof vi.fn> };
    const show = vi.spyOn(toast, 'show');
    store.emit(STATE_EVENTS.TRADE_ROUTE_RAIDED, { id: 'r1', name: '矿邑补给线', cargo: { grain: 20 } });
    expect(show).toHaveBeenCalledWith(expect.stringContaining('商路遇袭 · 矿邑补给线'), 'error', 5500);
  });

  it('P2-3 危机时刻：CRISIS_TRIGGERED 触发告急 toast.show＋playSfx(sfx_gong) 各≥1 次', () => {
    const scene = makeReadyScene();
    const store = registryStore.get(REGISTRY_KEYS.store) as GameStore;
    const toast = registryStore.get(REGISTRY_KEYS.toast) as { show: ReturnType<typeof vi.fn> };
    const showSpy = vi.spyOn(toast, 'show');
    const audio = registryStore.get(REGISTRY_KEYS.audioManager) as { playSfx: ReturnType<typeof vi.fn> };
    const sfxSpy = vi.spyOn(audio, 'playSfx');
    void scene;
    store.emit(STATE_EVENTS.CRISIS_TRIGGERED, { kind: 'wrath', summary: '民怨沸腾', crisisCount: 1 });

    // CrisisModal 等同事件监听者也可能 show——只断言本单接线的「邦中告急」告急 toast。
    const mine = showSpy.mock.calls.filter((c: unknown[]) => String(c[0]).includes('邦中告急'));
    expect(mine.length).toBe(1);
    expect(mine[0]![0]).toContain('民怨沸腾');
    expect(mine[0]![1]).toBe('error');
    expect(sfxSpy).toHaveBeenCalledWith('sfx_gong', 0.7);
  });
});
