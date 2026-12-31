import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { readSaveSnapshot } from '../saveSnapshot';

vi.mock('node:fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, open: vi.fn(real.open) };
});

const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

it('rejects a same-length save written in place between two reads', async () => {
  const root = await real.mkdtemp(join(tmpdir(), 'colony-snapshot-'));
  const path = join(root, 'fixture.json');
  const before = '{"grain":80,"people":12}';
  const after = '{"grain":90,"people":42}';
  const firstTime = new Date('2026-12-30T00:00:00Z');
  const updatedTime = new Date('2026-12-31T00:00:00Z');
  try {
    await real.writeFile(path, before);
    await real.utimes(path, firstTime, firstTime);
    vi.mocked(open).mockImplementationOnce(async (file, flags) => {
      const handle = await real.open(file, flags);
      const read = handle.read.bind(handle);
      return Object.assign(handle, {
        async read(buffer: Buffer, offset: number, length: number, position: number) {
          if (position !== 0) return read(buffer, offset, length, position);
          const result = await read(buffer, offset, before.indexOf('"people"'), position);
          await real.writeFile(path, after);
          await real.utimes(path, updatedTime, updatedTime);
          return result;
        },
      });
    });

    await expect(readSaveSnapshot(path, 100)).rejects.toThrow('读取期间存档内容发生变化');
    expect((await readSaveSnapshot(path, 100)).json).toBe(after);
  } finally {
    await real.rm(root, { recursive: true, force: true });
  }
});

it('keeps reading one generation during an attempted atomic replacement', async () => {
  const root = await real.mkdtemp(join(tmpdir(), 'colony-snapshot-rename-'));
  const path = join(root, 'fixture.json');
  const next = join(root, 'replacement.json');
  const before = '{"grain":80,"people":12}';
  const after = '{"grain":90,"people":42}';
  let replaced = false;
  try {
    await real.writeFile(path, before);
    await real.writeFile(next, after);
    vi.mocked(open).mockImplementationOnce(async (file, flags) => {
      const handle = await real.open(file, flags);
      try {
        await real.rename(next, path);
        replaced = true;
      } catch (error) {
        if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') {
          await handle.close();
          throw error;
        }
        // Some Windows filesystems deny replacement until the read handle closes.
      }
      return handle;
    });
    expect((await readSaveSnapshot(path, 100)).json).toBe(before);
    if (!replaced) await real.rename(next, path);
    expect((await readSaveSnapshot(path, 100)).json).toBe(after);
  } finally {
    await real.rm(root, { recursive: true, force: true });
  }
});
