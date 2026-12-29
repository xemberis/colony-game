// c920-05：ZoomControl characterization——三按钮回调（in/out/reset）对注入 renderer 的
// 调用与方向；renderer 缺失时静默。递归 Proxy stub 撑过 Phaser 依赖，零生产码改动。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ZoomControl } from '../ZoomControl';


type AnyRec = Record<string, any>;

function makeStub(): any {
  const proxy: any = new Proxy(function () {}, {
    get: (_t, p) => {
      if (p === Symbol.iterator) return function* () {};
      if (p === Symbol.toPrimitive) return () => 0;
      if (p === 'length') return 0;
      return proxy;
    },
    apply: () => proxy,
  });
  return proxy;
}

/** 抓 createBtn 的 zone.on('pointerup') 回调：btnZoomIn/Out/Reset 各一条。 */
function makeZoomControl(renderer: any) {
  const captured: Record<string, () => void> = {};
  const gestures: Record<string, Record<string, (...args: any[]) => void>> = {};
  let label = '';
  const initialLabels: string[] = [];
  const scene: AnyRec = {};
  scene.add = new Proxy({}, {
    get: (_t, p) => (...args: unknown[]) => {
      if (p === 'text' && typeof args[2] === 'string') initialLabels.push(args[2]);
      const el: AnyRec = { add: vi.fn(), destroy: vi.fn(), setVisible: vi.fn(), clear: vi.fn(), fillStyle: vi.fn(), fillRect: vi.fn(), lineStyle: vi.fn(), strokeRect: vi.fn(), setPosition: vi.fn() };
      el.setDepth = () => el;
      el.setOrigin = () => el;
      el.setInteractive = () => el;
      el.setText = (t: string) => { label = t; };
      const handlers: Record<string, (...args: any[]) => void> = {};
      el.on = (ev: string, fn: (...args: any[]) => void) => {
        const previous = handlers[ev];
        handlers[ev] = (...args) => { previous?.(...args); fn(...args); };
        // zone 的 pointerup＝按钮回调；按 create 顺序标 in/out/reset
        if (ev === 'pointerup') {
          const key = captured.btnZoomIn === undefined ? 'btnZoomIn'
            : captured.btnZoomOut === undefined ? 'btnZoomOut' : 'btnReset';
          gestures[key] = handlers;
          captured[key] = () => {
            const pointer = { button: 0, downTime: 1 };
            handlers.pointerdown?.(pointer);
            handlers.pointerup?.(pointer);
          };
        }
        return el;
      };
      return el;
    },
  });
  scene.cameras = { main: { width: 1366, height: 800 } };
  scene.time = { addEvent: vi.fn() };
  const store = { on: vi.fn(), off: vi.fn() };
  const getRenderer = vi.fn(() => renderer);
  const control = new ZoomControl(scene as never, store as never, getRenderer);
  return { captured, gestures, getRenderer, scene, control, initialLabels, label: () => label };
}

describe('ZoomControl characterization（c920-05）', () => {
  it('zoom in：setMapZoom(当前 × STEP)', () => {
    const renderer = { getMapZoom: () => 1.0, setMapZoom: vi.fn(), getMinZoom: () => 0.5, getMaxZoom: () => 4 };
    const { captured } = makeZoomControl(renderer);
    captured.btnZoomIn!();
    const factor = renderer.setMapZoom.mock.calls[0]![0] as number;
    expect(factor).toBeGreaterThan(1);   // ×STEP（1.2）
  });

  it('zoom out：setMapZoom(当前 ÷ STEP)', () => {
    const renderer = { getMapZoom: () => 2.0, setMapZoom: vi.fn(), getMinZoom: () => 0.5, getMaxZoom: () => 4 };
    const { captured } = makeZoomControl(renderer);
    captured.btnZoomOut!();
    // 除以 STEP 后回读：与 in 的乘数互为逆（1.2 × / ÷ 互逆）
    expect(renderer.setMapZoom).toHaveBeenCalledWith(2.0 / 1.2);
  });

  it('reset：调 resetView（不碰 setMapZoom）', () => {
    const renderer = { getMapZoom: () => 2.0, setMapZoom: vi.fn(), resetView: vi.fn(), getMinZoom: () => 0.5, getMaxZoom: () => 4 };
    const { captured } = makeZoomControl(renderer);
    captured.btnReset!();
    expect(renderer.resetView).toHaveBeenCalledTimes(1);
    expect(renderer.setMapZoom).not.toHaveBeenCalled();
  });

  it('names the reset action instead of relying on an unexplained target symbol', () => {
    const { initialLabels } = makeZoomControl(null);
    expect(initialLabels[3]).toBe('复位');
  });

  it('ignores releases from map drags, right clicks and canceled presses', () => {
    const renderer = { getMapZoom: () => 1, setMapZoom: vi.fn(), getMinZoom: () => 0.5, getMaxZoom: () => 4 };
    const { gestures, captured } = makeZoomControl(renderer);
    const plus = gestures.btnZoomIn!;
    const pointer = { button: 0, downTime: 1 };
    plus.pointerup?.(pointer);
    const right = { button: 2, downTime: 2 };
    plus.pointerdown?.(right);
    plus.pointerup?.(right);
    plus.pointerdown?.(pointer);
    plus.pointerout?.(pointer);
    plus.pointerup?.(pointer);
    expect(renderer.setMapZoom).not.toHaveBeenCalled();
    captured.btnZoomIn!();
    expect(renderer.setMapZoom).toHaveBeenCalledOnce();
  });

  it('distinguishes adjacent far zoom steps without changing near or limit captions', () => {
    let zoom = 0.17;
    const renderer = {
      getMapZoom: () => zoom,
      setMapZoom: (next: number) => { zoom = next; },
      getMinZoom: () => 0.08,
      getMaxZoom: () => 2,
    };
    const { captured, control, label } = makeZoomControl(renderer);
    expect(label()).toBe('×0.17');
    captured.btnZoomIn!();
    expect(label()).toBe('×0.20');
    zoom = 0.08;
    control.layout();
    expect(label()).toBe('×0.08（最远）');
    zoom = 0.58;
    control.layout();
    expect(label()).toBe('×0.6');
    zoom = 2;
    control.layout();
    expect(label()).toBe('×2.0（最近）');
  });

  it('covers the numeric label and padding, updates with resize, and clears on destroy', () => {
    const { scene, control } = makeZoomControl(null);
    expect(control.coversMapPoint(1250, 780)).toBe(true);
    expect(control.coversMapPoint(1318, 780)).toBe(false);
    expect(control.coversMapPoint(1250, 788)).toBe(false);
    scene.cameras.main = { width: 1500, height: 900 };
    control.layout();
    expect(control.coversMapPoint(1250, 780)).toBe(false);
    expect(control.coversMapPoint(1400, 880)).toBe(true);
    control.destroy();
    expect(control.coversMapPoint(1400, 880)).toBe(false);
  });

  it('renderer 为 null：三按钮全部静默（不抛不调）', () => {
    const { captured, getRenderer } = makeZoomControl(null);
    expect(getRenderer).toBeDefined();
    expect(() => captured.btnZoomIn!()).not.toThrow();
    expect(() => captured.btnZoomOut!()).not.toThrow();
    expect(() => captured.btnReset!()).not.toThrow();
  });
});
