import { EventEmitter } from 'eventemitter3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GameScene } from '../GameScene';
import { BuildMode } from '../../state/buildMode';
import { GameStore, STATE_EVENTS, type IEventEmitter } from '../../state/gameStore';
import { SPEED_MS_PER_DAY } from '../../state/timeSystem';
import { getBuildingDef } from '../../data/buildingRegistry';
import { REGISTRY_KEYS } from '../../ui/registry';
import { sceneClassMock } from '../../ui/__tests__/fakeScene';

vi.mock('phaser', async () => (await import('../../ui/__tests__/fakeScene')).makePhaserMock());

const bounds = { width: 16, height: 16 };
const farm = getBuildingDef('bld_farm')!;
class MapView {
  getDimensions = () => bounds;
  screenToGrid = (x: number, y: number) => ({ x, y });
  setPanelLayoutSource = vi.fn();
  setSeasonTint = vi.fn();
  setHoverPreview = vi.fn();
  setRoadPreview = vi.fn();
  setDemolitionPreview = vi.fn();
  setLogisticsCoverage = vi.fn();
  rerenderRoads = vi.fn();
  rerenderBuildings = vi.fn();
  pulseBuildingPlacement = vi.fn();
  pulseBuildingCompleted = vi.fn();
  floatTextAtTile = vi.fn();
  setProductionDetails = vi.fn();
  ensureFittedToViewport = vi.fn();
  getMapZoom = () => 0.5;
  setMapZoom = vi.fn();
  captureCameraView = vi.fn();
  restoreCameraView = vi.fn();
  panBy = vi.fn();
  updateTraffic = vi.fn();
  destroy = vi.fn();
}
vi.mock('../../render/MapRenderer', () => ({ get MapRenderer() { return MapView; }, MAP_ZOOM_STEP_FACTOR: 1.2 }));

function setup(grade = 0) {
  const store = new GameStore(new EventEmitter() as unknown as IEventEmitter, {
    grade,
    worldMap: { ...bounds, resourceNodes: [], seed: 0,
      tiles: Array.from({ length: 256 }, () => ({ terrain: 'plain', buildable: true })) },
    buildings: [{ defId: farm.id, position: { x: 0, y: 0 }, status: 'working',
      modifiers: [], tier: 1, constructionProgress: 100 }],
    resources: {}, populationClasses: { farmer: 30, worker: 0, soldier: 0, scholar: 0 },
  });
  const mode = new BuildMode();
  const scene = new GameScene();
  const pointer = { x: 500, y: 300, worldX: 0, worldY: 0, event: { shiftKey: false },
    leftButtonDown: () => true, rightButtonDown: () => false, updateWorldPoint: vi.fn() };
  const keyboard = new EventEmitter();
  const input = Object.assign(new EventEmitter(), { keyboard, activePointer: pointer });
  Object.assign(scene, { input });
  scene.scene.isActive = () => true;
  scene.registry.set(REGISTRY_KEYS.store, store);
  scene.registry.set(REGISTRY_KEYS.buildMode, mode);
  scene.create();
  const map = scene.registry.get(REGISTRY_KEYS.mapRenderer) as MapView;
  function point(event: string, x: number, shift = false) {
    pointer.worldX = x;
    pointer.event.shiftKey = shift;
    input.emit(event, pointer);
  }
  return { scene, keyboard, mode, map, store, point, pointer, input };
}

