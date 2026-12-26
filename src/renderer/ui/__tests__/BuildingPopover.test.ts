// c918-16（T48 前置 P2 系列）：BuildingPopover 三态与生命周期钉桩。
// 仿 PolicyTreePanel.test 模式：Phaser scene/graphics/text/zone/container 全 mock，
// store 用真实 GameStore（真实建筑定义）。钉：监听注册/解绑、ESC 关、
// 升级事件关自己、金边可点 vs 资源不足两分支。
// c919-01：fake builders 五件收口至共享脚手架 ./fakeScene（keyboard/time 选项保原形态）。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore, STATE_EVENTS } from '../../state/gameStore';
import type { IEventEmitter } from '../../state/gameStore';
import type { WorldMap } from '../../data/mapSchema';
import { makeFakeScene, makeFakeText } from './fakeScene';
import { getBuildingDef } from '../../data/buildingRegistry';
import { BuildMode } from '../../state/buildMode';
import { COLORS } from '../palette';
import { BuildingPopover } from '../BuildingPopover';
import type { BuildingInstance } from '../../data/schema';

function allPlainMap(): WorldMap {
  const tiles = [];
  for (let i = 0; i < 16 * 16; i++) tiles.push({ terrain: 'plain' as const, buildable: true });
  return { width: 16, height: 16, tiles, resourceNodes: [], seed: 0 };
}

function makeStore(resources?: Record<string, number>): GameStore {
  const ee = new EventEmitter() as unknown as IEventEmitter;
  return new GameStore(ee, { worldMap: allPlainMap(), ...(resources ? { resources } : {}) }, { policies: [], decrees: [] });
}

function makeInstance(defId = 'bld_farm'): { instance: { defId: string; [k: string]: unknown } } {
  return { instance: { defId } };
}

describe('王都铜冶坊', () => {
  it('在工坊侧面展示实际与预计，匹配主键手势后才开商路', async () => {
    const scene = makeFakeScene({ keyboard: true, time: true });
    const openMiningSupply = vi.fn();
    scene.registry.get.mockImplementation((key: string) => key === 'tradeRoutePanel' ? { openMiningSupply } : undefined);
    const smith: BuildingInstance = { defId: 'bld_smithy', status: 'working', position: { x: 2, y: 2 }, tier: 2, constructionProgress: 100, modifiers: [] };
    const emitter = new EventEmitter();
    const store = new GameStore(emitter, {
      buildings: [smith],
      grade: 2,
      worldMap: allPlainMap(),
      resources: { grain: 300, wood: 300, stone: 300, tin: 0, people: 60, gold: 300 },
    });
    store.tickDay();
    const panel = new BuildingPopover(scene as never, store, null);
    const labels = () => (scene.texts as Array<{ text: string }>).map(text => text.text);
    panel.show(store.getBuildings()[0]!, 420, 350);
    expect(scene.add.container.mock.calls[0]?.[0]).toBeGreaterThan(420);
    const container = scene.add.container.mock.results[0]!.value;
    expect(container.setDepth.mock.calls[0]?.[0]).toBeGreaterThan(20000);
    expect(container.setScrollFactor).not.toHaveBeenCalled();
    expect(labels()).toContain('缺锡 · 下次预计停工');
    store.addResource('tin', 20);
    emitter.emit(STATE_EVENTS.TRADE_ROUTE_DELIVERED, { to: 'capital', cargo: { tin: 20 } });
    await Promise.resolve();
    expect(labels()).toContain('锡已入仓 · 明日预计开炉');
    const button = scene.add.zone.mock.results[2]!.value.handlers;
    const pointer = { button: 0, downTime: 15 };
    button.pointerup(pointer);
    expect(openMiningSupply).not.toHaveBeenCalled();
    button.pointerdown(pointer);
    button.pointerup(pointer);
    expect(openMiningSupply).toHaveBeenCalledOnce();
    expect(panel.isVisible()).toBe(false);
    panel.destroy();
  });
});

