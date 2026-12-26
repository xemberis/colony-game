/** Assemble a local demo using the verified renderer. No player or test profile is copied. */
import {cpSync,existsSync,mkdirSync,readFileSync,writeFileSync,readdirSync,appendFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve,join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {fixture} from './fixture.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const id=process.argv[2];
if(!/^[a-z0-9-]+$/.test(id||''))throw Error('snapshot required');
const outputId=process.argv[3]||id;
if(!/^[a-z0-9-]+$/.test(outputId))throw Error('invalid output folder');
const base=join(root,'.temp',id),dir=base+'-play',folder=join(root,'artifacts',outputId);
if(existsSync(dir))throw Error('Use a fresh demo name to protect existing saves');
for (const line of readFileSync(join(base,'dist.sha256'),'utf8').split('\n')) {
  const [sum,p]=line.split('  ');
  if(createHash('sha256').update(readFileSync(join(base,'dist',p))).digest('hex')!==sum)throw Error('Snapshot mismatch '+p);
}
mkdirSync(dir,{recursive:true});
mkdirSync(folder,{recursive:true});
for(const p of ['dist','resources'])cpSync(join(base,p),join(dir,p),{recursive:true});
writeFileSync(join(dir,'package.json'),JSON.stringify({name:'copper-local-demo',type:'module',main:'dist/main/index.js',version:'1.0.0'}));
const path=join(dir,'dist/main/index.js');
const old=base.replaceAll('\\','/')+'/qa-profile',profile=dir.replaceAll('\\','/')+'/qa-profile';
const main=readFileSync(path,'utf8').replaceAll(old,profile)
  .replace('mainWindow?.showInactive();','mainWindow?.show();')
  .replace(/console\.warn\("\[main\] cannot use D: drive.*?;/,'throw err;');
if(main.includes('D:/colony-game/user-data/')||main.includes(old)||!main.includes(profile)||main.includes('falling back to default'))throw Error('Profile isolation failed');
writeFileSync(path,main);
const assets=join(dir,'dist/renderer/assets');
const entry=readdirSync(assets).find(f=>/^index-.*\.js$/.test(f));
appendFileSync(join(assets,entry),`
;(()=>{
  const q=window.copperQA;
  if (location.hash==='#menu')return;
  function enter(){
    if(!q.game.scene.isActive('ModeSelectScene'))return requestAnimationFrame(enter);
    (${fixture.toString()})('forge');
    q.game.scene.getScene('ModeSelectScene').scene.start('GameScene');
    requestAnimationFrame(frame);
  }
  function frame(){
    const r=q.game.scene.getScene('GameScene')?.mapRenderer;
    if(!r||!q.game.scene.isActive('UIScene'))return requestAnimationFrame(frame);
    r.setMapZoom(1.27);
    r.centerOnTile(40,40);
  }
  requestAnimationFrame(enter);
})();\n`);
const files=readFileSync(join(base,'dist.sha256'),'utf8').split('\n').map(line=>line.split('  ')[1]);
writeFileSync(join(dir,'dist.sha256'),files.map(p=>createHash('sha256').update(readFileSync(join(dir,'dist',p))).digest('hex')+'  '+p).join('\n'));
const launch=['@echo off','setlocal','cd /d "%~dp0..\\.."','set "ELECTRON_RUN_AS_NODE="','set "ELECTRON_RENDERER_URL="',
  'if not exist ".temp\\'+id+'-play\\dist\\main\\index.js" goto missing',
  'if not exist "node_modules\\electron\\dist\\electron.exe" goto missing',
  'start "" "node_modules\\electron\\dist\\electron.exe" ".temp\\'+id+'-play"',
  'exit /b 0',':missing','echo Local demo needs its original project and isolated build.','pause','exit /b 1',''];
writeFileSync(join(folder,'试玩-一车锡.cmd'),launch.join('\r\n'));
console.log(dir);
