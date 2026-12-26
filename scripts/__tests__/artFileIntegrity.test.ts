import { crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { pngProblem, webpProblem, type ReadBytes } from '../artFileIntegrity';

// Container fixtures use opaque placeholder payloads, with no decoding or file IO.
function inspect(buffer: Buffer, check: typeof pngProblem) {
  const reader: ReadBytes = (offset, length) => {
    if (length > 65536 || offset + length > buffer.length) throw new Error('unbounded read');
    return buffer.subarray(offset, offset + length);
  };
  return check(reader, buffer.length);
}

function pngChunk(type: string, data: Buffer = Buffer.alloc(0)) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const ihdr = pngChunk('IHDR', Buffer.from('00000001000000010806000000', 'hex'));
const idat = pngChunk('IDAT', Buffer.alloc(65540, 1));
const iend = pngChunk('IEND');
const png = (...chunks: Buffer[]) => inspect(Buffer.concat([signature, ...chunks]), pngProblem);

function webp(...chunks: string[]) {
  const file = Buffer.from('524946460000000057454250' + chunks.join(''), 'hex');
  file.writeUInt32LE(file.length - 8, 4);
  return inspect(file, webpProblem);
}
const losslessFrame = '5650384c060000002f0000000000';
const lossyFrame = '565038200b0000000000009d012a010001000000';

describe('read-only container integrity', () => {
  it('blocks the two incomplete headers formerly accepted', () => {
    expect(png(ihdr.subarray(0, 16))).toContain('长度越界');
    expect(webp('4a554e4b0400000000000000')).toContain('缺少静态图像帧');
  });

  it('streams PNG checksums across block boundaries and catches a single changed byte', () => {
    expect(png(ihdr, idat, iend)).toBeUndefined();
    const damaged = Buffer.from(idat);
    damaged[8 + 65536] = 2;
    expect(png(ihdr, damaged, iend)).toContain('IDAT 校验值错误');
    expect(png(ihdr, idat, pngChunk('tEXt', Buffer.from('x')).fill(1, 8, 9), iend)).toContain('tEXt 校验值错误');
  });

  it('rejects missing or repeated required chunks, zero dimensions and trailing data', () => {
    expect(png(idat, iend)).toContain('IHDR');
    expect(png(ihdr, ihdr, idat, iend)).toContain('重复');
    expect(png(pngChunk('IHDR', Buffer.alloc(13)), idat, iend)).toContain('尺寸');
    expect(png(ihdr, iend)).toContain('IDAT');
    expect(png(ihdr, idat)).toContain('IEND');
    expect(png(ihdr, idat, iend, iend)).toContain('多余数据');
  });

  it('checks WebP frame headers, padding, canvas dimensions and duplicate frames', () => {
    expect(webp(losslessFrame)).toBeUndefined();
    expect(webp(lossyFrame)).toBeUndefined();
    expect(webp(lossyFrame.slice(0, -2))).toContain('填充越界');
    expect(webp(lossyFrame.replace('9d012a', '9d012b'))).toContain('帧头无效');
    expect(webp(losslessFrame.replace('2f00', '2e00'))).toContain('帧头无效');
    expect(webp(lossyFrame, losslessFrame)).toContain('重复帧');
    expect(webp('565038580a00000000000000010000000000', losslessFrame)).toContain('尺寸不一致');
    expect(webp('565038580a00000002000000000000000000', losslessFrame)).toContain('动画');
  });

  it('handles every truncated prefix safely', () => {
    const full = Buffer.concat([signature, ihdr, pngChunk('IDAT', Buffer.alloc(4)), iend]);
    for (let i = 0; i < full.length; i++) expect(inspect(full.subarray(0, i), pngProblem)).toBeTruthy();
    const riff = Buffer.from('524946461800000057454250' + lossyFrame, 'hex');
    for (let i = 0; i < riff.length; i++) {
      if (i >= 8) riff.writeUInt32LE(i - 8, 4);
      expect(inspect(riff.subarray(0, i), webpProblem)).toBeTruthy();
    }
  });
});
