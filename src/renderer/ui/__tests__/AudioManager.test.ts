// c920-10：AudioManager characterization——playSfx 音量链、cache 缺失静音降级、destroy 幂等。
// 递归 Proxy stub 场景（cache.audio.exists 可控 + sound.play spy），零生产码改动。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AudioManager } from '../AudioManager';
import { AmbientAudio } from '../AmbientAudio';

type AnyRec = Record<string, any>;

const audioSettings = { bgm: 70, sfx: 50, muted: false };
const shared = vi.hoisted(() => ({ bgmVolume: 70, sfxVolume: 50, muted: false }));

const settingsStore = vi.hoisted(() => ({
  getAudioSettings: () => ({ ...shared }),
  onSettingsChange: vi.fn(() => () => {}),
  setBgmVolume: vi.fn(),
  setSfxVolume: vi.fn(),
  toggleMuted: vi.fn(),
}));

vi.mock('../settingsStore', () => settingsStore);

function makeManager(existsKeys: string[] = ['sfx_chime'], muted = false) {
  shared.muted = muted;
  const soundPlay = vi.fn();
  const existing = new Set(existsKeys);
  const scene: AnyRec = {
    cache: { audio: { exists: (key: string) => existing.has(key) } },
    sound: { play: soundPlay },
    scale: { width: 1366, height: 800 },
    tweens: { add: vi.fn() },
    registry: {},
  };
  const store: AnyRec = {
    getStoryFlags: vi.fn(() => ({ chapter: 0, ending: null })),
    isCrisisActive: vi.fn(() => false),
    getGrade: vi.fn(() => 1),
    on: vi.fn(),
    off: vi.fn(),
  };
  const mgr = new AudioManager(scene as never, store as never);
  return { mgr, soundPlay, scene };
}

function resetMocks() {
  shared.muted = false;
  shared.bgmVolume = 70;
  shared.sfxVolume = 50;
}

describe('AudioManager characterization（c920-10）', () => {
  beforeEach(() => resetMocks());

  it('playSfx：音量=base×sfxVolume/100 透传 sound.play', () => {
    const { mgr, soundPlay } = makeManager(['sfx_chime']);
    mgr.playSfx('sfx_chime', 0.4);
    expect(soundPlay).toHaveBeenCalledWith('sfx_chime', { volume: 0.2 });
  });

  it('cache.audio.exists false → 静音降级（不 play 不抛）', () => {
    const { mgr, soundPlay } = makeManager([]);
    expect(() => mgr.playSfx('sfx_missing', 0.5)).not.toThrow();
    expect(soundPlay).not.toHaveBeenCalled();
  });

  it('muted → 音量归零直接 return（不 play）', () => {
    const { mgr, soundPlay } = makeManager(['sfx_chime'], true);
    mgr.playSfx('sfx_chime', 0.4);
    expect(soundPlay).not.toHaveBeenCalled();
  });

  it('destroy 幂等：destroy 后 playSfx no-op', () => {
    const { mgr, soundPlay } = makeManager(['sfx_chime']);
    mgr.destroy();
    mgr.destroy();
    mgr.playSfx('sfx_chime', 0.4);
    expect(soundPlay).not.toHaveBeenCalled();
  });
});

describe('AudioManager ambient settings', () => {
  it('follows SFX volume and mute even without BGM; destroy prevents further updates', () => {
    resetMocks();
    const update = vi.spyOn(AmbientAudio.prototype, 'update').mockImplementation(() => {});
    const destroy = vi.spyOn(AmbientAudio.prototype, 'destroy').mockImplementation(() => {});
    const { mgr, scene } = makeManager([]);
    scene.sound.context = { state: 'running' };
    scene.sound.destination = {};
    const mix = { market: 1, forge: 0, river: 0.5 };
    mgr.setAmbientMix(mix);
    expect(update).toHaveBeenLastCalledWith(mix, 0.5);
    shared.muted = true;
    const callback = (settingsStore.onSettingsChange.mock.calls.at(-1) as unknown as [() => void])[0];
    callback();
    expect(update).toHaveBeenLastCalledWith(mix, 0);
    shared.muted = false;
    shared.sfxVolume = 80;
    callback();
    expect(update).toHaveBeenLastCalledWith(mix, 0.8);
    mgr.destroy();
    expect(destroy).toHaveBeenCalledOnce();
    update.mockClear();
    mgr.setAmbientMix(mix);
    expect(update).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe('AudioManager 同帧去重（c1011-01）', () => {
  beforeEach(() => resetMocks());

  it('同帧双播只出一声（50ms 窗拦截第二播）', () => {
    const { mgr, soundPlay } = makeManager(['sfx_warn']);
    mgr.playSfx('sfx_warn', 0.5);
    mgr.playSfx('sfx_warn', 0.5);
    expect(soundPlay).toHaveBeenCalledTimes(1);
  });

  it('不同音效互不去重', () => {
    const { mgr, soundPlay } = makeManager(['sfx_warn', 'sfx_chime']);
    mgr.playSfx('sfx_warn', 0.5);
    mgr.playSfx('sfx_chime', 0.5);
    expect(soundPlay).toHaveBeenCalledTimes(2);
  });
});

// c1023-08：去重窗跨生命周期隔离钉（c1011-14 缺口 4）——lastSfxAt 是实例字段，
// 场景 restart（destroy→new）后同 key 立即播必须出声：窗不跨实例。
describe('AudioManager 去重窗跨生命周期（c1023-08）', () => {
  beforeEach(() => resetMocks());

  it('destroy→new→同 key 立即播＝出声（窗不跨实例）', () => {
    const first = makeManager(['sfx_chime']);
    first.mgr.playSfx('sfx_chime', 0.4);
    first.mgr.destroy();

    const second = makeManager(['sfx_chime']); // 新实例即使 50ms 内重建也不受旧窗拦截
    second.mgr.playSfx('sfx_chime', 0.4);
    expect(second.soundPlay).toHaveBeenCalledTimes(1);
  });
});
