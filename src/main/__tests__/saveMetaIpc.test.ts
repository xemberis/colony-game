import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir as ipcMkdir, writeFile as ipcWriteFile } from 'fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createConnection, Server } from 'node:net';
import { withSavePublication } from '../savePublication';
import { readTransferableSave } from '../saveImport';
import type { SaveSlotPreview } from '../../shared/saveMeta';
import * as saveCodec from '../../renderer/state/saveLoad';

const electron = vi.hoisted(() => ({
  getPath: vi.fn<() => string>(),
  showSaveDialog: vi.fn<(...args: unknown[]) => Promise<{ canceled: boolean; filePath?: string }>>(),
  showOpenDialog: vi.fn<(...args: unknown[]) => Promise<{ canceled: boolean; filePaths: string[] }>>(),
  handlers: new Map<string, (event: unknown, slot: string, json?: string, option?: string) => Promise<unknown>>(),
}));

vi.mock('electron', () => ({
  app: {
    getPath: electron.getPath,
    setPath: vi.fn(),
    commandLine: { appendSwitch: vi.fn() },
    // Exercise the actual registered handlers without starting a window.
    whenReady: () => new Promise<void>(() => {}),
    on: vi.fn(),
  },
  BrowserWindow: vi.fn(),
  shell: {},
  dialog: { showSaveDialog: electron.showSaveDialog, showOpenDialog: electron.showOpenDialog },
  ipcMain: { handle: (channel: string, handler: (event: unknown, slot: string, json?: string, option?: string) => Promise<unknown>) => {
    electron.handlers.set(channel, handler);
  } },
}));

vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs')>();
  return {
    ...real,
    // Skip production directory initialization without touching the real profile.
    existsSync: (path: string) => path.startsWith('D:/colony-game/user-data/') || real.existsSync(path),
    mkdirSync: vi.fn(),
  };
});

vi.mock('fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, mkdir: vi.fn(real.mkdir), writeFile: vi.fn(real.writeFile) };
});

vi.mock('../saveImport', async importOriginal => {
  const real = await importOriginal<typeof import('../saveImport')>();
  return { ...real, readTransferableSave: vi.fn(real.readTransferableSave) };
});

import '../index';

const realFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
const { link, mkdir, mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } = realFs;

function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  return { promise, open };
}