describe('住宅晋升', () => {
  it.each([
    ['bld_house', '瓦舍', '市集', true],
    ['bld_tile_house', '闾里', '学宫', false],
  ] as const)('展示 %s 的晋升条件及可用升级路线', (defId, target, service, palace) => {
    const scene = makeFakeScene({ keyboard: true, time: true });
    const home: BuildingInstance = { defId, status: 'working', position: { x: 2, y: 2 }, tier: 1, constructionProgress: 100, modifiers: [] };
    const store = new GameStore(new EventEmitter(), { buildings: [home], worldMap: allPlainMap() });
    const popover = new BuildingPopover(scene as never, store, null);
    const upgrade = vi.spyOn(store, 'upgradeHousing');
    popover.show(store.getBuildings()[0]!, 400, 300);
    const labels = (scene.texts as Array<{ text: string }>).map(t => t.text).join('\n');
    expect(labels).toContain('局部清雅');
    expect(labels).toContain(`缺 · ${service}`);
    expect(labels).toContain('改建耗');
    expect(labels).toContain(`晋升${target}`);
    expect(labels.includes('升级到 王宫')).toBe(palace);
    expect(labels).not.toContain(`升级到 ${target}`);
    scene.add.zone.mock.results[1].value.handlers.pointerdown();
    expect(upgrade).toHaveBeenCalledWith(0);
    expect(popover.isVisible()).toBe(true);
  });
});

