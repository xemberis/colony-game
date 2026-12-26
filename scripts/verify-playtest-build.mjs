import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';

async function fingerprint(path) {
  if (extname(path).toLowerCase() !== '.exe') throw new Error('预期为 Windows EXE 文件');
  const info = await stat(path);
  if (!info.isFile()) throw new Error('路径不是文件');
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return { name: basename(path), hash: hash.digest('hex') };
}

const paths = process.argv.slice(2);
if (paths.length !== 2) {
  console.error('用法：node scripts/verify-playtest-build.mjs <已自测的便携版.exe> <准备发出的副本.exe>');
  process.exitCode = 2;
} else {
  try {
    const [tested, outgoing] = await Promise.all(paths.map(fingerprint));
    console.log(`基准文件：${tested.name}  ${tested.hash}`);
    console.log(`待核对副本：${outgoing.name}  ${outgoing.hash}`);
    if (tested.hash !== outgoing.hash) {
      console.error('两份文件并非同一个构建；请用已自测的原件重新复制后再核对。');
      process.exitCode = 1;
    } else {
      console.log('两份文件一致。请把此 SHA-256 记入试玩记录。');
    }
  } catch (error) {
    console.error(`无法核对：${error.code ?? error.message}`);
    process.exitCode = 2;
  }
}
