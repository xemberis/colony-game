// 实际触发音量条、静音键与遮罩上的事件监听器，设置存储由 mock 隔离。
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('phaser', async () => {
  const mod = await import('../../ui/__tests__/fakeScene');
  return mod.makePhaserMock() as never;
});
import { SettingsPanel } from '../SettingsPanel';

type AnyRec = Record<string, any>;

vi.mock('../settingsStore', () => ({
  getAudioSettings: vi.fn(() => ({ bgmVolume: 60, sfxVolume: 80, muted: false })),
  setBgmVolume: vi.fn(),
  setSfxVolume: vi.fn(),
  toggleMuted: vi.fn(),
}));

import * as settingsStore from '../settingsStore';

function makePanel() {
  const scene: AnyRec = { scale: { width: 1366, height: 800 } };
  scene.add = new Proxy({}, {
    get: () => (x = 0, y = 0) => {
      const el: AnyRec = {
        x, y, handlers: {},
        add: vi.fn(), clear: vi.fn(), fillStyle: vi.fn(), fillRect: vi.fn(),
        lineStyle: vi.fn(), strokeRect: vi.fn(), setPosition: vi.fn((left: number, top: number) => {
          el.x = left;
          el.y = top;
        }),
        setInteractive: () => el, on: (name: string, fn: unknown) => { el.handlers[name] = fn; },
        setText: vi.fn(), setVisible: () => el,
        setDepth: () => el, setOrigin: () => el, setScrollFactor: () => el,
      };
      return el;
    },
  });
  const panel = new SettingsPanel(scene as never);
  return { panel, scene };
}

describe('SettingsPanel characterization（c920-09）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('toggle 开关：visible 翻转（show 后 hide）', () => {
    const { panel } = makePanel();
    expect(panel.isVisible()).toBe(false);
    panel.toggle();
    expect(panel.isVisible()).toBe(true);
    panel.toggle();
    expect(panel.isVisible()).toBe(false);
  });

  it('show 读取存储值，调整窗口时居中并重画全屏遮罩', () => {
    const { panel, scene } = makePanel();
    panel.show();
    expect(settingsStore.getAudioSettings).toHaveBeenCalledTimes(1);
    expect(panel['bgmValue'].setText).toHaveBeenCalledWith('60%');
    expect(panel['sfxValue'].setText).toHaveBeenCalledWith('80%');
    scene.scale.width = 1920;
    scene.scale.height = 1080;
    panel.layout();
    expect(panel['container'].setPosition).toHaveBeenLastCalledWith(796, 440);
    expect(panel['backdrop'].setPosition).toHaveBeenLastCalledWith(-796, -440);
    expect(panel['backdrop'].fillRect).toHaveBeenLastCalledWith(0, 0, 1920, 1080);
  });

  it('点击与拖动按局部坐标换算，停止拖动后移动不再改变音量', () => {
    const { panel } = makePanel();
    panel.show();
    const bgm = (panel['bgmZone'] as AnyRec).handlers;
    const sfx = (panel['sfxZone'] as AnyRec).handlers;
    const pointer = { id: 7, isDown: true };
    bgm.pointerdown(pointer, 90);
    panel.layout(); // UIScene 对相同窗口的延后排版不应打断音量拖动。
    bgm.pointermove(pointer, 179);
    bgm.pointerup();
    bgm.pointermove(pointer, 12);
    sfx.pointerdown(pointer, 134);
    sfx.pointermove(pointer, 0);
    sfx.pointerout();
    sfx.pointermove(pointer, 90);
    expect(vi.mocked(settingsStore.setBgmVolume).mock.calls).toEqual([[50], [100]]);
    expect(vi.mocked(settingsStore.setSfxVolume).mock.calls).toEqual([[75], [0]]);
  });

  it('静音键与遮罩分别触发静音和关闭', () => {
    const { panel } = makePanel();
    panel.show();
    (panel['muteBtn'] as AnyRec).handlers.pointerdown();
    expect(settingsStore.toggleMuted).toHaveBeenCalledOnce();
    (panel['backdrop'] as AnyRec).handlers.pointerdown();
    expect(panel.isVisible()).toBe(false);
  });
});