describe('save IPC with disposable saves', () => {
  let root: string;
  let saves: string;

  function invoke(channel: string, json?: string, slot = 'slot1', option?: string): Promise<unknown> {
    const handle = electron.handlers.get(channel);
    if (handle === undefined) throw new Error(`IPC handler not registered: ${channel}`);
    return handle(undefined, slot, json, option);
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'colony-save-meta-'));
    electron.getPath.mockReturnValue(root);
    saves = join(root, 'saves');
    await mkdir(saves);
  });

  afterEach(async () => {
    electron.showSaveDialog.mockReset();
    electron.showOpenDialog.mockReset();
    vi.mocked(ipcMkdir).mockReset();
    vi.mocked(ipcWriteFile).mockReset();
    vi.mocked(readTransferableSave).mockReset();
    await rm(root, { recursive: true, force: true });
  });

  it('ignores temporary files and non-file backups in otherwise empty slots', async () => {
    await writeFile(join(saves, 'slot1.json.tmp'), 'orphaned write');
    await mkdir(join(saves, 'slot1.json.bak'));
    expect(await invoke('save-meta')).toBeNull();
    expect(await invoke('load-game')).toBeNull();
  });

  it('lists only regular files with readable slot names and does not advertise a directory as empty', async () => {
    await mkdir(join(saves, 'slot1.json'));
    for (const name of ['slot3.json', 'slot2.json', '中文.json', 'invalid name.json', 'slot1.json.bak', 'slot1.json.tmp']) {
      await writeFile(join(saves, name), '{}');
    }
    expect(await invoke('list-saves')).toEqual(['slot2', 'slot3']);
    await expect(invoke('save-meta')).rejects.toThrow('存档路径不是普通文件');
  });

  it('only exposes validated names and modes in slot previews', async () => {
    const file = join(saves, 'slot1.json');
    const preview = async (countryName: unknown, mode: unknown) => {
      const state = { mode, currentDay: 5, founding: { countryName, identity: 'lord_minor' } };
      await writeFile(file, JSON.stringify({ savedAt: 100, state }));
      return invoke('save-meta');
    };
    expect(await preview('青禾', 'story')).toEqual({
      slot: 'slot1', savedAt: 100, currentDay: 5, countryName: '青禾', mode: 'story',
    });
    expect(await preview('跨行\n假档', 'untrusted')).toEqual({ slot: 'slot1', savedAt: 100, currentDay: 5 });
  });

  it('reports backup-only slots and the backup IPC leaves files unchanged', async () => {
    const backup = join(saves, 'slot1.json.bak');
    const bytes = JSON.stringify({ savedAt: 100, state: { currentDay: 37 } });
    await writeFile(backup, bytes);
    const before = await stat(backup);
    expect(await invoke('save-meta')).toEqual({
      slot: 'slot1', savedAt: before.mtimeMs, currentDay: null, backupOnly: true,
    });
    expect(await invoke('load-game')).toBeNull();
    expect(await invoke('load-game-bak')).toBe(bytes);
    expect(await readdir(saves)).toEqual(['slot1.json.bak']);
    expect(await readFile(backup, 'utf8')).toBe(bytes);
    expect((await stat(backup)).mtimeMs).toBe(before.mtimeMs);
  });

  it('uses primary metadata whenever the primary exists, even if its JSON is corrupt', async () => {
    const primary = join(saves, 'slot1.json');
    await writeFile(join(saves, 'slot1.json.bak'), 'backup bytes');
    await writeFile(primary, JSON.stringify({ savedAt: 100, state: { currentDay: 42 } }));
    expect(await invoke('save-meta')).toEqual({ slot: 'slot1', savedAt: 100, currentDay: 42 });
    await writeFile(primary, 'corrupt primary');
    expect(await invoke('save-meta')).toEqual({ slot: 'slot1', savedAt: (await stat(primary)).mtimeMs, currentDay: null });
    expect(await invoke('load-game')).toBe('corrupt primary');
    expect(await invoke('load-game-bak')).toBe('backup bytes');
  });

  function saveBytes(day: number, schemaVersion = 9): string {
    return JSON.stringify({
      schemaVersion, savedAt: 100, state: { currentDay: day, rngSeed: 7, eventHistory: [] },
    });
  }

  const preview = () => invoke('preview-save-slot') as Promise<SaveSlotPreview>;
  const guardedSave = (json: string, revision: string) => invoke('save-game', json, 'slot1', revision);

  it('三个槽六份快照重复刷新不重复解析，只重算内容变化的版本', async () => {
    const decode = vi.spyOn(saveCodec, 'deserialize');
    try {
      const slots = ['slot1', 'slot2', 'slot3'];
      for (const [i, slot] of slots.entries()) {
        await writeFile(join(saves, slot + '.json'), saveBytes(2710 + i));
        await writeFile(join(saves, slot + '.json.bak'), saveBytes(2720 + i));
      }
      const list = () => Promise.all(slots.map(slot => invoke('preview-save-slot', undefined, slot)));
      const first = await list();
      expect(decode).toHaveBeenCalledTimes(6);
      expect(await list()).toEqual(first);
      expect(decode).toHaveBeenCalledTimes(6);
      await writeFile(join(saves, 'slot2.json'), saveBytes(2730));
      expect((await list())[1]).toMatchObject({ primary: { progress: { currentDay: 2730 } } });
      expect(decode).toHaveBeenCalledTimes(7);
    } finally {
      decode.mockRestore();
    }
  });

  it.each(['primary', 'backup'])('高版本 %s 锁定覆盖，另一代可正常只读载入', async source => {
    const primary = join(saves, 'slot1.json');
    const future = saveBytes(6, 999);
    const old = saveBytes(5);
    await writeFile(primary, source === 'primary' ? future : old);
    await writeFile(primary + '.bak', source === 'backup' ? future : old);
    const pair = await preview();
    const other = source === 'backup' ? 'primary' : 'backup';
    expect(pair.revision).toBeNull();
    expect(pair[source as 'primary' | 'backup']?.status).toBe('newer');
    const selected = pair[other];
    if (selected?.status !== 'ready') throw new Error('missing compatible generation');
    expect(await invoke('read-save-generation', other, 'slot1', selected.hash)).toBe(old);
    expect(await guardedSave(saveBytes(8), '')).toBe('changed');
    await expect(invoke('save-game', saveBytes(8))).rejects.toThrow('存档版本较新');
    expect(await readFile(source === 'primary' ? primary : primary + '.bak', 'utf8')).toBe(future);
  });

  it('用城邑数据补齐的存档显示真实库存和提示，预览及读取都不改写原件', async () => {
    const state = saveCodec.deserialize(JSON.parse(saveBytes(12)));
    state.resources = { grain: 326, people: 75 };
    const complete = JSON.stringify(saveCodec.serialize(state));
    const copy = JSON.parse(complete);
    delete copy.state.resources;
    delete copy.state.buildings;
    copy.state.worldMap = null;
    const damaged = JSON.stringify(copy);
    const primary = join(saves, 'slot1.json');
    await writeFile(primary, damaged);
    await writeFile(primary + '.bak', complete);
    const result = await preview();
    expect(result.primary).toMatchObject({ status: 'ready', progress: {
      usedTownCopy: true, people: 75, grain: 326,
    } });
    if (result.primary?.status !== 'ready' || result.backup?.status !== 'ready') throw new Error('missing expected generation');
    expect(result.backup.progress.usedTownCopy).toBeUndefined();
    expect(await preview()).toEqual(result);
    expect(await invoke('read-save-generation', 'primary', 'slot1', result.primary.hash)).toBe(damaged);
    expect(await readFile(primary, 'utf8')).toBe(damaged);
    expect(await readFile(primary + '.bak', 'utf8')).toBe(complete);
  });

  it('同名同日进度可区分，两次确认期间写入的主档或备份均不被覆盖', async () => {
    const sample = (people: number) => JSON.stringify({ schemaVersion: 9, savedAt: 100, state: {
      currentDay: 4, rngSeed: 7, eventHistory: [], mode: 'sandbox', resources: { people, grain: 176 },
      founding: { countryName: '青禾', identity: 'lord_minor' },
    } });
    const empty = await preview();
    const primary = join(saves, 'slot1.json');
    await writeFile(primary, sample(32));
    expect(await guardedSave(sample(20), empty.revision!)).toBe('changed');
    const before = await preview();
    expect(before.primary).toMatchObject({ status: 'ready', progress: {
      countryName: '青禾', identity: 'lord_minor', currentDay: 4, people: 32, grain: 176,
    } });
    if (before.primary?.status !== 'ready') throw new Error('missing valid primary');
    await writeFile(primary, sample(21));
    expect(await guardedSave(sample(20), before.revision!)).toBe('changed');
    expect(await invoke('read-save-generation', 'primary', 'slot1', before.primary.hash)).toBeNull();
    const current = await preview();
    const bak = primary + '.bak';
    await writeFile(bak, sample(22));
    expect(await guardedSave(sample(20), current.revision!)).toBe('changed');
    expect(await readFile(primary, 'utf8')).toBe(sample(21));
    expect(await readFile(bak, 'utf8')).toBe(sample(22));
    expect((await readdir(saves)).sort()).toEqual(['slot1.json', 'slot1.json.bak']);
  });

  it.each(['primary', 'backup'])('暂存新进度期间 %s 被替换时，保留两代并要求重新确认', async source => {
    const primary = join(saves, 'slot1.json');
    const backup = primary + '.bak';
    await writeFile(primary, saveBytes(20));
    await writeFile(backup, saveBytes(19));
    const view = await preview();
    vi.mocked(ipcWriteFile).mockImplementationOnce(async (path, bytes, options) => {
      await writeFile(path, bytes, options);
      await writeFile(source === 'primary' ? primary : backup, saveBytes(35));
    });

    expect(await guardedSave(saveBytes(21), view.revision!)).toBe('changed');
    expect(await readFile(primary, 'utf8')).toBe(saveBytes(source === 'primary' ? 35 : 20));
    expect(await readFile(backup, 'utf8')).toBe(saveBytes(source === 'backup' ? 35 : 19));
    expect((await readdir(saves)).sort()).toEqual(['slot1.json', 'slot1.json.bak']);
    expect(await guardedSave(saveBytes(36), (await preview()).revision!)).toBe(true);
    expect(await invoke('load-game')).toBe(saveBytes(36));
  });

  it('同一份预览排队提交两次时只成功一次，手动读取上一版不覆盖主档', async () => {
    const initial = await preview();
    expect(await guardedSave(saveBytes(9), initial.revision!)).toBe(true);
    const revision = (await preview()).revision!;
    expect(await Promise.all([guardedSave(saveBytes(10), revision), guardedSave(saveBytes(11), revision)]))
      .toEqual([true, 'changed']);
    const result = await preview();
    expect(result.primary).toMatchObject({ status: 'ready', progress: { currentDay: 10 } });
    expect(result.backup).toMatchObject({ status: 'ready', progress: { currentDay: 9 } });
    if (result.backup?.status !== 'ready') throw new Error('missing backup');
    expect(await invoke('read-save-generation', 'backup', 'slot1', result.backup.hash)).toBe(saveBytes(9));
    expect(await readFile(join(saves, 'slot1.json'), 'utf8')).toBe(saveBytes(10));
    expect(await readFile(join(saves, 'slot1.json.bak'), 'utf8')).toBe(saveBytes(9));
    expect(await invoke('read-save-generation', 'primary', 'slot1', result.backup.hash)).toBeNull();
    await expect(invoke('read-save-generation', '../other', 'slot1', result.backup.hash)).rejects.toThrow();
    await expect(invoke('preview-save-slot', undefined, '../other')).rejects.toThrow();
  });

  it('坏主档仍能预览备份，写入不可读新快照时两代原件都保留', async () => {
    const primary = join(saves, 'slot1.json');
    await writeFile(primary, '{broken');
    await writeFile(primary + '.bak', saveBytes(18));
    const view = await preview();
    expect(view.primary?.status).toBe('damaged');
    expect(view.backup).toMatchObject({ status: 'ready', progress: { currentDay: 18 } });
    await expect(guardedSave(saveBytes(9999), view.revision!)).rejects.toThrow('原存档未改动');
    expect(await readFile(primary, 'utf8')).toBe('{broken');
    expect(await readFile(primary + '.bak', 'utf8')).toBe(saveBytes(18));
    await writeFile(primary, Buffer.from([0xc3]));
    const unreadable = await preview();
    expect(unreadable.primary?.status).toBe('unreadable');
    expect(unreadable.revision).toBeNull();
    expect(await guardedSave(saveBytes(19), view.revision!)).toBe('changed');
    if (unreadable.backup?.status !== 'ready') throw new Error('missing backup');
    expect(await invoke('read-save-generation', 'backup', 'slot1', unreadable.backup.hash)).toBe(saveBytes(18));
  });

  it.each([
    ['truncated JSON', '{"schemaVersion": 9'],
    ['non-array event ledger', '{"schemaVersion":9,"state":{"eventHistory":{}}}'],
    ['invalid policy entries', '{"schemaVersion":9,"state":{"policies":[null]}}'],
    ['invalid progress', '{"schemaVersion":9,"state":{"activeDecrees":[{"id":"a","daysElapsed":-1,"currentStage":0}]}}'],
    ['invalid effect', '{"schemaVersion":9,"state":{"activeModifiers":[{"effects":[{}]}]}}'],
    ['invalid save state in valid JSON', JSON.stringify({
      schemaVersion: 9, state: { currentDay: 42, rngSeed: 7, eventHistory: [], worldMap: {} },
    })],
  ])('does not rotate %s over the backup when saving after recovery', async (_label, corrupt) => {
    const priorGood = saveBytes(37);
    await writeFile(join(saves, 'slot1.json'), corrupt);
    await writeFile(join(saves, 'slot1.json.bak'), priorGood);
    expect(await invoke('load-game')).toBe(corrupt);
    expect(await invoke('load-game-bak')).toBe(priorGood);

    const recovered = saveBytes(38);
    expect(await invoke('save-game', recovered)).toBe(true);
    expect(await invoke('load-game')).toBe(recovered);
    expect(await invoke('load-game-bak')).toBe(priorGood);

    const next = saveBytes(39);
    expect(await invoke('save-game', next)).toBe(true);
    expect(await invoke('load-game')).toBe(next);
    expect(await invoke('load-game-bak')).toBe(recovered);
    expect((await readdir(saves)).sort()).toEqual(['slot1.json', 'slot1.json.bak']);
  });

  it('rotates a readable legacy primary without migrating or re-encoding its backup bytes', async () => {
    const legacy = saveBytes(12, 8);
    await writeFile(join(saves, 'slot1.json'), legacy);
    expect(await invoke('save-game', saveBytes(13))).toBe(true);
    expect(await invoke('load-game-bak')).toBe(legacy);
  });

  it('rejects malformed UTF-8 before replacement characters reach load, export or backup rotation', async () => {
    const damaged = Buffer.concat([Buffer.from(saveBytes(38).slice(0, -1) + ',"label":"'), Buffer.from([0xff]), Buffer.from('"}')]);
    const primary = join(saves, 'slot1.json');
    const backup = join(saves, 'slot1.json.bak');
    await writeFile(primary, damaged);
    await writeFile(backup, damaged);
    await expect(invoke('load-game')).rejects.toThrow();
    expect(await invoke('load-game-bak')).toBeNull();
    expect(await invoke('save-meta')).toMatchObject({ currentDay: null });
    expect(await invoke('export-save')).toBe('unavailable');
    await writeFile(backup, saveBytes(37));
    electron.showSaveDialog.mockResolvedValue({ canceled: false, filePath: join(root, 'snapshot.json') });
    expect(await invoke('export-save')).toBe('backup');
    expect(await readFile(join(root, 'snapshot.json'), 'utf8')).toBe(saveBytes(37));
    expect(await invoke('save-game', saveBytes(39))).toBe(true);
    expect(await invoke('load-game-bak')).toBe(saveBytes(37));
  });

  it('enforces the cap on all reads, including metadata and backup reads', async () => {
    const cap = 10 * 1024 * 1024;
    const primary = join(saves, 'slot1.json');
    const backup = join(saves, 'slot1.json.bak');
    await writeFile(primary, saveBytes(39).padEnd(cap + 1));
    await writeFile(backup, '');
    await truncate(backup, cap * 3 + 1);
    await expect(invoke('load-game')).rejects.toThrow('存档内容过长');
    expect(await invoke('save-meta')).toMatchObject({ currentDay: null });
    expect(await invoke('load-game-bak')).toBeNull();
    expect(await invoke('export-save')).toBe('unavailable');
    await truncate(primary, cap * 3 + 1);
    await expect(invoke('load-game')).rejects.toThrow('存档文件无效或过大');
  });

  it('keeps UTF-8 text and whitespace exact and ignores out-of-range metadata', async () => {
    const text = '{"schemaVersion":9,"savedAt":1e35,"state":{"currentDay":1e900,"eventHistory":["稻田🌾"]}}\r\n';
    const fp = join(saves, 'slot1.json');
    await writeFile(fp, text);
    expect(await invoke('load-game')).toBe(text);
    expect(await invoke('save-meta')).toEqual({ slot: 'slot1', savedAt: (await stat(fp)).mtimeMs, currentDay: null });
  });

  it('两代轮换不会截断或挪用其他写入者的旧暂存文件', async () => {
    const primary = join(saves, 'slot1.json');
    await writeFile(primary, saveBytes(37));
    await writeFile(primary + '.tmp', 'other primary');
    await writeFile(primary + '.bak.tmp', 'other backup');
    expect(await invoke('save-game', saveBytes(38))).toBe(true);
    expect(await invoke('load-game')).toBe(saveBytes(38));
    expect(await invoke('load-game-bak')).toBe(saveBytes(37));
    expect(await readFile(primary + '.tmp', 'utf8')).toBe('other primary');
    expect(await readFile(primary + '.bak.tmp', 'utf8')).toBe('other backup');
    expect(await invoke('save-game', saveBytes(39))).toBe(true);
    const writes = vi.mocked(ipcWriteFile).mock.calls;
    expect(writes).toHaveLength(4);
    expect(new Set(writes.map(([path]) => path)).size).toBe(4);
    for (const [, , options] of writes) expect(options).toMatchObject({ flag: 'wx', flush: true });
  });

  it.skipIf(process.platform !== 'win32').each(['.json.tmp', '.json.bak.tmp'])('暂存 %s 时两套独立 IPC 队列不能交叉发布同槽的主档和备份', async suffix => {
    const previous = new Map(electron.handlers);
    const primary = join(saves, 'slot1.json');
    await writeFile(primary, saveBytes(37));
    const revision = (await preview()).revision!;
    const staged = gate();
    const resume = gate();
    vi.mocked(ipcWriteFile).mockImplementation(async (path, bytes, options) => {
      await writeFile(path, bytes, options);
      if (!String(path).endsWith('.slot1' + suffix)) return;
      staged.open();
      await resume.promise;
    });
    const first = guardedSave(saveBytes(38), revision);
    try {
      await Promise.race([staged.promise, first.then(() => { throw new Error('未进入暂存阶段'); })]);
      vi.resetModules();
      await import('../index');
      expect(electron.handlers.get('save-game')).not.toBe(previous.get('save-game'));
      await expect(guardedSave(saveBytes(39), revision)).rejects.toThrow('另一个窗口正在写入');
      expect(await invoke('load-game')).toBe(saveBytes(37));
      expect(await invoke('save-game', saveBytes(40), 'slot2')).toBe(true);
      resume.open();
      expect(await first).toBe(true);
      expect(await guardedSave(saveBytes(39), revision)).toBe('changed');
      expect(await guardedSave(saveBytes(39), (await preview()).revision!)).toBe(true);
      expect(await invoke('load-game')).toBe(saveBytes(39));
      expect(await invoke('load-game-bak')).toBe(saveBytes(38));
    } finally {
      resume.open();
      await Promise.allSettled([first]);
      electron.handlers = previous;
    }
  });

  it.skipIf(process.platform !== 'win32')('其他实例正在保存空槽时导入不能抢占，解除后可以重试', async () => {
    const primary = join(saves, 'slot1.json');
    const source = join(root, 'import.json');
    await writeFile(source, saveBytes(35));
    electron.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [source] });
    await withSavePublication(primary, async () => {
      await expect(invoke('import-save')).rejects.toThrow('另一个窗口正在写入');
      expect(await readdir(saves)).toEqual([]);
    });
    expect(await invoke('import-save')).toBe('imported');
    expect(await invoke('load-game')).toBe(saveBytes(35));
  });

  it.skipIf(process.platform !== 'win32')('跨进程互斥识别目录联接和大小写，崩溃或自然退出均不留锁', async () => {
    const primary = join(saves, 'slot1.json');
    const alias = join(root, 'alias');
    await realFs.symlink(saves, alias, 'junction');
    // 独立 Node 子进程只加载发布辅助函数。不会创建 Electron 窗口或连接真实档案。
    const probe = (mode: string) => spawnSync(process.execPath, ['--import', 'tsx', '-e', `
      const { withSavePublication } = require('./src/main/savePublication.ts');
      withSavePublication(process.argv[1], async () => {
        if (process.argv[2] === 'crash') process.exit(23);
        console.log('acquired');
        await new Promise(() => {});
      }).catch(error => { console.log(error.message); process.exitCode = 17; });
    `, join(alias, 'SLOT1.JSON'), mode], { timeout: 5000, windowsHide: true, encoding: 'utf8' });
    await withSavePublication(primary, async () => {
      const blocked = probe('busy');
      expect(blocked.status).toBe(17);
      expect(blocked.stdout).toContain('另一个窗口正在写入');
      await withSavePublication(join(root, 'unrelated', 'slot1.json'), async () => {});
    });
    expect(probe('crash').status).toBe(23);
    expect(await invoke('save-game', saveBytes(38))).toBe(true);
    const idle = probe('idle');
    expect(idle.stdout).toContain('acquired');
    expect(idle.status).toBe(0);
    expect(await invoke('save-game', saveBytes(39))).toBe(true);
    expect(await invoke('load-game-bak')).toBe(saveBytes(38));
  }, 20000);

  it.skipIf(process.platform !== 'win32')('本机互斥管道立即关闭连接，不读写载荷', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen');
    try {
      await withSavePublication(join(saves, 'slot1.json'), async () => {
        const path = listen.mock.calls[0]?.[0];
        if (typeof path !== 'string') throw new Error('未使用本机命名管道');
        expect(path).toMatch(/^\\\\\.\\pipe\\bangguolu-save-[a-f0-9]{64}$/);
        await new Promise<void>((resolve, reject) => {
          const socket = createConnection(path);
          socket.on('data', () => reject(new Error('锁不应发送数据')));
          socket.on('error', (err: NodeJS.ErrnoException) => {
            if (err.code !== 'ECONNRESET' && err.code !== 'EPIPE') reject(err);
          });
          socket.on('close', () => resolve());
          socket.setTimeout(1000, () => { socket.destroy(); reject(new Error('连接未关闭')); });
        });
      });
    } finally {
      listen.mockRestore();
    }
  });

  it('leaves both published saves intact if staging the next backup fails', async () => {
    const primary = saveBytes(38);
    const backup = saveBytes(37);
    await writeFile(join(saves, 'slot1.json'), primary);
    await writeFile(join(saves, 'slot1.json.bak'), backup);
    vi.mocked(ipcWriteFile).mockImplementation(async (path, bytes, options) => {
      if (String(path).endsWith('.json.bak.tmp')) throw new Error('backup staging failed');
      await writeFile(path, bytes, options);
    });

    await expect(invoke('save-game', saveBytes(39))).rejects.toThrow('backup staging failed');
    expect((await readdir(saves)).sort()).toEqual(['slot1.json', 'slot1.json.bak']);
    expect(await invoke('load-game')).toBe(primary);
    expect(await invoke('load-game-bak')).toBe(backup);
  });

  it('retires two same-slot saves in arrival order without blocking a different slot', async () => {
    const firstBytes = saveBytes(38);
    const secondBytes = saveBytes(39);
    await writeFile(join(saves, 'slot1.json'), saveBytes(37));
    const firstStaged = gate();
    const releaseFirst = gate();
    let secondEnteredWrite = false;
    // Paths already exist. Make the handler's mkdir step immediate so any unlocked
    // save reaches its write call before we release the first staged request.
    vi.mocked(ipcMkdir).mockResolvedValue(undefined);
    vi.mocked(ipcWriteFile).mockImplementation(async (path, bytes, options) => {
      if (String(path).endsWith('.slot1.json.tmp') && bytes === secondBytes) secondEnteredWrite = true;
      await writeFile(path, bytes, options);
      if (String(path).endsWith('.slot1.json.tmp') && bytes === firstBytes) {
        firstStaged.open();
        await releaseFirst.promise;
      }
    });

    const first = invoke('save-game', firstBytes);
    let second: Promise<unknown> | undefined;
    try {
      await Promise.race([firstStaged.promise, first.then(() => { throw new Error('first save never paused'); })]);
      second = invoke('save-game', secondBytes);
      const independent = invoke('save-game', saveBytes(55), 'slot2');
      // The independent file must actually reach disk while slot1 is paused.
      await vi.waitFor(async () => expect(await invoke('load-game', undefined, 'slot2')).toBe(saveBytes(55)));
      expect(await independent).toBe(true);
      if (secondEnteredWrite) await second; // Drive the old race: B consumed A's staging path.
    } finally {
      releaseFirst.open();
      await Promise.allSettled([first, ...(second ? [second] : [])]);
    }
    expect(await Promise.allSettled([first, second])).toEqual([
      { status: 'fulfilled', value: true },
      { status: 'fulfilled', value: true },
    ]);
    expect(await invoke('load-game')).toBe(secondBytes);
    expect(await invoke('load-game-bak')).toBe(firstBytes);
    expect((await readdir(saves)).sort()).toEqual(['slot1.json', 'slot1.json.bak', 'slot2.json']);
  });

  it('continues pending saves for a slot after its preceding save fails', async () => {
    const previous = saveBytes(37);
    const failing = saveBytes(38);
    const next = saveBytes(39);
    const error = new Error('simulated first write failure');
    await writeFile(join(saves, 'slot1.json'), previous);
    vi.mocked(ipcWriteFile).mockImplementation(async (path, bytes, options) => {
      if (String(path).endsWith('.slot1.json.tmp') && bytes === failing) throw error;
      await writeFile(path, bytes, options);
    });

    const results = await Promise.allSettled([invoke('save-game', failing), invoke('save-game', next)]);
    expect(results).toEqual([{ status: 'rejected', reason: error }, { status: 'fulfilled', value: true }]);
    expect(await invoke('load-game')).toBe(next);
    expect(await invoke('load-game-bak')).toBe(previous);
  });

  it('exports exact primary bytes through the native picker contract, without touching the slot', async () => {
    const primary = join(saves, 'slot1.json');
    const backup = join(saves, 'slot1.json.bak');
    const original = saveBytes(39) + '\r\n';
    const older = saveBytes(38);
    await writeFile(primary, original);
    await writeFile(backup, older);
    const before = [(await stat(primary)).mtimeMs, (await stat(backup)).mtimeMs];
    const destination = join(root, 'my backup.json');
    electron.showSaveDialog.mockResolvedValue({ canceled: false, filePath: destination });

    expect(await invoke('export-save')).toBe('primary');
    expect(electron.showSaveDialog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: '导出存档',
      defaultPath: expect.stringMatching(/邦国录-slot1-\d{4}-\d{2}-\d{2}\.json$/),
      filters: [{ name: '邦国录存档', extensions: ['json'] }],
    }));
    expect(await readFile(destination)).toEqual(Buffer.from(original));
    expect(await readFile(primary, 'utf8')).toBe(original);
    expect(await readFile(backup, 'utf8')).toBe(older);
    expect([(await stat(primary)).mtimeMs, (await stat(backup)).mtimeMs]).toEqual(before);
    expect((await readdir(root)).sort()).toEqual(['my backup.json', 'saves']);
  });

  it.each([false, true])('exports a validated fallback when the primary is missing or invalid (exists: %s)', async (primaryExists) => {
    if (primaryExists) await writeFile(join(saves, 'slot1.json'), 'invalid save bytes');
    await writeFile(join(saves, 'slot1.json.bak'), saveBytes(37));
    const destination = join(root, 'backup export.json');
    electron.showSaveDialog.mockResolvedValue({ canceled: false, filePath: destination });

    expect(await invoke('export-save')).toBe('backup');
    expect(await readFile(destination, 'utf8')).toBe(saveBytes(37));
    expect(await invoke('load-game')).toBe(primaryExists ? 'invalid save bytes' : null);
    expect(await invoke('load-game-bak')).toBe(saveBytes(37));
  });

  it('exports an importable fallback when local read tolerates an out-of-range number', async () => {
    const localOnly = saveBytes(39).replace('"currentDay":39', '"currentDay":39,"lastEventDay":1e999');
    const transferable = saveBytes(37);
    await writeFile(join(saves, 'slot1.json'), localOnly);
    await writeFile(join(saves, 'slot1.json.bak'), transferable);
    await writeFile(join(saves, 'autosave.json'), saveBytes(17));
    expect(saveCodec.deserialize(JSON.parse(localOnly)).lastEventDay).toBe(39);
    const unportable = join(root, 'local-only.json');
    await writeFile(unportable, localOnly);
    electron.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [unportable] });
    expect(await invoke('import-save', undefined, 'slot3')).toBe('incompatible');

    const copy = join(root, 'portable.json');
    electron.showSaveDialog.mockResolvedValue({ canceled: false, filePath: copy });
    expect(await invoke('export-save')).toBe('backup');
    expect(await readFile(copy, 'utf8')).toBe(transferable);
    electron.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [copy] });
    expect(await invoke('import-save', undefined, 'slot2')).toBe('imported');
    expect(await invoke('load-game', undefined, 'slot2')).toBe(transferable);
    expect(await invoke('load-game')).toBe(localOnly);
    expect(await invoke('load-game', undefined, 'autosave')).toBe(saveBytes(17));
  });

  it('skips the picker for invalid sources and writes nothing on cancellation', async () => {
    await writeFile(join(saves, 'slot1.json'), '{}');
    await writeFile(join(saves, 'slot1.json.bak'), '{"incomplete":');
    expect(await invoke('export-save')).toBe('unavailable');
    expect(electron.showSaveDialog).not.toHaveBeenCalled();

    const destination = join(root, 'cancelled.json');
    await writeFile(join(saves, 'slot1.json'), saveBytes(40));
    electron.showSaveDialog.mockResolvedValue({ canceled: true, filePath: destination });
    expect(await invoke('export-save')).toBe('cancelled');
    expect(await readdir(root)).toEqual(['saves']);

    await writeFile(destination, 'existing destination');
    expect(await invoke('export-save')).toBe('cancelled');
    expect(await readFile(destination, 'utf8')).toBe('existing destination');
  });

  it('does not export into any managed save path or change a slot linked to the chosen file', async () => {
    await writeFile(join(saves, 'slot1.json'), saveBytes(39));
    const protectedSlot = join(saves, 'slot2.json');
    await writeFile(protectedSlot, saveBytes(22));
    electron.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: protectedSlot });
    await expect(invoke('export-save')).rejects.toThrow('请选择游戏存档目录以外的位置');
    expect(await readFile(protectedSlot, 'utf8')).toBe(saveBytes(22));

    const alias = join(root, 'alternate.json');
    await link(protectedSlot, alias);
    electron.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: alias });
    expect(await invoke('export-save')).toBe('primary');
    expect(await readFile(alias, 'utf8')).toBe(saveBytes(39));
    expect(await readFile(protectedSlot, 'utf8')).toBe(saveBytes(22));
  });

  it('exports the snapshot taken before the picker, not a new save made while it is open', async () => {
    const captured = saveBytes(39);
    const newer = saveBytes(40);
    const destination = join(root, 'chosen existing file.json');
    await writeFile(join(saves, 'slot1.json'), captured);
    await writeFile(destination, 'old export');
    const pickerOpen = gate();
    const chooseFile = gate();
    electron.showSaveDialog.mockImplementation(async () => {
      pickerOpen.open();
      await chooseFile.promise;
      return { canceled: false, filePath: destination };
    });

    const exporting = invoke('export-save');
    try {
      await Promise.race([pickerOpen.promise, exporting.then(() => { throw new Error('picker did not open'); })]);
      expect(await invoke('save-game', newer)).toBe(true);
      expect(await invoke('load-game')).toBe(newer);
      expect(await readFile(destination, 'utf8')).toBe('old export');
    } finally {
      chooseFile.open();
      await Promise.allSettled([exporting]);
    }
    expect(await exporting).toBe('primary');
    expect(await readFile(destination, 'utf8')).toBe(captured);
    expect(await invoke('load-game')).toBe(newer);
    expect(await invoke('load-game-bak')).toBe(captured);
  });

  it('queues same-slot writes during export capture, and cancellation does not hold the queue', async () => {
    const captured = saveBytes(39);
    const next = saveBytes(40);
    const destination = join(root, 'cancelled export.json');
    await writeFile(join(saves, 'slot1.json'), captured);
    const started = gate();
    const release = gate();
    const picker = gate();
    const cancel = gate();
    vi.mocked(readTransferableSave).mockImplementationOnce(async source => {
      const handle = await realFs.open(source, 'r');
      try {
        started.open();
        await release.promise;
        return await handle.readFile();
      } finally {
        await handle.close();
      }
    });
    electron.showSaveDialog.mockImplementationOnce(async () => {
      picker.open();
      await cancel.promise;
      return { canceled: true, filePath: destination };
    });

    const exporting = invoke('export-save');
    let saving: Promise<unknown> | undefined;
    try {
      await started.promise;
      saving = invoke('save-game', next);
      expect(ipcMkdir).not.toHaveBeenCalled();
      expect(await invoke('save-game', saveBytes(21), 'slot2')).toBe(true);
      release.open();
      await picker.promise;
      expect(await saving).toBe(true);
    } finally {
      release.open();
      cancel.open();
      await Promise.allSettled([exporting, saving]);
    }
    expect(await exporting).toBe('cancelled');
    expect(await readdir(root)).toEqual(['saves']);
    expect(await invoke('load-game')).toBe(next);
    expect(await invoke('load-game-bak')).toBe(captured);
  });

  it('continues the slot queue when export capture fails', async () => {
    await writeFile(join(saves, 'slot1.json'), saveBytes(39));
    const started = gate();
    const release = gate();
    vi.mocked(readTransferableSave).mockImplementationOnce(async () => {
      started.open();
      await release.promise;
      throw new Error('capture failed');
    });
    const exporting = invoke('export-save');
    const expected = expect(exporting).rejects.toThrow('capture failed');
    await started.promise;
    const saving = invoke('save-game', saveBytes(40));
    release.open();
    await expected;
    expect(await saving).toBe(true);
    expect(electron.showSaveDialog).not.toHaveBeenCalled();
    expect(await invoke('load-game')).toBe(saveBytes(40));
  });

  it('preserves source and destination and removes staging when publication fails', async () => {
    const source = join(saves, 'slot1.json');
    await writeFile(source, saveBytes(42));
    const destination = join(root, 'not a replaceable file.json');
    await mkdir(destination);
    await writeFile(join(destination, 'existing'), 'keep me');
    electron.showSaveDialog.mockResolvedValue({ canceled: false, filePath: destination });

    await expect(invoke('export-save')).rejects.toThrow();
    expect(await readFile(source, 'utf8')).toBe(saveBytes(42));
    expect(await readFile(join(destination, 'existing'), 'utf8')).toBe('keep me');
    expect((await readdir(root)).sort()).toEqual(['not a replaceable file.json', 'saves']);
  });

  it.each([9, saveCodec.SAVE_SCHEMA_VERSION])('round-trips a full synthetic v%s export into a different empty manual slot', async (schemaVersion) => {
    const source = join(saves, 'slot1.json');
    const fixture = await readFile('src/renderer/state/__tests__/__fixtures__/save-v9.json');
    const original = schemaVersion === 9 ? fixture : Buffer.from(
      JSON.stringify(saveCodec.serialize(saveCodec.deserialize(JSON.parse(fixture.toString('utf8'))), 100), null, 2) + '\r\n',
    );
    await writeFile(source, original);
    const destination = join(root, '我的存档.json');
    electron.showSaveDialog.mockResolvedValue({ canceled: false, filePath: destination });
    expect(await invoke('export-save')).toBe('primary');
    electron.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [destination] });

    expect(await invoke('import-save', undefined, 'slot2')).toBe('imported');
    expect(electron.showOpenDialog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: '导入存档', properties: ['openFile'], filters: [{ name: '邦国录存档', extensions: ['json'] }],
    }));
    expect(await readFile(destination)).toEqual(original);
    expect(await readFile(source)).toEqual(original);
    expect(await readFile(join(saves, 'slot2.json'))).toEqual(original);
    const imported = await invoke('preview-save-slot', undefined, 'slot2') as SaveSlotPreview;
    expect(imported.primary?.status).toBe('ready');
    if (imported.primary?.status !== 'ready') throw new Error('imported generation is not ready');
    expect(await invoke('read-save-generation', 'primary', 'slot2', imported.primary.hash)).toBe(original.toString('utf8'));
    expect(await invoke('load-game-bak', undefined, 'slot2')).toBeNull();
    expect((await readdir(saves)).sort()).toEqual(['slot1.json', 'slot2.json']);
  });

  it.each([
    ['bad JSON', Buffer.from('{"broken":')],
    ['future schema', Buffer.from(saveBytes(37, 999))],
    ['invalid UTF-8 despite JSON-like text', Buffer.concat([Buffer.from(saveBytes(37).slice(0, -1) + ',"name":"'), Buffer.from([0xff]), Buffer.from('"}')])],
    ['unsafe object key', Buffer.from(saveBytes(37).slice(0, -1) + ',"__proto__":{"payload":true}}')],
    ['malformed game collection', Buffer.from('{"schemaVersion":9,"state":{"rngSeed":7,"eventHistory":{},"currentDay":1}}')],
  ])('rejects %s without a managed write', async (_label, bytes) => {
    const source = join(root, 'import.json');
    await writeFile(source, bytes);
    electron.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [source] });
    expect(await invoke('import-save')).toBe('incompatible');
    expect(await readdir(saves)).toEqual([]);
    expect(await readFile(source)).toEqual(bytes);
  });

  it('refuses oversize input at both the byte and decoded-text ceilings', async () => {
    const source = join(root, 'large.json');
    const cap = 10 * 1024 * 1024;
    electron.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [source] });
    await writeFile(source, saveBytes(37).padEnd(cap + 1, ' '));
    expect(await invoke('import-save')).toBe('incompatible');
    await truncate(source, cap * 3 + 1);
    expect(await invoke('import-save')).toBe('incompatible');
    expect(await readdir(saves)).toEqual([]);
  });

  it('does not use a picker for nonmanual or occupied slots and leaves cancellation empty', async () => {
    const invalidPrimary = join(saves, 'slot1.json');
    const backupOnly = join(saves, 'slot2.json.bak');
    await writeFile(invalidPrimary, 'preserve even if corrupt');
    await writeFile(backupOnly, saveBytes(38));
    await expect(invoke('import-save', undefined, 'autosave')).rejects.toThrow('只能导入到手动存档槽');
    expect(await invoke('import-save')).toBe('occupied');
    expect(await invoke('import-save', undefined, 'slot2')).toBe('occupied');
    expect(electron.showOpenDialog).not.toHaveBeenCalled();

    electron.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [invalidPrimary] });
    expect(await invoke('import-save', undefined, 'slot3')).toBe('cancelled');
    expect(await readFile(invalidPrimary, 'utf8')).toBe('preserve even if corrupt');
    expect(await readFile(backupOnly, 'utf8')).toBe(saveBytes(38));
    expect((await readdir(saves)).sort()).toEqual(['slot1.json', 'slot2.json.bak']);
  });

  it('declines import if a regular save fills the slot while its picker is open', async () => {
    const source = join(root, 'incoming.json');
    await writeFile(source, saveBytes(37));
    const pickerOpen = gate();
    const chooseFile = gate();
    electron.showOpenDialog.mockImplementation(async () => {
      pickerOpen.open();
      await chooseFile.promise;
      return { canceled: false, filePaths: [source] };
    });
    const importing = invoke('import-save');
    try {
      await Promise.race([pickerOpen.promise, importing.then(() => { throw new Error('picker did not open'); })]);
      expect(await invoke('save-game', saveBytes(45))).toBe(true);
    } finally {
      chooseFile.open();
      await Promise.allSettled([importing]);
    }
    expect(await importing).toBe('occupied');
    expect(await invoke('load-game')).toBe(saveBytes(45));
    expect(await readdir(saves)).toEqual(['slot1.json']);
  });

  it('lets only one of two racing imports claim the same empty slot', async () => {
    const source = join(root, 'incoming.json');
    await writeFile(source, saveBytes(37));
    const bothOpen = gate();
    const chooseFiles = gate();
    electron.showOpenDialog.mockImplementation(async () => {
      if (electron.showOpenDialog.mock.calls.length === 2) bothOpen.open();
      await chooseFiles.promise;
      return { canceled: false, filePaths: [source] };
    });
    const imports = [invoke('import-save'), invoke('import-save')];
    try {
      await Promise.race([bothOpen.promise, ...imports.map(p => p.then(() => { throw new Error('picker did not open'); }))]);
    } finally {
      chooseFiles.open();
      await Promise.allSettled(imports);
    }
    expect((await Promise.all(imports)).sort()).toEqual(['imported', 'occupied']);
    expect(await invoke('load-game')).toBe(saveBytes(37));
    expect(await readdir(saves)).toEqual(['slot1.json']);
  });
});
