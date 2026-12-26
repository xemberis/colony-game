import { afterEach, describe, expect, it, vi } from 'vitest';

async function makeStore(raw: string) {
  const storage = { getItem: () => raw, setItem: vi.fn() };
  vi.stubGlobal('localStorage', storage);
  const audio = await import('../settingsStore');
  return { audio, storage };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('本地音量设置', () => {
  it('坏字段独立回退，保留有效值，忽略非有限数', async () => {
    const { audio, storage } = await makeStore('{"bgmVolume":"坏值","sfxVolume":130,"muted":true}');
    expect(audio.getAudioSettings()).toEqual({ bgmVolume: 70, sfxVolume: 100, muted: true });
    audio.setBgmVolume(NaN);
    audio.setSfxVolume(Infinity);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(audio.getAudioSettings()).toEqual({ bgmVolume: 70, sfxVolume: 100, muted: true });
  });

  it('拖动落在同一百分比时只保存并通知一次', async () => {
    const { audio, storage } = await makeStore('not-json');
    const changed = vi.fn();
    const unsubscribe = audio.onSettingsChange(changed);
    for (const next of [35.9, 36, 36.2]) audio.setBgmVolume(next);
    expect(storage.setItem).toHaveBeenCalledExactlyOnceWith('colony_audio_settings',
      JSON.stringify({ bgmVolume: 36, sfxVolume: 80, muted: false }));
    expect(changed).toHaveBeenCalledOnce();
    unsubscribe();
    storage.setItem.mockImplementation(() => { throw new Error('storage disabled'); });
    audio.toggleMuted();
    expect(audio.getAudioSettings().muted).toBe(true);
    expect(changed).toHaveBeenCalledOnce();
  });
});
