import { randomUUID } from 'node:crypto';
import { open, realpath, rename, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';

/** Publish an exact copy outside the managed save slots. The native picker owns the destination. */
export async function writeSaveExport(filePath: string, bytes: Buffer, savesDir: string): Promise<void> {
  const destinationDir = await realpath(dirname(filePath));
  const managedDir = await realpath(savesDir);
  const inside = relative(managedDir, destinationDir);
  if (inside === '' || (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))) {
    throw new Error('请选择游戏存档目录以外的位置');
  }

  const temporary = join(destinationDir, `.${randomUUID()}.bangguolu-export.tmp`);
  const handle = await open(temporary, 'wx');
  try {
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    // Unlike in-place writes, replacement also leaves a hard-linked source file untouched.
    await rename(temporary, join(destinationDir, basename(filePath)));
  } finally {
    await unlink(temporary).catch(() => {});
  }
}
