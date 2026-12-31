import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';

/**
 * All save readers use the same size/encoding contract. The historic write cap
 * counts JS string units, so a Chinese save may use up to three times as many
 * UTF-8 bytes. Keep bytes for exact backup/export and text for validation.
 */
export async function readSaveSnapshot(path: string, maxUnits: number): Promise<{ bytes: Buffer; json: string }> {
  if (!(await lstat(path)).isFile()) throw new Error('存档路径不是普通文件');
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  let bytes: Buffer;
  try {
    const info = await file.stat({ bigint: true });
    const size = Number(info.size);
    if (!info.isFile() || size > maxUnits * 3) throw new Error('存档文件无效或过大');
    // Check for growth without reading an unbounded stream. Always read from
    // this handle so an atomic rename cannot mix two generations.
    const buffer = Buffer.allocUnsafe(size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new Error('读取期间存档大小发生变化，请重试');
    // Recheck the same handle: an in-place rewrite can change the bytes without changing the length.
    const after = await file.stat({ bigint: true });
    if (after.size !== info.size || after.mtimeNs !== info.mtimeNs) {
      throw new Error('读取期间存档内容发生变化，请重试');
    }
    bytes = buffer.subarray(0, offset);
  } finally {
    await file.close();
  }

  // Do not turn invalid byte sequences in a valid-looking JSON string into
  // replacement characters. Preserve a BOM for JSON.parse to reject.
  const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  if (json.length > maxUnits) throw new Error('存档内容过长');
  return { bytes, json };
}