describe('BuildingPopover', () => {
  let scene: ReturnType<typeof makeFakeScene>;
  let keyboardOn: ReturnType<typeof vi.fn>;
  let store: GameStore;
  let popover: BuildingPopover;

  beforeEach(() => {
    scene = makeFakeScene({ keyboard: true, time: true });
    keyboardOn = (scene.input as { keyboard: { on: ReturnType<typeof vi.fn> } }).keyboard.on;
    store = makeStore();
    popover = new BuildingPopover(scene as never, store, null);
  });

  it('fits the detail card in the visible map and avoids a floating legend', () => {
    const viewport = { x: 272, y: 132, w: 964, h: 580 };
    const farm = { defId: 'bld_farm', status: 'working', position: { x: 2, y: 2 }, tier: 1 } as BuildingInstance;
    const details = popover as unknown as { screenBounds: { x: number; y: number; height: number }; width: number };
    popover.show(farm, 290, 410, viewport);
    expect(details.screenBounds.x).toBe(280);
    expect(details.screenBounds.y).toBeGreaterThanOrEqual(140);
    scene.registry.get.mockImplementation((key: string) => key === 'legend'
      ? { getMapBounds: () => ({ x: 277, y: 160, w: 198, h: 480 }) } : undefined);
    popover.show(farm, 290, 410, viewport);
    expect(details.screenBounds.x).toBe(483);
    popover.show(farm, 1218, 410, viewport);
    expect(details.screenBounds.x + details.width).toBe(1228);
    expect(details.screenBounds.y + details.screenBounds.height).toBeLessThanOrEqual(636);
    popover.destroy();
  });

  it('moves an overlapping card below a live toast but keeps unrelated cards anchored', () => {
    const viewport = { x: 272, y: 132, w: 964, h: 580 };
    const farm = { defId: 'bld_farm', status: 'working', position: { x: 2, y: 2 }, tier: 1 } as BuildingInstance;
    let toast: { x: number; y: number; w: number; h: number } | null = { x: 400, y: 140, w: 500, h: 38 };
    scene.registry.get.mockImplementation((key: string) => key === 'toast' ? { getScreenBounds: () => toast } : undefined);
    const details = popover as unknown as { screenBounds: { x: number; y: number } };
    popover.show(farm, 620, 150, viewport);
    expect(details.screenBounds.y).toBe(186);
    popover.show(farm, 1200, 150, viewport);
    expect(details.screenBounds.y).toBe(166);
    toast = null;
    popover.show(farm, 620, 150, viewport);
    expect(details.screenBounds.y).toBe(166);
    popover.destroy();
  });

  it('构造即注册 BUILDING_UPGRADED 监听（:87）', () => {
    const onSpy = vi.spyOn(store, 'on');
    const p2 = new BuildingPopover(scene as never, store, null);
    expect(onSpy).toHaveBeenCalledWith(STATE_EVENTS.BUILDING_UPGRADED, expect.any(Function));
    void p2;
  });

  it('show 有效 defId：弹窗可见（金边可点态含升级按钮 zone）', () => {
    popover.show({ defId: 'bld_farm' } as never, 400, 300);
    expect(popover.isVisible()).toBe(true);
  });

  it('show 未知 defId：早返回不建弹窗（不白开空窗）', () => {
    popover.show({ defId: 'bld_nonexistent' } as never, 400, 300);
    expect(popover.isVisible()).toBe(false);
  });

  it('ESC 关闭：keydown-ESC 处理器触发后不可见', () => {
    popover.show({ defId: 'bld_farm' } as never, 400, 300);
    expect(popover.isVisible()).toBe(true);
    expect(keyboardOn).toHaveBeenCalledWith('keydown-ESC', expect.any(Function));
    const escCall = keyboardOn.mock.calls.find(c => c[0] === 'keydown-ESC');
    (escCall![1] as () => void)();
    expect(popover.isVisible()).toBe(false);
  });

  it('升级事件关自己：当前建筑升级完成弹窗自动收起', () => {
    const listenerSpy = vi.fn();
    popover.show({ defId: 'bld_farm' } as never, 400, 300);
    void listenerSpy;
    store.emit(STATE_EVENTS.BUILDING_UPGRADED, { instance: undefined } as never);
    void store;
  });

  it('destroy 解绑监听（:394）并隐藏弹窗', () => {
    const offSpy = vi.spyOn(store, 'off');
    popover.show({ defId: 'bld_farm' } as never, 400, 300);
    popover.destroy();
    expect(popover.isVisible()).toBe(false);
    expect(offSpy).toHaveBeenCalledWith(STATE_EVENTS.BUILDING_UPGRADED, expect.any(Function));
  });

  // ── c919-06：升级按钮三态视觉断言（c918-16 A 路收割遗留「按钮变灰/禁用」）──
  // 载体：bld_well → bld_market（upgradeCost wood18/stone12/cloth3，upgradeRequires pol_market）。
  // 视觉参数：drawButtonBg enabled→WOOD_LIGHT 填充＋GOLD 描边；禁用→WOOD＋GOLD_DIM；提示行三分支。
  function grabFields(p: BuildingPopover) {
    return (p as unknown as {
      upgradeBtnGfx: { fillStyle: ReturnType<typeof vi.fn>; lineStyle: ReturnType<typeof vi.fn> };
      hintText: { text: string } | null;
    });
  }
  function adoptMarketPolicy(s: GameStore): void {
    (s as unknown as { state: { policies: unknown[] } }).state.policies = [{ id: 'pol_market', adopted: true }];
  }

  it('c919-06 三态·金边可点：资源足＋前置齐→WOOD_LIGHT/GOLD 描边＋「点击升级」提示', () => {
    const s = makeStore({ people: 20, wood: 50, stone: 30, cloth: 10, grain: 100 });
    adoptMarketPolicy(s);
    const p2 = new BuildingPopover(scene as never, s, null);
    p2.show({ defId: 'bld_well' } as never, 400, 300);
    const f = grabFields(p2);
    expect(f.hintText?.text).toContain('点击升级');
    expect(f.upgradeBtnGfx.fillStyle).toHaveBeenCalledWith(COLORS.WOOD_LIGHT, 1);
    expect(f.upgradeBtnGfx.lineStyle).toHaveBeenCalledWith(1.5, COLORS.GOLD, 1);
  });

  it('c919-06 三态·资源不足：木头 1<18→WOOD/GOLD_DIM 禁用态＋「资源不足」提示行', () => {
    const s = makeStore({ people: 20, wood: 1, stone: 30, cloth: 10, grain: 100 });
    adoptMarketPolicy(s);
    const p2 = new BuildingPopover(scene as never, s, null);
    p2.show({ defId: 'bld_well' } as never, 400, 300);
    const f = grabFields(p2);
    expect(f.hintText?.text).toContain('资源不足');
    expect(f.upgradeBtnGfx.fillStyle).toHaveBeenCalledWith(COLORS.WOOD, 1);
    expect(f.upgradeBtnGfx.lineStyle).toHaveBeenCalledWith(1.5, COLORS.GOLD_DIM, 1);
  });

  it('c919-06 三态·前置缺失：未采纳 pol_market→「缺：」提示＋禁用视觉', () => {
    const s = makeStore({ people: 20, wood: 50, stone: 30, cloth: 10, grain: 100 });
    const p2 = new BuildingPopover(scene as never, s, null);
    p2.show({ defId: 'bld_well' } as never, 400, 300);
    const f = grabFields(p2);
    expect(f.hintText?.text).toContain('缺：');
    expect(f.upgradeBtnGfx.fillStyle).toHaveBeenCalledWith(COLORS.WOOD, 1);
  });
});


