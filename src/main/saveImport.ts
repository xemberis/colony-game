import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { deserialize } from '../renderer/state/saveLoad';
import { readSaveSnapshot } from './saveSnapshot';

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}

async function entryExists(path: string): Promise<boolean> {
  try {
    // Broken links and non-file entries also reserve the managed name.
    await lstat(path);
    return true;
  } catch (err) {
    if (hasCode(err, 'ENOENT')) return false;
    throw err;
  }
}

export async function importSlotOccupied(primary: string): Promise<boolean> {
  return await entryExists(primary) || await entryExists(`${primary}.bak`);
}

/** Check that the exact bytes can cross devices through the manual-slot importer. */
export async function readTransferableSave(filePath: string, maxSaveUnits: number): Promise<Buffer | null> {
  try {
    const { bytes, json } = await readSaveSnapshot(filePath, maxSaveUnits);
    const parsed: unknown = JSON.parse(json, (key, value: unknown) => {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor' ||
          (typeof value === 'number' && !Number.isFinite(value))) {
        throw new Error('Unsafe save data');
      }
      return value;
    });
    if (!parsed || typeof parsed !== 'object' || !('schemaVersion' in parsed) ||
        !Number.isInteger(parsed.schemaVersion)) return null;
    deserialize(parsed);
    return bytes;
  } catch {
    return null;
  }
}

/** Publish only into a physically empty slot. Never fall back to an overwriting rename. */
export async function publishSaveImport(primary: string, bytes: Buffer): Promise<'imported' | 'occupied'> {
  const directory = dirname(primary);
  await mkdir(directory, { recursive: true });
  if (await importSlotOccupied(primary)) return 'occupied';
  const temporary = join(directory, `.${randomUUID()}.bangguolu-import.tmp`);
  const file = await open(temporary, 'wx');
  try {
    try {
      await file.writeFile(bytes);
    } finally {
      await file.close();
    }
    if (await importSlotOccupied(primary)) return 'occupied';
    try {
      // Same-directory hard linking atomically publishes the staged bytes and fails on an existing primary.
      await link(temporary, primary);
    } catch (err) {
      if (hasCode(err, 'EEXIST')) return 'occupied';
      throw err;
    }
    return 'imported';
  } finally {
    await unlink(temporary).catch(() => {});
  }
}
