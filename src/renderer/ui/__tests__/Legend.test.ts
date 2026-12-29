// c918-23（三批储备启用）：Legend 钉桩——条目渲染、折叠切换、空数据容错、destroy。
// store 用真实 GameStore；scene 全 fake（同 HUD/PopulationPanel 模式）。
// c919-01：fake builders 五件收口至共享脚手架 ./fakeScene；补落空数据容错两条
//（折叠态零条目渲染断言＋drawSection 空行数组，c918-23 遗留段点名项）。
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

import { Legend } from '../Legend';

function legendGesture(legend: Legend) {
  const { handlers } = (legend as unknown as {
    toggleZone: { handlers: Record<string, (pointer: { button: number; downTime: number }) => void> };
  }).toggleZone;
  const down = (pointer: { button: number; downTime: number }) => handlers.pointerdown?.(pointer);
  const up = (pointer: { button: number; downTime: number }) => handlers.pointerup?.(pointer);
  const leave = (pointer: { button: number; downTime: number }) => handlers.pointerout?.(pointer);
  const click = () => {
    const p = { button: 0, downTime: 1 };
    down(p);
    up(p);
  };
  return { down, up, leave, click };
}

describe('Legend', () => {
  let scene: ReturnType<typeof makeFakeScene>;
  let store: GameStore;
  let legend: Legend;

  beforeEach(() => {
    scene = makeFakeScene({ cameras: true });
    store = makeStore();
    legend = new Legend(scene as never, store);
  });

  it('构造：图例容器/背景/行文本装配完成', () => {
    expect(scene.add.container).toHaveBeenCalled();
    expect(scene.add.graphics).toHaveBeenCalled();
    expect(legend).toBeDefined();
  });

  it('物产图例画三种与地图同样的形状，地形仍用色块', () => {
    const rows = (legend as unknown as { rowsGfx: { fillPoints: ReturnType<typeof vi.fn>; fillRect: ReturnType<typeof vi.fn> } }).rowsGfx;
    expect(rows.fillRect).toHaveBeenCalledTimes(5);
    expect(rows.fillPoints.mock.calls.map(([points]) => points.length)).toEqual([3, 3, 4, 4, 8, 8]);
  });

  it('折叠切换：toggleZone pointerup 两次翻转回原位（layout 不崩）', () => {
    const { click } = legendGesture(legend);
    const expanded = legend.getMapBounds();
    click();
    expect(legend.getMapBounds()?.h).toBe(28);
    click();
    expect(legend.getMapBounds()).toEqual(expanded);
  });

  it('labels the map legend control with the action available in each state', () => {
    const action = (legend as unknown as { toggleLabel: { setText: ReturnType<typeof vi.fn> } }).toggleLabel;
    expect(action.setText).toHaveBeenLastCalledWith('收起');
    legendGesture(legend).click();
    expect(action.setText).toHaveBeenLastCalledWith('展开');
    legendGesture(legend).click();
    expect(action.setText).toHaveBeenLastCalledWith('收起');
  });

  it('requires a fresh primary press on the legend heading before toggling', () => {
    const { down, up, leave, click } = legendGesture(legend);
    const bounds = legend.getMapBounds();
    const primary = { button: 0, downTime: 2 };
    const right = { button: 2, downTime: 3 };
    up(primary); // a map drag ended on the heading
    down(right);
    up(right);
    down(primary);
    leave(primary);
    up(primary);
    down(primary);
    primary.downTime++;
    up(primary);
    expect(legend.getMapBounds()).toEqual(bounds);
    click();
    expect(legend.getMapBounds()?.h).toBe(28);
  });

  it('地图命中区域跟随图例本体、折叠态和销毁', () => {
    const toggle = legendGesture(legend).click;
    expect(legend.coversMapPoint(320, 650)).toBe(true);
    toggle();
    expect(legend.coversMapPoint(320, 650)).toBe(false);
    expect(legend.coversMapPoint(320, 775)).toBe(true);
    expect(legend.coversMapPoint(600, 775)).toBe(false);
    legend.destroy();
    expect(legend.coversMapPoint(320, 775)).toBe(false);
  });

  it('空数据容错：折叠态零图例条目渲染（rowTexts 全隐藏＋rowsGfx 清空）', () => {
    const handler = legendGesture(legend).click;
    const rowTexts = (legend as unknown as { rowTexts: Array<{ setVisible: ReturnType<typeof vi.fn> }> }).rowTexts;
    expect(rowTexts.length).toBeGreaterThan(0);
    const rowsGfx = (legend as unknown as { rowsGfx: { clear: ReturnType<typeof vi.fn> } }).rowsGfx;
    const clearsBefore = rowsGfx.clear.mock.calls.length;
    handler(); // 折叠 → layout 早退：条目全部不渲染
    for (const t of rowTexts) {
      const hides = t.setVisible.mock.calls.filter((c: unknown[]) => c[0] === false);
      expect(hides.length).toBeGreaterThan(0);
    }
    expect(rowsGfx.clear.mock.calls.length).toBeGreaterThan(clearsBefore);
  });

  it('空数据容错：drawSection 空行数组零填充不崩（!row 守卫）', () => {
    const rowsGfx = (legend as unknown as { rowsGfx: { fillRect: ReturnType<typeof vi.fn> } }).rowsGfx;
    const fillsBefore = rowsGfx.fillRect.mock.calls.length;
    const drawSection = (legend as unknown as {
      drawSection: (title: string, startY: number, rows: ReadonlyArray<unknown>, textIdxBase: number) => number;
    }).drawSection;
    expect(() => drawSection.call(legend, '— 空 —', 40, [], 0)).not.toThrow();
    expect(rowsGfx.fillRect.mock.calls.length).toBe(fillsBefore);
  });

  it('destroy：解绑 store 事件并销毁容器/图形/文本', () => {
    const offSpy = vi.spyOn(store, 'off');
    legend.destroy();
    expect(offSpy.mock.calls.length).toBeGreaterThan(0);
  });
});
