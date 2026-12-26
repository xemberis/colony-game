import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath, stat, unlink } from 'fs/promises';
import { createServer } from 'node:net';
import { basename, dirname, join } from 'node:path';

/** Windows 仅借用命名管道的独占名称，不传数据，不占用端口，进程退出时由系统释放。 */
export async function withSavePublication<T>(primary: string, publish: () => Promise<T>): Promise<T> {
  const directory = dirname(primary);
  await mkdir(directory, { recursive: true });
  if (process.platform !== 'win32') return publish();
  // 联接目录、路径大小写与驱动器别名都指向同一个卷和目录编号。
  const info = await stat(directory, { bigint: true });
  const key = info.ino !== 0n ? `${info.dev}:${info.ino}` : (await realpath(directory)).toLowerCase();
  const id = createHash('sha256').update(key + '/' + basename(primary).toLowerCase()).digest('hex');
  const server = createServer({ pauseOnConnect: true }, socket => socket.destroy());
  server.unref();
  const acquired = await new Promise<boolean>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') resolve(false);
      else reject(new Error('无法独占该存档槽，请稍后重试', { cause: error }));
    });
    server.listen(`\\\\.\\pipe\\bangguolu-save-${id}`, () => resolve(true));
  });
  if (!acquired) throw new Error('另一个窗口正在写入此存档槽，未执行操作。请稍后重试。');
  try {
    return await publish();
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

/** 每次写入只拥有自己的暂存路径。调用方以 wx 新建，禁止截断已经存在的文件。 */
export async function withSaveTemporary<T>(template: string, operation: (path: string) => Promise<T>): Promise<T> {
  const path = join(dirname(template), `.${randomUUID()}.${basename(template)}`);
  let owned = true;
  try {
    return await operation(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') owned = false;
    throw error;
  } finally {
    if (owned) await unlink(path).catch(() => {});
  }
}