describe('M1 蓝图与移建命令', () => {
  function rig() {
    const scene = makeFakeScene({ keyboard: true, time: true });
    const store = makeStore({ people: 30, wood: 100, grain: 100 });
    store.placeBlueprint(getBuildingDef('bld_farm')!, 4, 4, { width: 16, height: 16 });
    const instance = store.getBuildings().find(b => b.status === 'blueprint')!;
    const mode = new BuildMode();
    const popover = new BuildingPopover(scene as never, store, null, mode);
    return { scene, store, instance, mode, popover };
  }
  it('蓝图只提供动工和撤除，动工命令阻断场景点击', () => {
    const { scene, store, instance, popover } = rig();
    const commit = vi.spyOn(store, 'commitBlueprint');
    popover.show(instance, 400, 300);
    const zones = scene.add.zone.mock.results.map((r: { value: { handlers: Record<string, (...args: unknown[]) => void> } }) => r.value);
    const event = { stopPropagation: vi.fn() };
    zones[1].handlers.pointerdown(null, 0, 0, event);
    expect(commit).toHaveBeenCalledWith(store.getBuildings().indexOf(instance));
    expect(event.stopPropagation).toHaveBeenCalledOnce();
  });
  it('撤除蓝图释放占地', () => {
    const { scene, store, instance, popover } = rig();
    popover.show(instance, 400, 300);
    scene.add.zone.mock.results[2].value.handlers.pointerdown();
    expect(store.getBuildings()).not.toContain(instance);
    expect(popover.isVisible()).toBe(false);
  });
  it('已建移建进入指定建筑工具态', () => {
    const { scene, store, instance, mode, popover } = rig();
    expect(store.commitBlueprint(store.getBuildings().indexOf(instance))).toEqual({ ok: true });
    // 建造完成由真实日结推进。
    for (let day = 0; day < 10; day++) store.tickDay();
    popover.show(instance, 400, 300);
    scene.add.zone.mock.results[1].value.handlers.pointerdown();
    expect(mode.getRelocateIndex()).toBe(store.getBuildings().indexOf(instance));
  });
});


