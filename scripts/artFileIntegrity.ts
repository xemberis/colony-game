import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { crc32 } from 'node:zlib';

/** Reads are consumed immediately. The file reader reuses a single bounded buffer. */
export type ReadBytes = (offset: number, length: number) => Buffer;
const BLOCK_SIZE = 64 * 1024;

export function pngProblem(read: ReadBytes, size: number): string | undefined {
  if (size < 8 || read(0, 8).toString('hex') !== '89504e470d0a1a0a') return 'PNG 签名不完整';
  let dataSize = 0;
  for (let offset = 8; offset < size;) {
    if (size - offset < 12) return 'PNG 数据块头或校验值截断';
    const header = read(offset, 8);
    const length = header.readUInt32BE();
    const type = header.toString('latin1', 4);
    if (!/^[a-zA-Z]{4}$/.test(type)) return 'PNG 数据块名无效';
    if (length > 0x7fffffff || length + 12 > size - offset) return `PNG ${type} 长度越界`;
    if (offset === 8 && type !== 'IHDR') return 'PNG 缺少 IHDR 文件头';
    let sum = crc32(header.subarray(4));
    const end = offset + 8 + length;
    for (let cursor = offset + 8; cursor < end; cursor += BLOCK_SIZE) {
      sum = crc32(read(cursor, Math.min(end - cursor, BLOCK_SIZE)), sum);
    }
    if (sum !== read(end, 4).readUInt32BE()) return `PNG ${type} 校验值错误`;
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) return 'PNG IHDR 重复或长度错误';
      const dimensions = read(offset + 8, 8);
      if (dimensions.readInt32BE() <= 0 || dimensions.readInt32BE(4) <= 0) return 'PNG 尺寸无效';
    }
    if (type === 'IDAT') dataSize += length;
    offset = end + 4;
    if (type === 'IEND') {
      if (length || offset !== size) return 'PNG IEND 长度错误或文件末尾有多余数据';
      return dataSize ? undefined : 'PNG 缺少 IDAT 图像数据';
    }
  }
  return 'PNG 缺少 IEND 结束块';
}

/** Static WebP only. This checks the container and frame header, not compressed pixels. */
export function webpProblem(read: ReadBytes, size: number): string | undefined {
  if (size < 12) return 'WebP 文件头截断';
  const header = read(0, 12);
  if (header.toString('latin1', 0, 4) !== 'RIFF' || header.toString('latin1', 8) !== 'WEBP'
    || header.readUInt32LE(4) + 8 !== size) return 'WebP 文件头或长度异常';
  let canvas: string | undefined;
  let frame: string | undefined;
  for (let offset = 12; offset < size;) {
    if (size - offset < 8) return 'WebP 数据块头截断';
    const chunk = read(offset, 8);
    const type = chunk.toString('latin1', 0, 4);
    const length = chunk.readUInt32LE(4);
    const start = offset + 8;
    offset = start + length + length % 2;
    if (offset > size) return 'WebP 数据块长度或填充越界';
    if (type === 'VP8X') {
      if (start !== 20 || length !== 10) return 'WebP VP8X 位置或长度错误';
      const data = read(start, 10);
      if (data.readUInt8() & 2) return '动画 WebP 超出静态素材核验范围';
      canvas = `${data.readUIntLE(4, 3) + 1}x${data.readUIntLE(7, 3) + 1}`;
    } else if (type === 'VP8 ' || type === 'VP8L') {
      if (frame) return '静态 WebP 存在重复帧';
      if (type === 'VP8 ') {
        if (length <= 10) return 'WebP VP8 数据截断';
        const data = read(start, 10);
        if ((data.readUInt8() & 1) || data.readUIntBE(3, 3) !== 0x9d012a) return 'WebP VP8 帧头无效';
        const width = data.readUInt16LE(6) & 0x3fff;
        const height = data.readUInt16LE(8) & 0x3fff;
        if (!width || !height) return 'WebP 尺寸无效';
        frame = `${width}x${height}`;
      } else {
        if (length <= 5) return 'WebP VP8L 数据截断';
        const data = read(start, 5);
        const packed = data.readUInt32LE(1);
        if (data.readUInt8() !== 0x2f || packed >>> 29) return 'WebP VP8L 帧头无效';
        frame = `${(packed & 0x3fff) + 1}x${((packed >>> 14) & 0x3fff) + 1}`;
      }
    }
  }
  if (!frame) return 'WebP 缺少静态图像帧';
  if (canvas && canvas !== frame) return 'WebP 画布与帧尺寸不一致';
}

export function imageProblem(path: string, kind: 'png' | 'webp'): string | undefined {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const buffer = Buffer.allocUnsafe(BLOCK_SIZE);
    const read: ReadBytes = (offset, length) => {
      let done = 0;
      while (done < length) {
        const count = readSync(fd, buffer, done, length - done, offset + done);
        if (!count) throw new Error('文件读取中途结束');
        done += count;
      }
      return buffer.subarray(0, length);
    };
    return kind === 'png' ? pngProblem(read, size) : webpProblem(read, size);
  } finally {
    closeSync(fd);
  }
}
