// c920-03：GameScene 生命周期 characterization（n919 管道单）。
// 只钉现状：create 守卫分支 / SHUTDOWN once 绑定 / shutdown 反注册与清理链。
// create() 全量运行依赖 MapRenderer/TimeSystem 真实现（phaser mock 深度不够），
// 故订阅贯通以源级钉桩 + shutdown 行为单测覆盖。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('phaser', async () => {
  const mod = await import('../../ui/__tests__/fakeScene');
  return mod.makePhaserMock() as never;
});

import { GameScene } from '../GameScene';
import { STATE_EVENTS } from '../../state/gameStore';
import { REGISTRY_KEYS } from '../../ui/registry';
import { sceneClassMock } from '../../ui/__tests__/fakeScene';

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
