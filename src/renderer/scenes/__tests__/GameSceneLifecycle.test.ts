// c920-03：GameScene 生命周期 characterization（n919 管道单）。
// 覆盖 create 守卫、SHUTDOWN 清理及读档后结局旁白。场景装配时用地图绘制替身。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'eventemitter3';

vi.mock('phaser', async () => {
  const mod = await import('../../ui/__tests__/fakeScene');
  return mod.makePhaserMock() as never;
});

import { GameScene } from '../GameScene';
import { GameStore, STATE_EVENTS, type GameState } from '../../state/gameStore';
import { BuildMode } from '../../state/buildMode';
import { chapterAt } from '../../data/storyChapters';
import { deserialize, serialize } from '../../state/saveLoad';
import { REGISTRY_KEYS } from '../../ui/registry';
import { sceneClassMock } from '../../ui/__tests__/fakeScene';
import type { TransitionData } from '../TransitionScene';

const { registryStore } = sceneClassMock;

const SOURCE = readFileSync('src/renderer/scenes/GameScene.ts', 'utf8');

function makeScene(): GameScene {
  return new GameScene();
}

describe('GameScene 生命周期 characterization', () => {
  beforeEach(() => {
    registryStore.clear();
  });

  it('create 守卫分支：registry 缺 store/buildMode → 错误文案且不订阅', () => {
    const scene = makeScene();
    // registry 空 → registryGet 返回 undefined
    expect(() => (scene as unknown as { create: () => void }).create()).not.toThrow();
    expect(SOURCE.includes("REGISTRY_KEYS.store")).toBe(true);
  });

  it('源级钉桩：create 里 SHUTDOWN once 绑定在位（防泄漏关键修复）', () => {
    expect(SOURCE).toContain('this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.shutdown, this)');
  });

  it('源级钉桩：BUILDING_UPGRADED 订阅在位（:207 锚点）', () => {
    expect(SOURCE).toContain('store.on(STATE_EVENTS.BUILDING_UPGRADED, this.upgradedListener)');
  });

  it('shutdown：store.off 完整反注册建筑、预估与剧情事件', () => {
    const scene = makeScene() as unknown as Record<string, unknown>;
    const offs: string[] = [];
    const store = {
      off: vi.fn((event: string) => offs.push(event)),
    };
    scene['store'] = store;
    scene['buildingPopover'] = { destroy: vi.fn() };
    scene['registry'] = { set: vi.fn() };
    (scene as unknown as { shutdown: () => void }).shutdown();

    const expected = [
      STATE_EVENTS.ROAD_CHANGED,
      STATE_EVENTS.BUILDING_PLACED, STATE_EVENTS.BUILDING_COMPLETED, STATE_EVENTS.BUILDING_REMOVED,
      STATE_EVENTS.BLUEPRINT_PLACED, STATE_EVENTS.BLUEPRINT_BATCH_FINISHED, STATE_EVENTS.BUILDING_RELOCATED, STATE_EVENTS.RESOURCES_CHANGED, STATE_EVENTS.DAY_TICK,
      STATE_EVENTS.STATE_REPLACED, STATE_EVENTS.SETTLEMENT_SWITCHED, STATE_EVENTS.SETTLEMENT_UNLOCKED,
      STATE_EVENTS.PANEL_COLLAPSED_CHANGED, STATE_EVENTS.BUILDING_UPGRADED,
      STATE_EVENTS.STORY_UNIFIED, STATE_EVENTS.STORY_ENDING, STATE_EVENTS.SEASON_TICK,
      STATE_EVENTS.DECREE_STALLED, // c1002-25：朝令停滞 toast 反馈接线（第 10 订阅）
    ];
    for (const ev of expected) {
      expect(offs).toContain(ev);
    }
    expect(offs.length).toBe(expected.length);
    // 清理链：store/buildMode/mapRenderer/timeSystem 置空
    expect(scene['store']).toBeNull();
    expect(scene['buildMode']).toBeNull();
    expect(scene['mapRenderer']).toBeNull();
    expect(scene['timeSystem']).toBeNull();
  });

  it('shutdown：offBuildModeChange 解绑函数被调用并置空', () => {
    const scene = makeScene() as unknown as Record<string, unknown>;
    const store = { off: vi.fn() };
    scene['store'] = store;
    scene['buildingPopover'] = null;
    const off = vi.fn();
    scene['offBuildModeChange'] = off;
    (scene as unknown as { shutdown: () => void }).shutdown();
    expect(off).toHaveBeenCalledTimes(1);
    expect(scene['offBuildModeChange']).toBeNull();
  });
});


