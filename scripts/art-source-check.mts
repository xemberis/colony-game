import { readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { ART_MANIFEST } from '../src/renderer/data/artManifest';
import { matchArtSources } from './artSourceAudit';
import { imageProblem } from './artFileIntegrity';

const root = resolve(import.meta.dirname, '..');
const originals = process.argv[2] ? resolve(process.argv[2]) : resolve(root, '..', 'colony-game-art-source');

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(full);
    return entry.isFile() ? [relative(originals, full)] : [];
  });
}

const files = listFiles(originals).sort();
const { matches, concepts, problems } = matchArtSources(files, ART_MANIFEST);
function inspect(base: string, file: string, kind: 'png' | 'webp') {
  try {
    const problem = imageProblem(join(base, file), kind);
    if (problem) problems.push(`${file}：${problem}`);
  } catch (err) {
    problems.push(`${file} 读取失败，${String(err)}`);
  }
}

// Unmatched PNGs, concepts and historical WebPs also need integrity checks.
const pngs = files.filter(file => /\.png$/i.test(file));
const previous = files.filter(file => /\.webp$/i.test(file));
for (const file of pngs) inspect(originals, file, 'png');
for (const file of previous) inspect(originals, file, 'webp');
for (const { source, asset } of matches) {
  inspect(join(root, 'public'), asset.path, 'webp');
  console.log(`${source} → ${asset.key} → ${asset.path}`);
}
console.log(`只读核验 PNG ${pngs.length}，源目录 WebP ${previous.length}，运行时 WebP ${matches.length}`);
console.log(`文件 ${files.length}，匹配母稿 ${matches.length}，概念图 ${concepts.length}，问题 ${problems.length}`);
for (const issue of problems) console.error(issue);
if (problems.length) process.exitCode = 1;
