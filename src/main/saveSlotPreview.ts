import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { deserialize, SAVE_SCHEMA_VERSION } from '../renderer/state/saveLoad';
import { summarizeSave, type SaveGeneration, type SaveProgress, type SaveSlotPreview } from '../shared/saveMeta';
import { readSaveSnapshot } from './saveSnapshot';

interface FileSnapshot {
  savedAt: number;
  content?: { json: string; hash: string };
}

const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

// 三个手动槽各两代，额外保留一轮轮换的余量。只缓存验证后的标量摘要，不保留 JSON 或地图。
// 每次都重读字节并比较内容，不能按文件名、修改时间或大小判断命中。
const MAX_PREVIEWS = 12;
const summaries = new Map<string, { progress: SaveProgress; embeddedTime?: number }>();

async function snapshot(path: string, maxUnits: number): Promise<FileSnapshot | null> {
  let savedAt = 0;
  try {
    const stat = await lstat(path);
    savedAt = stat.mtimeMs;
    const { bytes, json } = await readSaveSnapshot(path, maxUnits);
    return { savedAt, content: { json, hash: digest(bytes) } };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    // 权限不足、超大或无法解码时仍可独立检查另一代，不能把读失败当空槽。
    return { savedAt };
  }
}

function describe(snapshot: FileSnapshot | null): SaveGeneration | null {
  if (!snapshot) return null;
  const { savedAt, content } = snapshot;
  if (!content) return { status: 'unreadable', savedAt };
  try {
    let entry = summaries.get(content.hash);
    if (!entry) {
      const raw = JSON.parse(content.json);
      if (typeof raw?.schemaVersion === 'number' && raw.schemaVersion > SAVE_SCHEMA_VERSION) {
        return { status: 'newer', savedAt };
      }
      const report = { usedTownCopy: false };
      const summary = summarizeSave(deserialize(raw, report));
      if (report.usedTownCopy) summary.usedTownCopy = true;
      const progress = Object.freeze(summary);
      const ts = raw.savedAt;
      const embeddedTime = typeof ts === 'number' && ts > 0 && Number.isFinite(new Date(ts).getTime()) ? ts : undefined;
      entry = { progress, embeddedTime };
      if (summaries.size >= MAX_PREVIEWS) summaries.delete(summaries.keys().next().value!);
      summaries.set(content.hash, entry);
    }
    return { status: 'ready', progress: entry.progress, hash: content.hash, savedAt: entry.embeddedTime ?? savedAt };
  } catch {
    return { status: 'damaged', savedAt };
  }
}

async function readPair(primary: string, maxUnits: number) {
  const [current, backup] = await Promise.all([snapshot(primary, maxUnits), snapshot(`${primary}.bak`, maxUnits)]);
  // 两个位置都参与比较，防止在已确认覆盖后轮换掉刚出现的备份。相同时间、长度也须识别内容变化。
  const revision = (current && !current.content) || (backup && !backup.content)
    ? null : digest(`${current?.content?.hash ?? '-'}:${backup?.content?.hash ?? '-'}`);
  return { current, backup, revision };
}

export async function previewSaveSlot(primary: string, maxUnits: number): Promise<SaveSlotPreview> {
  const { current, backup, revision } = await readPair(primary, maxUnits);
  const a = describe(current);
  const b = describe(backup);
  // 轮换会同时影响两代。新版记录必须等支持它的版本处理。
  return { primary: a, backup: b, revision: a?.status === 'newer' || b?.status === 'newer' ? null : revision };
}

export async function matchesSavePreview(primary: string, maxUnits: number, expected: unknown): Promise<boolean> {
  const actual = await previewSaveSlot(primary, maxUnits);
  if (expected === undefined) {
    // 旧桥接没有内容摘要，仍不能破坏高版本主档或备份。
    if (actual.primary?.status === 'newer' || actual.backup?.status === 'newer') throw new Error('存档版本较新，不能覆盖');
    return true;
  }
  return typeof expected === 'string' && expected === actual.revision;
}

/** 按玩家选中的那一代读取。内容变更时不自动切换到另一代。 */
export async function readSaveGeneration(path: string, maxUnits: number, hash: unknown): Promise<string | null> {
  if (typeof hash !== 'string') return null;
  const file = await snapshot(path, maxUnits);
  return file?.content?.hash === hash ? file.content.json : null;
}

/** 在动原槽之前确认新快照可被实际读档流程接受，写入时仍保留原字节。 */
export function validateNewSnapshot(json: string): void {
  try {
    deserialize(JSON.parse(json));
  } catch {
    throw new Error('当前进度无法通过读档校验，原存档未改动');
  }
}