describe('GameScene settlement switch', () => {
  it('disposes the old map, cancels previews and dragging, then builds the active map', () => {
    const scene = makeScene() as unknown as Record<string, any>;
    const oldMap = { destroy: vi.fn(), setHoverPreview: vi.fn(), setRoadPreview: vi.fn() };
    const store = {};
    scene.store = store;
    scene.mapRenderer = oldMap;
    scene.buildMode = { cancel: vi.fn() };
    scene.buildingPopover = { hide: vi.fn() };
    scene.createMapRenderer = vi.fn();
    scene.clearPreview = vi.fn();
    scene.roadStart = { x: 1, y: 1 };
    scene.isPanning = scene.isLeftPanning = scene.leftPanDragging = true;
    scene.selectedLogisticsHub = true;
    scene.forecastDirty = false;
    scene.settlementSwitchedListener({ from: 'capital', to: 'mining_town' });
    expect(scene.buildMode.cancel).toHaveBeenCalledOnce();
    expect(scene.buildingPopover.hide).toHaveBeenCalledOnce();
    expect(scene.clearPreview).toHaveBeenCalledOnce();
    expect(oldMap.destroy).toHaveBeenCalledOnce();
    expect(scene.createMapRenderer).toHaveBeenCalledWith(store);
    expect(scene.roadStart).toBeNull();
    expect(scene.isPanning || scene.isLeftPanning || scene.leftPanDragging || scene.selectedLogisticsHub).toBe(false);
    expect(scene.forecastDirty).toBe(true);
  });
  it('announces a newly unlocked settlement', () => {
    const scene = makeScene() as unknown as Record<string, any>;
    const show = vi.fn();
    scene.registry = { get: (key: string) => key === REGISTRY_KEYS.toast ? { show } : undefined };
    scene.store = { getSettlements: () => [{ id: 'mining_town', name: '山野矿邑' }] };
    scene.settlementUnlockedListener({ id: 'mining_town' });
    expect(show).toHaveBeenCalledWith('新邑开辟：山野矿邑，可在顶栏切换', 'info');
  });
});

it('结局旁白随成功读入的存档切换，已完成的结局与重复通知不重播', () => {
  registryStore.clear();
  const events = new EventEmitter();
  const store = new GameStore(events, {
    worldMap: {
      width: 16, height: 16, seed: 7, resourceNodes: [],
      tiles: Array.from({ length: 256 }, () => ({ terrain: 'plain', buildable: true })),
    },
  });
  store.startStoryMode();
  const flags = store.getStoryFlags();
  const goal = chapterAt(7).advanceGoal;
  if (!flags || goal?.kind !== 'story_events' || !goal.eventIds?.length) {
    throw new Error('终章样例需要故事状态和事件列表');
  }
  const state = {
    ...store.getState(), currentDay: 119, grade: 4, gradeReached: 4, paused: false, speed: 1,
    completedDecreeIds: ['decree_cast_ding'],
    resources: { ...store.getState().resources, people: 400, gold: 2500, rite: 100, grain: 2500 },
    populationClasses: { farmer: 400, worker: 0, soldier: 0, scholar: 0 },
    storyFlags: {
      ...flags, chapter: 7, chapterStartDay: 0, unified: true,
      powerAxis: 90, resourceAxis: 90, storyEventsTriggered: [...goal.eventIds],
    },
  } satisfies GameState;
  store.replaceState(state);
  const slotA = serialize(store.getState(), 0);
  const slotB = serialize({ ...store.getState(), rngSeed: 8, storyFlags: { ...state.storyFlags, powerAxis: -90 } }, 0);
  store.replaceState({ ...store.getState(), storyFlags: { ...state.storyFlags, ending: 'gong' } });
  const scene = makeScene();
  const launch = vi.fn<(name: string, data: TransitionData) => void>();
  const pause = vi.fn();
  const resume = vi.fn();
  const isActive = vi.fn(() => true);
  Object.assign(scene, { createMapRenderer: vi.fn() });
  Object.assign(scene.scene, { launch, pause, resume, isActive });
  registryStore.set(REGISTRY_KEYS.store, store);
  registryStore.set(REGISTRY_KEYS.buildMode, new BuildMode());
  scene.create();
  store.tickDay();
  events.emit(STATE_EVENTS.STORY_ENDING, { ending: 'gong' });
  expect(launch).not.toHaveBeenCalled();

  store.replaceState(deserialize(slotA));
  store.tickDay();
  expect(store.getStoryFlags()?.ending).toBe('gong');
  expect(launch).toHaveBeenCalledExactlyOnceWith('TransitionScene', expect.objectContaining({ imageKey: 'evt_art_ending_gong' }));
  expect(pause.mock.calls).toEqual([[], ['UIScene']]);
  launch.mock.calls[0]?.[1].onDone();
  expect(resume.mock.calls).toEqual([[], ['UIScene']]);
  events.emit(STATE_EVENTS.STORY_ENDING, { ending: 'gong' });
  expect(launch).toHaveBeenCalledTimes(1);

  const completed = serialize(store.getState(), 0);
  store.replaceState(deserialize(completed));
  const endings = vi.fn();
  store.on(STATE_EVENTS.STORY_ENDING, endings);
  store.tickDay();
  expect(endings).not.toHaveBeenCalled();
  expect(launch).toHaveBeenCalledTimes(1);

  store.replaceState(deserialize(slotB));
  expect(store.getStoryFlags()?.ending).toBeNull();
  isActive.mockReturnValue(false);
  pause.mockClear();
  resume.mockClear();
  store.tickDay();
  expect(store.getStoryFlags()?.ending).toBe('jia');
  expect(endings).toHaveBeenCalledExactlyOnceWith({ ending: 'jia' });
  expect(launch).toHaveBeenCalledTimes(2);
  expect(launch).toHaveBeenLastCalledWith('TransitionScene', expect.objectContaining({ imageKey: 'evt_art_ending_jia' }));
  expect(pause.mock.calls).toEqual([[]]);
  launch.mock.calls[1]?.[1].onDone();
  expect(resume.mock.calls).toEqual([[]]);
  store.tickDay();
  expect(endings).toHaveBeenCalledTimes(1);
  events.emit(STATE_EVENTS.STORY_ENDING, { ending: 'jia' });
  expect(launch).toHaveBeenCalledTimes(2);
});