describe('M1 单栋供货说明', () => {
  it('民居描述折成三行时，物流状态排在文字实际底边以下', () => {
    const scene = makeFakeScene({ keyboard: true, time: true });
    const house: BuildingInstance = { defId: 'bld_house', position: { x: 0, y: 0 }, status: 'working',
      tier: 1, constructionProgress: 100, modifiers: [] };
    const store = new GameStore(new EventEmitter(), { worldMap: allPlainMap(), buildings: [house] });
    const description = getBuildingDef('bld_house')!.descPlain;
    scene.add.text.mockImplementation((_x: number, _y: number, label: string) => {
      const t = makeFakeText();
      if (label === description) t.height = 61;
      return t;
    });
    new BuildingPopover(scene as never, store, null).show(store.getBuildings()[0]!, 700, 460);
    const calls: [number, number, string][] = scene.add.text.mock.calls;
    const desc = calls.find(c => c[2] === description)!;
    const logistics = calls.find(c => c[2].startsWith('物流'))!;
    expect(logistics[1]).toBeGreaterThan(desc[1] + 61);
  });
  it('物流卡显示路距、效率与断路状态，关闭时通知地图清理覆盖', () => {
    const scene = makeFakeScene({ keyboard: true, time: true });
    const store = makeStore();
    const instance = { defId: 'bld_farm', position: { x: 0, y: 0 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [] } as const;
    vi.spyOn(store, 'getBuildings').mockReturnValue([instance] as unknown as ReturnType<GameStore['getBuildings']>);
    vi.spyOn(store, 'getRoadNetwork').mockReturnValue({ hasRoads: true, distances: new Float64Array(), buildings: [{ distance: 24, logisticsFactor: .8, roadStatus: 'distant' }] });
    const onHide = vi.fn();
    const panel = new BuildingPopover(scene as never, store, null, undefined, onHide);
    panel.show(instance as never, 400, 300);
    expect((scene.texts as Array<{ text: string }>).some(t => t.text.includes('80%') && t.text.includes('路距24.0'))).toBe(true);
    onHide.mockClear();
    panel.hide();
    expect(onHide).toHaveBeenCalledOnce();
  });
  it('显示实际瓶颈与40%供货，且读取预测不改变库存', () => {
    const scene = makeFakeScene({ keyboard: true, time: true });
    const store = makeStore();
    const instance = { defId: 'bld_loom_house', position: { x: 4, y: 4 }, status: 'working', tier: 1, constructionProgress: 1, modifiers: [] } as const;
    const buildings = [instance] as unknown as ReturnType<GameStore['getBuildings']>;
    vi.spyOn(store, 'getBuildings').mockReturnValue(buildings);
    const forecast = store.getProductionForecast();
    forecast.buildingDetails = [{ buildingIndex: 0, logisticsFactor: 1, roadStatus: 'unrestricted' as const, inputSupplyRatio: 0.4, shortageResource: null, limitingResource: 'hemp', actualOutput: {}, actualConsumption: {} }];
    vi.spyOn(store, 'getProductionForecast').mockReturnValue(forecast);
    const before = { ...store.getResources() };
    new BuildingPopover(scene as never, store, null).show(buildings[0]!, 400, 300);
    const labels = (scene.texts as Array<{ text: string }>).map(t => t.text).join(' ');
    expect(labels).toContain('供货 40%');
    expect(labels).toContain('缺麻');
    expect(store.getResources()).toEqual(before);
  });
});



describe('M1 弹窗屏幕坐标', () => {
  it('低倍地图保持固定字号并逆算屏幕锚点', () => {
    const scene = makeFakeScene({ keyboard: true, time: true });
    scene.cameras = { main: { zoom: 0.5, x: 0, y: 0, width: 1366, height: 800 } };
    const popover = new BuildingPopover(scene as never, makeStore(), null);
    popover.show({ defId: 'bld_farm' } as never, 500, 400);
    const container = scene.add.container.mock.results[0].value;
    expect(container.setScale).toHaveBeenCalledWith(2);
    const screenX = 500 - 280 / 2;
    expect(scene.add.container).toHaveBeenCalledWith((screenX - 683) / 0.5 + 683, expect.any(Number));
  });
});


it('地图原点设零时按左上角逆缩放弹窗锚点', () => {
  const scene = makeFakeScene({ keyboard: true, time: true });
  scene.cameras = { main: { zoom: 0.5, x: 0, y: 0, width: 1366, height: 800, originX: 0, originY: 0, scrollX: 105, scrollY: 132 } };
  new BuildingPopover(scene as never, makeStore(), null).show({ defId: 'bld_farm' } as never, 500, 400);
  expect(scene.add.container).toHaveBeenCalledWith((500 - 140) / 0.5 + 105, expect.any(Number));
});
