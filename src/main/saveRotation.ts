import { rename, writeFile } from 'fs/promises';
import { withSaveTemporary } from './savePublication';
import { deserialize } from '../renderer/state/saveLoad';
import { readSaveSnapshot } from './saveSnapshot';

/** Read a snapshot without re-encoding it, only if it passes the game's load checks. */
export async function readValidatedSave(path: string, maxSaveUnits: number): Promise<Buffer | null> {
  try {
    const { bytes, json } = await readSaveSnapshot(path, maxSaveUnits);
    deserialize(JSON.parse(json));
    return bytes;
  } catch {
    // A missing, unreadable or invalid primary is not a valid recovery point.
    return null;
  }
}

/** Retain the existing backup unless the previous primary passes the game's load checks. */
export async function rotateSaveBackup(primary: string, backup: string, maxSaveUnits: number): Promise<void> {
  const bytes = await readValidatedSave(primary, maxSaveUnits);
  if (bytes === null) return;

  // Publish the exact validated bytes, without re-reading the primary or truncating the current backup.
  await withSaveTemporary(`${backup}.tmp`, async temporaryBackup => {
    await writeFile(temporaryBackup, bytes, { flush: true, flag: 'wx' });
    await rename(temporaryBackup, backup);
  });
}