describe('GameScene 建造工具接线', () => {
  beforeEach(() => sceneClassMock.registryStore.clear());

  it.each([
    ['bld_water_mill', '占地须与河道共用一条边。'],
    ['bld_tin_mine', '选址要求：占地含丘陵，或距有存量的石脉不超过2格。'],
  ])('explains the terrain requirement when placing %s on unsuitable plain', (id, guidance) => {
    const { scene, point, mode, store } = setup();
    const show = vi.fn();
    scene.registry.set(REGISTRY_KEYS.toast, { show });
    mode.select(getBuildingDef(id)!);
    mode.setBlueprint(true);
    point('pointerdown', 5);
    expect(show).toHaveBeenLastCalledWith(expect.stringContaining(guidance), 'error');
    expect(store.getBuildings()).toHaveLength(1);

    // On unsuitable terrain the site check comes before occupancy; use a farm for the control.
    mode.select(farm);
    point('pointerdown', 0);
    expect(show).toHaveBeenLastCalledWith('此处已有建筑或道路', 'error');
    expect(store.getBuildings()).toHaveLength(1);
  });

  it('道路报价与光标同步，撤回快捷键避开遮罩、拖动和普通浏览', () => {
    const { scene, keyboard, point, mode, store } = setup();
    const panel = { undoRoad: vi.fn(), setRoadPreview: vi.fn() };
    scene.registry.set(REGISTRY_KEYS.buildPanel, panel);
    const key = { ctrlKey: true, preventDefault: vi.fn() };
    keyboard.emit('keydown-Z', key);
    mode.enterRoad(2);
    store.addResource('stone', 4);
    point('pointerdown', 4);
    point('pointermove', 6);
    expect(panel.setRoadPreview).toHaveBeenLastCalledWith(expect.objectContaining({ changed: 3, missing: 2, stoneCost: 6 }));
    keyboard.emit('keydown-Z', key);
    store.addResource('stone', 2);
    scene.update(0, 16);
    expect(panel.setRoadPreview).toHaveBeenLastCalledWith(expect.objectContaining({ ok: true, treasury: 6 }));
    point('pointerup', 6);
    expect(panel.setRoadPreview).toHaveBeenLastCalledWith(null);
    keyboard.emit('keydown-Z', { ...key, repeat: true });
    keyboard.emit('keydown-Z', { ...key, shiftKey: true });
    keyboard.emit('keydown-Z', { ...key, ctrlKey: false });
    let visible = true;
    scene.registry.set(REGISTRY_KEYS.settingsPanel, { isVisible: () => visible });
    keyboard.emit('keydown-Z', key);
    expect(panel.undoRoad).not.toHaveBeenCalled();
    visible = false;
    point('pointerdown', 8);
    scene.input.activePointer.leftButtonDown = () => false;
    scene.update(17, 16); // the UI consumed the release over a control
    keyboard.emit('keydown-Z', key);
    expect(panel.undoRoad).toHaveBeenCalledOnce();
    point('pointerup', 11);
    expect(store.getWorldMap().getRoad(8, 0)).toBe(0);
    expect(key.preventDefault).toHaveBeenCalledOnce();
    scene.shutdown();
    expect(keyboard.listenerCount('keydown-Z')).toBe(0);
  });

  it('拆除前显示与点击命中一致的地块，离开或取消时清除提示', () => {
    const { scene, point, keyboard, map, mode, store } = setup();
    const remove = vi.spyOn(store, 'removeBuilding').mockImplementation(() => false);
    const target = store.getBuildings()[0];
    mode.enterDemolish();
    point('pointermove', 0);
    point('pointermove', 0);
    expect(map.setDemolitionPreview).toHaveBeenCalledExactlyOnceWith(target);
    expect(remove).not.toHaveBeenCalled();
    point('pointerdown', 0);
    expect(remove).toHaveBeenCalledExactlyOnceWith(target);
    point('pointermove', 9);
    expect(map.setHoverPreview).toHaveBeenLastCalledWith(null);
    point('pointermove', 0);
    expect(map.setDemolitionPreview).toHaveBeenCalledTimes(2);
    keyboard.emit('keydown-ESC');
    expect(map.setHoverPreview).toHaveBeenLastCalledWith(null);
    expect(mode.isDemolish()).toBe(false);
    scene.shutdown();
  });

  it('浮动图例挡住地图时不显示预览、不拆除、不缩放；移开后恢复命中', () => {
    const { scene, point, input, pointer, map, mode, store } = setup();
    let covered = false;
    scene.registry.set(REGISTRY_KEYS.legend, { coversMapPoint: () => covered });
    const remove = vi.spyOn(store, 'removeBuilding').mockImplementation(() => false);
    mode.enterDemolish();
    point('pointermove', 0);
    expect(map.setDemolitionPreview).toHaveBeenCalledOnce();
    covered = true;
    scene.update(0, 16);
    expect(map.setHoverPreview).toHaveBeenLastCalledWith(null);
    point('pointerdown', 0);
    input.emit('wheel', pointer, [], 0, -110);
    expect(remove).not.toHaveBeenCalled();
    expect(map.setMapZoom).not.toHaveBeenCalled();
    covered = false;
    point('pointermove', 0);
    point('pointerdown', 0);
    expect(remove).toHaveBeenCalledExactlyOnceWith(store.getBuildings()[0]);
    expect(map.setDemolitionPreview).toHaveBeenCalledTimes(2);
    scene.shutdown();
  });

  it('经营面板遮挡选址时暂停预览和拾取，Esc 只关前台，恢复原地选址', () => {
    const { scene, pointer, point, input, keyboard, map, mode, store } = setup();
    mode.setBlueprint(true);
    mode.select(farm);
    point('pointermove', 4);
    expect(map.setHoverPreview).toHaveBeenLastCalledWith(expect.objectContaining({ gridX: 4 }));
    let visible = true;
    const toggle = vi.fn(() => { visible = !visible; });
    scene.registry.set(REGISTRY_KEYS.populationPanel, { isVisible: () => visible, toggle });
    scene.update(0, 16);
    expect(map.setHoverPreview).toHaveBeenLastCalledWith(null);
    map.setHoverPreview.mockClear();
    pointer.updateWorldPoint.mockClear();
    point('pointermove', 5);
    point('pointerdown', 5);
    input.emit('wheel', pointer, [], 0, -110);
    keyboard.emit('keydown-Q');
    expect(pointer.updateWorldPoint).not.toHaveBeenCalled();
    expect(map.setMapZoom).not.toHaveBeenCalled();
    expect(map.setHoverPreview).not.toHaveBeenCalled();
    expect(store.getBuildings()).toHaveLength(1);
    keyboard.emit('keydown-ESC');
    keyboard.emit('keydown-ESC', { repeat: true });
    expect(toggle).toHaveBeenCalledOnce();
    expect(mode.getSelected()).toBe(farm);
    scene.update(17, 16);
    expect(map.setHoverPreview).toHaveBeenLastCalledWith(expect.objectContaining({ gridX: 5 }));
    keyboard.emit('keydown-ESC');
    expect(mode.getSelected()).toBeNull();
    scene.shutdown();
  });

  it('软暂停弹出时撤除未落地的拖动，不关下层面板、不取消工具', () => {
    const { scene, point, keyboard, map, mode, store } = setup();
    mode.enterRoad(1);
    point('pointerdown', 5);
    point('pointermove', 7);
    const toggle = vi.fn();
    scene.registry.set(REGISTRY_KEYS.productionPanel, { isVisible: () => true, toggle });
    store.requestPause('testModal');
    scene.update(0, 16);
    keyboard.emit('keydown-ESC');
    expect(toggle).not.toHaveBeenCalled();
    expect(mode.isRoad()).toBe(true);
    expect(map.setRoadPreview).toHaveBeenLastCalledWith(null);
    store.releasePause('testModal');
    scene.registry.set(REGISTRY_KEYS.productionPanel, undefined);
    point('pointerup', 7);
    expect(store.getWorldMap().getRoad(5, 0)).toBe(0);
    scene.shutdown();
  });

  it('中键单次移动也按完整位移平移，从面板滑入和窗外释放后均不接管指针', () => {
    const { scene, pointer, point, map } = setup();
    Object.assign(pointer, { leftButtonDown: () => false, middleButtonDown: () => true });
    point('pointerdown', 1);
    pointer.x += 85;
    pointer.y += 60;
    point('pointermove', 2);
    expect(map.panBy).toHaveBeenCalledWith(85, 60);
    point('pointerupoutside', 2);
    point('pointermove', 3);
    point('pointermove', 4);
    pointer.x = 12;
    point('pointerdown', 1);
    pointer.x = 600;
    point('pointermove', 2);
    pointer.x = 612;
    point('pointermove', 3);
    expect(map.panBy).toHaveBeenCalledOnce();
    scene.shutdown();
  });

  it('纯横向滚动及无效滚动不缩放，纵向仍锚定指针', () => {
    const { scene, pointer, map, input } = setup();
    input.emit('wheel', pointer, [], 120, 0);
    input.emit('wheel', pointer, [], 0, NaN);
    expect(map.setMapZoom).not.toHaveBeenCalled();
    input.emit('wheel', pointer, [], 0, -110);
    expect(map.setMapZoom).toHaveBeenCalledWith(0.6, pointer.x, pointer.y);
    scene.shutdown();
  });

  it('多栋完工和换季同帧只重画一次，保留每栋反馈并跳过已移除项', () => {
    const { scene, store, map } = setup();
    const buildings = Array.from({ length: 12 }, (_, i) => ({
      ...store.getBuildings()[0]!, position: { x: i % 4 * 3, y: Math.floor(i / 4) * 3 },
    }));
    vi.spyOn(store, 'getBuildings').mockReturnValue(buildings);
    vi.spyOn(store, 'tickDay').mockImplementation(() => {
      for (const b of buildings) store.emit(STATE_EVENTS.BUILDING_COMPLETED, b);
      store.emit(STATE_EVENTS.BUILDING_COMPLETED, { ...buildings[0]! });
      store.emit(STATE_EVENTS.SEASON_TICK, { season: 1, year: 0, seasonName: '夏' });
    });
    map.rerenderBuildings.mockClear();
    store.setSpeed(1);
    store.setPaused(false);
    scene.update(0, SPEED_MS_PER_DAY[1]);
    expect(map.rerenderBuildings).toHaveBeenCalledOnce();
    expect(map.setSeasonTint).toHaveBeenLastCalledWith(1, false);
    expect(map.pulseBuildingCompleted).toHaveBeenCalledTimes(12);
    expect(map.floatTextAtTile).toHaveBeenCalledTimes(12);
    expect(map.rerenderBuildings.mock.invocationCallOrder[0]!).toBeLessThan(map.pulseBuildingCompleted.mock.invocationCallOrder[0]!);
    scene.update(0, 16);
    expect(map.rerenderBuildings).toHaveBeenCalledOnce();
    scene.shutdown();
  });

  it('读档清除原局的半日进度，换邑保留同局进度', () => {
    const { scene, store } = setup();
    const half = SPEED_MS_PER_DAY[1] / 2;
    store.setSpeed(1);
    store.setPaused(false);
    scene.update(0, half);
    store.replaceState(structuredClone(store.getState()));
    scene.update(0, half);
    expect(store.getCurrentDay()).toBe(0);
    store.emit(STATE_EVENTS.SETTLEMENT_SWITCHED, { from: 'capital', to: 'mining_town' });
    scene.update(0, half);
    expect(store.getCurrentDay()).toBe(1);
    scene.shutdown();
  });

  it('每帧传入真实暂停态，读档销毁旧图层后由新图层接手', () => {
    const { scene, store, map } = setup();
    store.setPaused(true);
    scene.update(0, 17);
    expect(map.updateTraffic).toHaveBeenLastCalledWith(17, true);
    store.replaceState(structuredClone(store.getState()));
    const replacement = scene.registry.get(REGISTRY_KEYS.mapRenderer) as MapView;
    expect(map.destroy).toHaveBeenCalledOnce();
    expect(replacement).not.toBe(map);
    store.setPaused(false);
    scene.update(17, 16);
    expect(replacement.updateTraffic).toHaveBeenLastCalledWith(16, false);
    expect(map.updateTraffic).toHaveBeenCalledOnce();
    scene.shutdown();
    expect(replacement.destroy).toHaveBeenCalledOnce();
  });

  it('道路拖拽只在松开时原子落地，面板松开和 Esc 取消', () => {
    const { scene, mode, map, store, point, pointer, keyboard } = setup();
    mode.enterRoad(1);
    point('pointerdown', 4);
    pointer.worldY = 2;
    point('pointermove', 7);
    expect(store.getWorldMap().getRoad(4, 0)).toBe(0);
    expect(map.setRoadPreview).toHaveBeenLastCalledWith({ valid: true, cells: [
      { x: 4, y: 0 }, { x: 5, y: 0 }, { x: 6, y: 0 }, { x: 7, y: 0 }, { x: 7, y: 1 }, { x: 7, y: 2 },
    ] });
    point('pointerup', 7);
    expect(store.getWorldMap().getRoad(7, 1)).toBe(1);
    expect(map.rerenderRoads).toHaveBeenCalledOnce();
    expect(mode.isRoad()).toBe(true);
    point('pointerdown', 10);
    pointer.y = 0;
    point('pointerup', 12);
    expect(store.getWorldMap().getRoad(10, 2)).toBe(0);
    pointer.y = 300;
    point('pointerdown', 10);
    keyboard.emit('keydown-ESC');
    point('pointerup', 12);
    expect(store.getWorldMap().getRoad(10, 2)).toBe(0);
    scene.shutdown();
    store.placeRoadBatch([{ x: 12, y: 4 }], 1);
    expect(map.rerenderRoads).toHaveBeenCalledOnce();
  });

  it('农田预览随供粮变化重算，同一格仅移动鼠标不重复计算', () => {
    const { mode, point, map, store } = setup();
    mode.setBlueprint(true);
    mode.select(farm);
    const preview = vi.spyOn(store, 'previewFarmYield');
    point('pointermove', 4);
    point('pointermove', 4);
    expect(preview).toHaveBeenCalledOnce();
    const first = map.setHoverPreview.mock.lastCall![0].farmYield.output;
    store.addResource('grain', 1);
    point('pointermove', 4);
    expect(preview).toHaveBeenCalledTimes(2);
    expect(map.setHoverPreview.mock.lastCall![0].farmYield.output).toBeGreaterThan(first);
  });

  it('蓝图忽略用料，Shift 连放保留预览，普通点击放置后清除', () => {
    const { mode, point, map, store } = setup();
    mode.setBlueprint(true);
    mode.select(farm);
    point('pointermove', 4);
    expect(map.setHoverPreview).toHaveBeenLastCalledWith(expect.objectContaining({ valid: true, defId: farm.id }));
    point('pointerdown', 4, true);
    expect(map.setHoverPreview).toHaveBeenLastCalledWith(expect.objectContaining({ valid: false }));
    expect(mode.isBlueprint()).toBe(true);
    point('pointerdown', 8);
    expect(mode.isActive()).toBe(false);
    expect(map.setHoverPreview).toHaveBeenLastCalledWith(null);
    expect(map.pulseBuildingPlacement).toHaveBeenCalledTimes(2);
    expect(store.getBuildings().map(b => b.status)).toEqual(['working', 'blueprint', 'blueprint']);
  });

  it('移建点选源建筑，非法新址保留选择，成功后脉冲并回到空闲', () => {
    const { mode, point, map, store } = setup();
    mode.enterRelocate();
    point('pointerdown', 0);
    expect(mode.getRelocateIndex()).toBe(0);
    point('pointermove', -1);
    expect(map.setHoverPreview).toHaveBeenLastCalledWith(expect.objectContaining({ valid: false, ignoreIndex: 0 }));
    point('pointerdown', -1);
    expect(mode.getRelocateIndex()).toBe(0);
    point('pointerdown', 5);
    expect(mode.isRelocating()).toBe(false);
    expect(map.setHoverPreview).toHaveBeenLastCalledWith(null);
    expect(store.getBuildings()[0]?.position).toEqual({ x: 5, y: 0 });
    expect(map.pulseBuildingPlacement).toHaveBeenCalledWith(store.getBuildings()[0]);
  });

  it('Q 从多格建筑取样，面板上方点击不落地，Esc 清预览', () => {
    const { keyboard, mode, point, pointer, map, store } = setup();
    point('pointermove', 1);
    keyboard.emit('keydown-Q');
    expect(mode.getSelected()).toBe(farm);
    store.addResource('wood', 100);
    point('pointermove', 5);
    expect(map.setHoverPreview).toHaveBeenLastCalledWith(expect.objectContaining({ valid: true }));
    pointer.y = 0;
    point('pointerdown', 5);
    expect(store.getBuildings()).toHaveLength(1);
    keyboard.emit('keydown-ESC');
    expect(map.setHoverPreview).toHaveBeenLastCalledWith(null);
  });

  it('读档结束当前工具，按载入的地图重建选址预览', () => {
    const { scene, mode, point, store, map } = setup();
    mode.setBlueprint(true);
    mode.select(farm);
    point('pointermove', 5);
    const save = structuredClone(store.getState());
    save.worldMap.tiles[5] = { terrain: 'river', buildable: false };
    store.replaceState(save);
    expect(mode.isActive()).toBe(false);
    expect(map.destroy).toHaveBeenCalledOnce();
    const loadedMap = scene.registry.get(REGISTRY_KEYS.mapRenderer) as MapView;
    expect(loadedMap).not.toBe(map);
    mode.setBlueprint(true);
    mode.select(farm);
    point('pointermove', 5);
    expect(loadedMap.setHoverPreview).toHaveBeenLastCalledWith(expect.objectContaining({ valid: false }));
  });

  it('正常营建扣料，资源变动帧末只刷新一次供货徽章，shutdown 后解绑', () => {
    const { scene, mode, point, store, map } = setup();
    store.addResource('wood', 100);
    mode.select(farm);
    point('pointerdown', 5);
    expect(store.getBuildings()[1]?.status).toBe('constructing');
    expect(mode.getSelected()).toBeNull();
    scene.update(0, 0);
    expect(map.setProductionDetails).toHaveBeenCalledWith(store.getBuildings(), store.getProductionForecast().buildingDetails);
    scene.update(0, 0);
    expect(map.setProductionDetails).toHaveBeenCalledTimes(1);
    scene.shutdown();
    store.placeBlueprint(farm, 8, 0, bounds);
    expect(map.pulseBuildingPlacement).toHaveBeenCalledTimes(1);
  });

  it('remembers each settlement view during one game and forgets it after loading', () => {
    const { scene, store, map } = setup(2);
    const currentMap = () => scene.registry.get(REGISTRY_KEYS.mapRenderer) as MapView;
    const capital = { x: 110.5, y: 122.75, zoom: 1.2, fitAll: false };
    const mine = { x: 91.25, y: 105.5, zoom: 0.7, fitAll: false };
    map.captureCameraView.mockReturnValue(capital);
    expect(store.switchSettlement('mining_town')).toBe(true);
    expect(currentMap().restoreCameraView).not.toHaveBeenCalled();
    currentMap().captureCameraView.mockReturnValue(mine);
    expect(store.switchSettlement('capital')).toBe(true);
    expect(currentMap().restoreCameraView).toHaveBeenCalledWith(capital);
    expect(store.switchSettlement('mining_town')).toBe(true);
    expect(currentMap().restoreCameraView).toHaveBeenCalledWith(mine);

    store.replaceState(structuredClone(store.getState()));
    expect(store.switchSettlement('capital')).toBe(true);
    expect(currentMap().restoreCameraView).not.toHaveBeenCalled();
  });
});
