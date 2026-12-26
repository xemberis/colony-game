/**
 * SaveLoadPanel 纯逻辑测试。Phaser scene/graphics/text/zone/container 全 mock；
 * window.colonyApi 用 mock 提供 save/load/meta，验证：
 * 三槽元信息展示 / 覆盖与读入的二次确认 / 空槽读档报错 / 读档成功 replaceState 并关闭。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore, type IEventEmitter } from '../../state/gameStore';
import { serialize } from '../../state/saveLoad';
import type { WorldMap } from '../../data/mapSchema';
import type { SaveSlotPreview } from '../../../shared/saveMeta';
import { SaveLoadPanel, formatSavedAt } from '../SaveLoadPanel';
import { makeFakeScene, makeFakeText, makeFakeGraphics, makeFakeZone, makeFakeContainer } from './fakeScene';

// c921-02 批 2：本地 FakeText/FakeGraphics builder 收编到 ./fakeScene（批一 3 文件同管道）。
// c922-02 批 3：本地 FakeZone/FakeContainer 及其 interface 一并收编——共享件是本地件的方法超集
//（Zone 本地 6 法 ⊂ 共享 7 法＋4 字段；Container 本地 6 法 ⊂ 共享 13 法），且本面板对两者的
// 运行时依赖只有链式返回：container.add(...) 在 SaveLoadPanel.ts 的 4 个调用点均不接返回值链用，
// 故共享件 add: vi.fn()（返回 undefined）与本地 add: () => c 在本文件等价。
// 类型用 ReturnType 派生，保持 makeFakeScene 的 texts 数组与 add.* 签名引用不变。
type FakeText = ReturnType<typeof makeFakeText>;
type FakeGraphics = ReturnType<typeof makeFakeGraphics>;
type FakeZone = ReturnType<typeof makeFakeZone>;
type FakeContainer = ReturnType<typeof makeFakeContainer>;

// c1002-04（c930-13 遗留收尾）：本地 FakeScene/makeFakeScene 收编到 ./fakeScene——
// 共享件经本批扩 texts 收集面（超集）后与本地面同形；类型用 ReturnType 派生。
type FakeScene = ReturnType<typeof makeFakeScene> & { texts: FakeText[] };

function allPlainMap(): WorldMap {
  const tiles = [];
  for (let i = 0; i < 16 * 16; i++) tiles.push({ terrain: 'plain' as const, buildable: true });
  return { width: 16, height: 16, tiles, resourceNodes: [], seed: 0 };
}

function makeStore(): GameStore {
  const ee = new EventEmitter() as unknown as IEventEmitter;
  return new GameStore(ee, { worldMap: allPlainMap() });
}

const FIXED_TS = new Date(2026, 0, 2, 3, 4).getTime();

describe('SaveLoadPanel', () => {
  let scene: FakeScene;
  let store: GameStore;
  let panel: SaveLoadPanel;
  let saveGameMock: ReturnType<typeof vi.fn>;
  let loadGameMock: ReturnType<typeof vi.fn>;
  let loadGameBakMock: ReturnType<typeof vi.fn>;
  let getSaveMetaMock: ReturnType<typeof vi.fn>;
  let exportSaveMock: ReturnType<typeof vi.fn>;
  let importSaveMock: ReturnType<typeof vi.fn>;
  let toastMock: { show: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    scene = makeFakeScene() as unknown as FakeScene; // 共享件返回类型 FakeSceneLike 的超集断言（texts 运行时在位）
    store = makeStore();
    saveGameMock = vi.fn().mockResolvedValue(true);
    loadGameMock = vi.fn().mockResolvedValue(null);
    loadGameBakMock = vi.fn().mockResolvedValue(null);
    exportSaveMock = vi.fn().mockResolvedValue('primary');
    importSaveMock = vi.fn().mockResolvedValue('imported');
    getSaveMetaMock = vi.fn().mockImplementation(async (slot: string) =>
      slot === 'slot1' ? { slot, savedAt: FIXED_TS, currentDay: 42 } : null);
    toastMock = { show: vi.fn() };
    (globalThis as unknown as { window?: unknown }).window = {
      colonyApi: {
        saveGame: saveGameMock,
        loadGame: loadGameMock,
        loadGameBak: loadGameBakMock,
        getSaveMeta: getSaveMetaMock,
        exportSave: exportSaveMock,
        importSave: importSaveMock,
      },
    };
    scene.registry.get.mockImplementation((k: string) => (k === 'toast' ? toastMock : undefined));
    panel = new SaveLoadPanel(scene as never, store);
  });

  afterEach(() => {
    panel.destroy();
    vi.useRealTimers();
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  function textOf(fragment: string): FakeText | undefined {
    return scene.texts.find(t => typeof t.text === 'string' && t.text.includes(fragment));
  }

  function click(label: string): void {
    const btn = scene.texts.find(t => t.text === label && t.alpha === 1);
    expect(btn, `button "${label}" not found`).toBeTruthy();
    btn?.handlers.pointerdown?.();
  }

  function attachPreviews() {
    const progress = { ...store.getSaveProgress(), countryName: '青禾', currentDay: 4, people: 32, grain: 176 };
    const first: SaveSlotPreview = {
      revision: 'pair-1',
      primary: { status: 'ready', progress, savedAt: FIXED_TS, hash: 'primary-1' },
      backup: { status: 'ready', progress: { ...progress, people: 20 }, savedAt: FIXED_TS, hash: 'backup-1' },
    };
    const previewSaveSlot = vi.fn(async (slot: string): Promise<SaveSlotPreview> =>
      slot === 'slot1' ? first : { revision: 'empty', primary: null, backup: null });
    const readSaveGeneration = vi.fn().mockResolvedValue(JSON.stringify(serialize({ ...store.getState(), currentDay: 4 })));
    Object.assign((globalThis as unknown as { window: { colonyApi: object } }).window.colonyApi,
      { previewSaveSlot, readSaveGeneration });
    return { first, previewSaveSlot, readSaveGeneration };
  }

  it('仅在需要城邑记录补齐的那一代显示恢复提示', async () => {
    const { first } = attachPreviews();
    if (first.primary?.status !== 'ready') throw new Error('missing primary');
    first.primary.progress.usedTownCopy = true;
    await panel.show();
    expect(textOf('城邑记录补齐')).toBeDefined();
    click('上一版');
    expect(textOf('城邑记录补齐')).toBeUndefined();
    click('回当前');
    expect(textOf('城邑记录补齐')).toBeDefined();
  });

  it('同名同日按人数辨认，两代切换清空确认，上一版只读载入', async () => {
    const { readSaveGeneration } = attachPreviews();
    await panel.show();
    expect(textOf('32 人　王都粮 176')).toBeDefined();
    click('存档');
    expect(textOf('替换旧备份')).toBeDefined();
    click('上一版');
    expect(textOf('覆盖？')).toBeUndefined();
    expect(textOf('20 人　王都粮 176')).toBeDefined();
    expect(scene.texts.find(t => t.text === '存档')?.alpha).toBe(.35);
    click('读档');
    click('回当前');
    expect(textOf('读入？')).toBeUndefined();
    click('上一版');
    click('读档');
    expect(readSaveGeneration).not.toHaveBeenCalled();
    click('读入？');
    await vi.waitFor(() => expect(panel.isVisible()).toBe(false));
    expect(readSaveGeneration).toHaveBeenCalledExactlyOnceWith('slot1', 'backup', 'backup-1');
    expect(store.getCurrentDay()).toBe(4);
    expect(loadGameMock).not.toHaveBeenCalled();
    expect(saveGameMock).not.toHaveBeenCalled();
  });

  it('预览已变时拒绝读或写，不切换到别的版本，不改离线时间，刷新后重新确认', async () => {
    const { readSaveGeneration, previewSaveSlot } = attachPreviews();
    saveGameMock.mockResolvedValueOnce('changed');
    readSaveGeneration.mockResolvedValueOnce(null);
    const before = store.getState();
    await panel.show();
    click('存档');
    click('覆盖？');
    await vi.waitFor(() => expect(textOf('槽位内容已变化')).toBeDefined());
    expect(saveGameMock).toHaveBeenCalledExactlyOnceWith('slot1', expect.any(String), 'pair-1');
    expect(previewSaveSlot).toHaveBeenCalledTimes(6);
    expect(store.getState()).toEqual(before);
    click('读档');
    click('读入？');
    await vi.waitFor(() => expect(previewSaveSlot).toHaveBeenCalledTimes(9));
    expect(readSaveGeneration).toHaveBeenCalledExactlyOnceWith('slot1', 'primary', 'primary-1');
    expect(loadGameBakMock).not.toHaveBeenCalled();
    expect(store.getState()).toEqual(before);
    expect(panel.isVisible()).toBe(true);
    expect(textOf('读入？')).toBeUndefined();
  });

  it('主档无法读取时锁定覆盖，仍可查看和读取健康备份', async () => {
    const { first, readSaveGeneration } = attachPreviews();
    first.primary = { status: 'unreadable', savedAt: FIXED_TS };
    first.revision = null;
    await panel.show();
    expect(textOf('主档异常，读备份')).toBeDefined();
    const save = scene.texts.find(t => t.text === '存档')!;
    expect(save.alpha).toBe(.35);
    save.handlers.pointerdown!();
    save.handlers.pointerdown!();
    expect(saveGameMock).not.toHaveBeenCalled();
    click('读档');
    click('读入？');
    await vi.waitFor(() => expect(panel.isVisible()).toBe(false));
    expect(readSaveGeneration).toHaveBeenCalledExactlyOnceWith('slot1', 'backup', 'backup-1');
  });

  it('无健康版本的槽不可读，异步版本读入被关闭后不替换当前局', async () => {
    const { first, readSaveGeneration } = attachPreviews();
    first.backup = null;
    const primary = first.primary;
    first.primary = { status: 'damaged', savedAt: FIXED_TS };
    await panel.show();
    expect(textOf('存档损坏或版本不兼容')).toBeDefined();
    expect(scene.texts.find(t => t.text === '读档')?.alpha).toBe(.35);
    first.primary = primary;
    await panel.show();
    let finish!: (value: string) => void;
    readSaveGeneration.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
    const replace = vi.spyOn(store, 'replaceState');
    click('读档');
    click('读入？');
    panel.hide();
    finish(JSON.stringify(serialize({ ...store.getState(), currentDay: 7 })));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(replace).not.toHaveBeenCalled();
  });

  describe('标题页继续游戏', () => {
    const resumed = vi.fn();

    beforeEach(() => {
      resumed.mockClear();
      panel.destroy();
      scene = makeFakeScene() as FakeScene;
      panel = new SaveLoadPanel(scene as never, store, resumed);
    });

    it('默认指向最近一局，上下键跳过空槽并撤销之前的确认', async () => {
      getSaveMetaMock.mockImplementation(async (slot: string) => slot === 'slot2' ? null
        : { slot, savedAt: FIXED_TS + (slot === 'slot3' ? 20 : 10), currentDay: 28, countryName: '青禾', mode: 'sandbox' });
      store.setFounding({ countryName: '青禾', identity: 'lord_minor' });
      loadGameMock.mockResolvedValue(JSON.stringify(serialize({ ...store.getState(), currentDay: 28 })));
      await panel.show();
      expect(textOf('青禾 · 沙盒 · 第 28 日')).toBeDefined();
      expect(textOf('› 存档三')).toBeDefined();
      await panel.confirmSelection();
      panel.moveSelection(1);
      expect(textOf('› 存档一')).toBeDefined();
      panel.moveSelection(-1);
      await panel.confirmSelection();
      expect(loadGameMock).not.toHaveBeenCalled();
      await panel.confirmSelection();
      expect(loadGameMock).toHaveBeenCalledExactlyOnceWith('slot3');
      expect(resumed).toHaveBeenCalledExactlyOnceWith(false);
      expect(store.getCurrentDay()).toBe(28);
      expect(scene.registry.set).toHaveBeenCalledWith('introCountryName', '青禾');
      expect(scene.registry.set).toHaveBeenCalledWith('introIdentity', 'lord_minor');
      expect(panel.isVisible()).toBe(false);
    });

    it('仅允许读档，损坏时通知新场景从备份恢复且不写盘', async () => {
      loadGameMock.mockResolvedValue('broken');
      loadGameBakMock.mockResolvedValue(JSON.stringify(serialize({ ...store.getState(), currentDay: 9 })));
      await panel.show();
      // 即使被隐藏按钮收到过期的指针事件，也不能写存档或打开系统文件选择器。
      const row = panel['rows'].get('slot1')!;
      for (const button of [row.saveBtn, row.exportBtn, panel['rows'].get('slot2')!.importBtn]) {
        const fake = button as unknown as FakeText;
        expect(fake.setVisible).toHaveBeenLastCalledWith(false);
        fake.handlers.pointerdown!();
        fake.handlers.pointerdown!();
      }
      await panel.confirmSelection();
      await panel.confirmSelection();
      expect(resumed).toHaveBeenCalledExactlyOnceWith(true);
      expect(store.getCurrentDay()).toBe(9);
      expect(saveGameMock).not.toHaveBeenCalled();
      expect(importSaveMock).not.toHaveBeenCalled();
      expect(exportSaveMock).not.toHaveBeenCalled();
    });

    it('读取尚未返回时退出，迟到的结果不覆盖新开局', async () => {
      let finish!: (raw: string) => void;
      loadGameMock.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      await panel.show();
      await panel.confirmSelection();
      const loading = panel.confirmSelection();
      panel.hide();
      finish(JSON.stringify(serialize({ ...store.getState(), currentDay: 99 })));
      await loading;
      expect(store.getCurrentDay()).not.toBe(99);
      expect(resumed).not.toHaveBeenCalled();
    });

    it('空档、元信息失败和双档损坏均给出提示，不进入未初始化的游戏', async () => {
      getSaveMetaMock.mockResolvedValue(null);
      await panel.show();
      expect(textOf('暂无存档')).toBeDefined();
      await panel.confirmSelection();
      expect(loadGameMock).not.toHaveBeenCalled();
      getSaveMetaMock.mockRejectedValueOnce(new Error('offline'));
      await panel.show();
      expect(textOf('部分存档无法读取')).toBeDefined();
      getSaveMetaMock.mockResolvedValueOnce({ slot: 'slot1', savedAt: FIXED_TS, currentDay: 7 });
      loadGameMock.mockResolvedValue('bad');
      loadGameBakMock.mockResolvedValue('bad');
      await panel.show();
      await panel.confirmSelection();
      await panel.confirmSelection();
      expect(textOf('读档失败')).toBeDefined();
      expect(panel.isVisible()).toBe(true);
      expect(resumed).not.toHaveBeenCalled();
    });
  });

  it('formatSavedAt 输出确定格式', () => {
    expect(formatSavedAt(FIXED_TS)).toBe('2026-01-02 03:04');
    expect(formatSavedAt(0)).toBe('时间未知');
    expect(formatSavedAt(1e35)).toBe('时间未知');
  });

  it('一个槽读取失败时锁住该槽，仍能操作其他槽和刷新失败槽', async () => {
    getSaveMetaMock.mockRejectedValueOnce(new Error('offline'));
    await expect(panel.show()).resolves.toBeUndefined();
    expect(textOf('读取失败')).toBeTruthy();
    expect(scene.texts.filter(t => t.text === '空槽')).toHaveLength(2);
    const saves = scene.texts.filter(t => t.text === '存档');
    expect(saves.map(t => t.alpha)).toEqual([0.35, 1, 1]);
    saves[0]!.handlers.pointerdown?.();
    saves[0]!.handlers.pointerdown?.();
    expect(saveGameMock).not.toHaveBeenCalled();
    click('存档');
    expect(textOf('保存？')).toBeTruthy();
    click('刷新列表');
    await vi.waitFor(() => expect(textOf('第 42 日')).toBeTruthy());
    expect(saves[0]!.alpha).toBe(1);
    expect(textOf('保存？')).toBeUndefined();
    expect(textOf('读取失败')).toBeUndefined();
  });

  it('先显示已读完的槽，旧窗口的慢响应不会覆盖重开的槽信息', async () => {
    let finish!: (meta: null) => void;
    getSaveMetaMock.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const slow = panel.show();
    await vi.waitFor(() => expect(scene.texts.filter(t => t.text === '空槽')).toHaveLength(2));
    expect(textOf('读取中')).toBeTruthy();
    panel.hide();
    await panel.show();
    expect(textOf('第 42 日')).toBeTruthy();
    finish(null);
    await slow;
    expect(textOf('第 42 日')).toBeTruthy();
  });

  it('确认提示到期自动收回，切换按钮后计时重新开始', async () => {
    vi.useFakeTimers();
    await panel.show();
    click('存档');
    expect(textOf('覆盖？')).toBeTruthy();
    vi.advanceTimersByTime(2200);
    click('读档');
    vi.advanceTimersByTime(1000);
    expect(textOf('覆盖？')).toBeUndefined();
    expect(textOf('读入？')).toBeTruthy();
    vi.advanceTimersByTime(2000);
    expect(textOf('读入？')).toBeUndefined();
    click('读档');
    expect(loadGameMock).not.toHaveBeenCalled();
    panel.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['primary', 'backup'])('关闭并重开窗口时，旧 %s 读档请求不能再替换当前游戏', async source => {
    let finish!: (raw: string) => void;
    const delayed = source === 'primary' ? loadGameMock : loadGameBakMock;
    delayed.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const replace = vi.spyOn(store, 'replaceState');
    await panel.show();
    click('读档');
    click('读入？');
    await vi.waitFor(() => expect(delayed).toHaveBeenCalledOnce());
    panel.hide();
    await panel.show();
    finish(JSON.stringify(serialize(store.getState())));
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(replace).not.toHaveBeenCalled();
    expect(panel.isVisible()).toBe(true);
    expect(toastMock.show).not.toHaveBeenCalled();
  });

  it('主档的事件账本已损坏时，读档前回退到仍然可用的备份', async () => {
    const broken = serialize(store.getState());
    Object.assign(broken.state, { eventHistory: {} });
    loadGameMock.mockResolvedValue(JSON.stringify(broken));
    loadGameBakMock.mockResolvedValue(JSON.stringify(serialize({ ...store.getState(), currentDay: 34 })));
    const replace = vi.spyOn(store, 'replaceState');
    await panel.show();
    click('读档');
    click('读入？');
    await vi.waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ currentDay: 34 })));
    expect(loadGameBakMock).toHaveBeenCalledExactlyOnceWith('slot1');
    expect(saveGameMock).not.toHaveBeenCalled();
  });

  it('show 时拉取三个槽元信息并渲染（有存档显示天数，空槽显示空）', async () => {
    await panel.show();
    expect(panel.isVisible()).toBe(true);
    expect(getSaveMetaMock).toHaveBeenCalledTimes(3);
    expect(textOf('第 42 日')).toBeTruthy();
    expect(textOf('2026-01-02 03:04')).toBeTruthy();
    expect(scene.texts.filter(t => t.text === '空槽')).toHaveLength(2);
    const loadButtons = scene.texts.filter(t => t.text === '读档');
    expect(loadButtons.map(t => t.alpha)).toEqual([1, 0.35, 0.35]);
    for (const button of loadButtons.slice(1)) expect(button.disableInteractive).toHaveBeenCalledOnce();
    const exportButtons = scene.texts.filter(t => t.text === '导出存档');
    expect(exportButtons.map(t => t.alpha)).toEqual([1, 0.35, 0.35]);
    for (const button of exportButtons.slice(1)) expect(button.disableInteractive).toHaveBeenCalled();
    const importButtons = scene.texts.filter(t => t.text === '导入存档');
    expect(importButtons.map(t => t.alpha)).toEqual([0.35, 1, 1]);
    expect(importSaveMock).not.toHaveBeenCalled();
    expect(exportSaveMock).not.toHaveBeenCalled();
    expect(loadGameMock).not.toHaveBeenCalled();
    expect(loadGameBakMock).not.toHaveBeenCalled();
  });

  it('覆盖存档需要二次点击确认', async () => {
    await panel.show();
    click('存档');
    expect(saveGameMock).not.toHaveBeenCalled();
    expect(textOf('覆盖？')).toBeTruthy();
    click('覆盖？');
    await vi.waitFor(() => expect(saveGameMock).toHaveBeenCalledOnce());
    expect(saveGameMock).toHaveBeenCalledWith('slot1', expect.any(String));
    await vi.waitFor(() => expect(toastMock.show).toHaveBeenCalledWith('存档一 已保存', 'info', 2200));
  });

  it('主档在面板打开后丢失、备份也不存在：提示失败，不替换状态', async () => {
    await panel.show();
    const replaceSpy = vi.spyOn(store, 'replaceState');
    click('读档');
    expect(textOf('读入？')).toBeTruthy();
    click('读入？');
    await vi.waitFor(() => expect(toastMock.show).toHaveBeenCalled());
    expect(toastMock.show).toHaveBeenCalledWith('该存档不存在或已损坏', 'error', 2600);
    expect(loadGameBakMock).toHaveBeenCalledExactlyOnceWith('slot1');
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it('读档成功替换状态并关闭面板', async () => {
    loadGameMock.mockResolvedValue(JSON.stringify(serialize(store.getState())));
    await panel.show();
    const replaceSpy = vi.spyOn(store, 'replaceState');
    click('读档');
    click('读入？');
    await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(toastMock.show).toHaveBeenCalledWith('读档成功', 'info', 2200));
    expect(loadGameBakMock).not.toHaveBeenCalled();
    expect(panel.isVisible()).toBe(false);
  });

  it('读档后一次说明实收与满仓未收，保留同一条备份提示且不改存档', async () => {
    const state = { ...store.getState() };
    state.lastSeenTimestamp = Date.now() - 48 * 3_600_000;
    state.resources = { grain: store.getResourceCap('grain') - 1, people: 20 };
    state.buildings = [0, 3].map(x => ({ defId: 'bld_farm', position: { x, y: 0 }, status: 'working',
      tier: 1, constructionProgress: 100, modifiers: [] }));
    loadGameMock.mockResolvedValue('not-json');
    loadGameBakMock.mockResolvedValue(JSON.stringify(serialize(state)));
    await panel.show();
    click('读档');
    click('读入？');
    await vi.waitFor(() => expect(toastMock.show).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/备份回退.*\n离线结算 .*上限.*\n王都.*入仓 粮 1.*满仓未收 粮 [1-9]/), 'error', 6500));
    expect(store.getResources().grain).toBe(store.getResourceCap('grain'));
    expect(saveGameMock).not.toHaveBeenCalled();
  });

  it('c1006-08 坏档回退：SaveLoadError 时读 .bak 成功则替换状态并提示坏档保留原位', async () => {
    loadGameMock.mockResolvedValue('not-json{{{');
    loadGameBakMock.mockResolvedValue(JSON.stringify(serialize(store.getState())));
    await panel.show();
    const replaceSpy = vi.spyOn(store, 'replaceState');
    click('读档');
    click('读入？');
    await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledOnce());
    expect(loadGameBakMock).toHaveBeenCalledExactlyOnceWith('slot1');
    expect(saveGameMock).not.toHaveBeenCalled();
    expect(toastMock.show).toHaveBeenCalledWith('已从备份回退（坏档保留在原位）', 'error', 3200);
    expect(panel.isVisible()).toBe(false);
  });

  it('c1006-08 .bak 也坏即停：回退返回 null 则保持原报错且不替换状态', async () => {
    loadGameMock.mockRejectedValue(new Error('存档校验失败：schema 不合规'));
    loadGameBakMock.mockResolvedValue('not-json{{{');
    await panel.show();
    const replaceSpy = vi.spyOn(store, 'replaceState');
    click('读档');
    click('读入？');
    await vi.waitFor(() => expect(toastMock.show).toHaveBeenCalledWith(
      '操作失败：存档校验失败：schema 不合规', 'error', 3200));
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(toastMock.show).not.toHaveBeenCalledWith('已从备份回退（坏档保留在原位）', 'error', 3200);
  });

  it('只有备份时显示并启用读档；确认后只读一次备份，不写盘', async () => {
    getSaveMetaMock.mockResolvedValueOnce({ slot: 'slot1', savedAt: FIXED_TS, currentDay: null, backupOnly: true });
    loadGameBakMock.mockResolvedValue(JSON.stringify(serialize({ ...store.getState(), currentDay: 37 })));
    await panel.show();
    const replaceSpy = vi.spyOn(store, 'replaceState');
    const settleSpy = vi.spyOn(store, 'settleOfflineReward');
    expect(textOf('仅有备份 · 2026-01-02 03:04')).toBeTruthy();
    expect(textOf('读档')?.alpha).toBe(1);
    expect(textOf('读档')?.disableInteractive).not.toHaveBeenCalled();
    click('读档');
    expect(loadGameMock).not.toHaveBeenCalled();
    expect(loadGameBakMock).not.toHaveBeenCalled();
    click('读入？');
    await vi.waitFor(() => expect(toastMock.show).toHaveBeenCalledWith('已从备份恢复（未改动存档文件）', 'info', 3200));
    expect(loadGameMock).toHaveBeenCalledExactlyOnceWith('slot1');
    expect(loadGameBakMock).toHaveBeenCalledExactlyOnceWith('slot1');
    expect(replaceSpy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ currentDay: 37 }));
    expect(settleSpy).toHaveBeenCalledOnce();
    expect(saveGameMock).not.toHaveBeenCalled();
    expect(panel.isVisible()).toBe(false);
  });

  it.each(['not-json{{{', '{}', null])('只有备份但其内容无法读入（%s）时不替换状态、不写盘', async (raw) => {
    getSaveMetaMock.mockResolvedValueOnce({ slot: 'slot1', savedAt: FIXED_TS, currentDay: null, backupOnly: true });
    loadGameBakMock.mockResolvedValue(raw);
    await panel.show();
    const replaceSpy = vi.spyOn(store, 'replaceState');
    click('读档');
    click('读入？');
    await vi.waitFor(() => expect(toastMock.show).toHaveBeenCalledWith('该存档不存在或已损坏', 'error', 2600));
    expect(loadGameBakMock).toHaveBeenCalledExactlyOnceWith('slot1');
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(saveGameMock).not.toHaveBeenCalled();
    expect(panel.isVisible()).toBe(true);
  });

  it('导出存档使用当前槽；选择文件期间不打开第二个对话框，不加载或保存游戏', async () => {
    let finish!: (choice: 'primary') => void;
    exportSaveMock.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const replaceSpy = vi.spyOn(store, 'replaceState');
    await panel.show();

    click('导出存档');
    click('导出存档');
    expect(exportSaveMock).toHaveBeenCalledExactlyOnceWith('slot1');
    finish('primary');
    await vi.waitFor(() => expect(toastMock.show).toHaveBeenCalledWith('已导出存档', 'info', 2200));
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(loadGameMock).not.toHaveBeenCalled();
    expect(loadGameBakMock).not.toHaveBeenCalled();
    expect(saveGameMock).not.toHaveBeenCalled();
    expect(panel.isVisible()).toBe(true);
  });

  it('只有备份时可以导出并提示来源；取消时不报成功', async () => {
    getSaveMetaMock.mockResolvedValueOnce({ slot: 'slot1', savedAt: FIXED_TS, currentDay: null, backupOnly: true });
    exportSaveMock.mockResolvedValueOnce('cancelled').mockResolvedValueOnce('backup');
    await panel.show();
    expect(textOf('导出存档')?.alpha).toBe(1);

    click('导出存档');
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(toastMock.show).not.toHaveBeenCalled();
    click('导出存档');
    await vi.waitFor(() => expect(toastMock.show).toHaveBeenCalledExactlyOnceWith('已导出备份（主档缺失或损坏）', 'info', 3200));
  });

  it('没有有效档案时提示原因并刷新空槽状态', async () => {
    exportSaveMock.mockResolvedValue('unavailable');
    await panel.show();
    getSaveMetaMock.mockResolvedValue(null);
    click('导出存档');
    await vi.waitFor(() => expect(scene.texts.filter(t => t.text === '空槽')).toHaveLength(3));
    expect(toastMock.show).toHaveBeenCalledWith('没有可导出的存档或备份', 'error', 2600);
    expect(saveGameMock).not.toHaveBeenCalled();
  });

  it('导入空槽后刷新为可读档，但不会加载或改变当前游戏', async () => {
    const replaceSpy = vi.spyOn(store, 'replaceState');
    const settleSpy = vi.spyOn(store, 'settleOfflineReward');
    await panel.show();
    getSaveMetaMock.mockImplementation(async (slot: string) =>
      slot === 'slot3' ? null : { slot, savedAt: FIXED_TS, currentDay: slot === 'slot2' ? 51 : 42 });
    click('导入存档');
    await vi.waitFor(() => expect(textOf('第 51 日')).toBeTruthy());
    expect(importSaveMock).toHaveBeenCalledExactlyOnceWith('slot2');
    expect(toastMock.show).toHaveBeenCalledWith('已导入存档；如需继续，请手动读档', 'info', 3200);
    expect(scene.texts.filter(t => t.text === '导入存档').map(t => t.alpha)).toEqual([0.35, 0.35, 1]);
    expect(loadGameMock).not.toHaveBeenCalled();
    expect(saveGameMock).not.toHaveBeenCalled();
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(settleSpy).not.toHaveBeenCalled();
    expect(panel.isVisible()).toBe(true);
  });

  it('仅备份槽不能导入；占用变化和不兼容有不同提示，取消保持安静', async () => {
    getSaveMetaMock.mockResolvedValueOnce({ slot: 'slot1', savedAt: FIXED_TS, currentDay: null, backupOnly: true });
    importSaveMock.mockResolvedValueOnce('cancelled').mockResolvedValueOnce('incompatible').mockResolvedValueOnce('occupied');
    await panel.show();
    expect(scene.texts.filter(t => t.text === '导入存档')[0]?.alpha).toBe(0.35);
    click('导入存档');
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(toastMock.show).not.toHaveBeenCalled();
    click('导入存档');
    await vi.waitFor(() => expect(toastMock.show).toHaveBeenCalledWith('文件损坏、太大或与当前版本不兼容', 'error', 3200));
    click('导入存档');
    await vi.waitFor(() => expect(toastMock.show).toHaveBeenCalledWith('该槽已有存档或备份，请选择空槽', 'error', 3000));
    expect(importSaveMock.mock.calls).toEqual([['slot2'], ['slot2'], ['slot2']]);
  });

  it('destroy 不抛错', () => {
    expect(() => panel.destroy()).not.toThrow();
  });
});
