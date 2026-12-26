/** Build an isolated production renderer. Instrumentation never enters the normal build. */
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, cpSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const id = process.argv[2];
if (!/^[a-z0-9-]+$/.test(id || '')) throw Error('Expected snapshot name');
const dest = join(root, '.temp', id);
if (!existsSync(dest)) {
  mkdirSync(dest, {recursive:true});
  for (const p of ['src','public','resources','package.json','package-lock.json','electron.vite.config.ts','tsconfig.base.json','tsconfig.main.json','tsconfig.renderer.json','tsconfig.preload.json'])
    cpSync(join(root,p),join(dest,p),{recursive:true});
  const sources=readdirSync(dest,{recursive:true}).filter(f=>statSync(join(dest,f)).isFile()).sort();
  writeFileSync(join(dest,'inputs.sha256'),sources.map(f=>createHash('sha256').update(readFileSync(join(dest,f))).digest('hex')+' '+f).join('\n'));
} else if (!existsSync(join(dest,'inputs.sha256'))) throw Error('Use a fresh snapshot name');
const mainPath = join(dest, 'src/main/index.ts');
const profile = join(dest,'qa-profile').replaceAll('\\','/');
const main = readFileSync(mainPath,'utf8').replaceAll('D:/colony-game/user-data/'+'$'+'{USER_NAMESPACE}',profile)
 .replace('mainWindow?.maximize();','mainWindow?.setContentSize(1440, 900);')
 .replace('mainWindow?.show();','mainWindow?.showInactive();');
if (main.includes('D:/colony-game/user-data/') || !main.includes(profile)) throw Error('Profile isolation failed');
writeFileSync(mainPath,main);
const entry=join(dest,'src/renderer/main.ts');
if(!readFileSync(entry,'utf8').includes('window.copperQA')) writeFileSync(entry,
  "\nimport {serialize,deserialize} from './state/saveLoad';\nimport {generateMap} from './state/mapGen';\nimport {BUILDINGS} from './data/buildings';\nwindow.copperQA={game,store,serialize,deserialize,generateMap,BUILDINGS};\n",{flag:'a'});
execFileSync(process.execPath,[resolve(dirname(require.resolve('electron-vite/package.json')),'bin/electron-vite.js'),'build'], {cwd:dest,stdio:'inherit'});
const dir=join(dest,'dist');
const files=require('node:fs').readdirSync(dir,{recursive:true}).filter(f=>require('node:fs').statSync(join(dir,f)).isFile()).sort();
const sha = s=>createHash('sha256').update(s).digest('hex');
const manifest=files.map(f=>sha(readFileSync(join(dir,f)))+'  '+f).join('\n');
writeFileSync(join(dest,'dist.sha256'),manifest);
console.log(id,sha(manifest));
