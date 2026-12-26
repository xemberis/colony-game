import { basename, extname } from 'node:path';
import type { ArtAssetDef } from '../src/renderer/data/artManifest';

// Source names that intentionally differ from their optimized runtime names.
const aliases = new Map([
  ['Bangguolu-Flood-Event-Art', 'story_dike_breach'],
  ['ui_frontier', 'frontier_title'],
  ['ui_paper', 'decision_paper'],
]);

/** Reconcile production PNGs only. Prior builds and concept sketches are not assets. */
export function matchArtSources(files: readonly string[], manifest: readonly ArtAssetDef[]) {
  const names = new Map<string, ArtAssetDef[]>();
  for (const item of manifest) {
    if (!item.required) continue;
    const stem = basename(item.path, extname(item.path));
    names.set(stem, [...(names.get(stem) ?? []), item]);
  }
  const matches: { source: string; asset: ArtAssetDef }[] = [];
  const concepts: string[] = [];
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const file of files) {
    const ext = extname(file);
    if (ext.toLowerCase() !== '.png') continue;
    const stem = basename(file, ext);
    if (stem === 'Bangguolu-Flood-Decision-UI') {
      concepts.push(file);
      continue;
    }
    const hits = names.get(aliases.get(stem) ?? stem) ?? [];
    if (hits.length !== 1) {
      problems.push(`${file} 对应 ${hits.length} 个运行时条目，请核对文件名或补充映射`);
      continue;
    }
    const asset = hits[0]!;
    const earlier = seen.get(asset.key);
    if (earlier) problems.push(`${earlier} 和 ${file} 同时指向 ${asset.key}，请核对版本`);
    seen.set(asset.key, file);
    matches.push({ source: file, asset });
  }
  if (!matches.length) problems.push('未找到可匹配的 PNG 母稿');
  return { matches, concepts, problems };
}
