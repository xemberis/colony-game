import {createRequire} from 'node:module';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
const require=createRequire(import.meta.url);
const pw=require(process.env.COPPER_PLAYWRIGHT || 'playwright');
export const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
export const hash=s=>createHash('sha256').update(s).digest('hex');
export async function session(id){
  if(!/^[a-z0-9-]+$/.test(id)) throw Error('snapshot');
  const dir=join(root,'.temp',id), main=readFileSync(join(dir,'dist/main/index.js'),'utf8');
  if(main.includes('D:/colony-game/user-data/') || !main.includes(dir.replaceAll('\\','/')+'/qa-profile'))throw Error('Unisolated snapshot');
  const env={...process.env}; delete env.ELECTRON_RUN_AS_NODE; delete env.ELECTRON_RENDERER_URL;
  const args=['--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-background-timer-throttling',dir];
  const app=await pw._electron.launch({executablePath:require('electron'),args,cwd:dir,env,timeout:25000});
  const errors=[];
  try {
    const page=await app.firstWindow();
    await app.evaluate(({powerSaveBlocker,BrowserWindow})=>{
      powerSaveBlocker.start('prevent-display-sleep');
      BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false);
    });
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Emulation.setFocusEmulationEnabled',{enabled:true});
    page.on('pageerror',e=>{errors.push(e.message);console.error('page',e)});
    page.on('console',m=>{if(m.type()==='error'){errors.push(m.text());console.error('renderer',m.text())}});
    const out=join(dir,'evidence');mkdirSync(out,{recursive:true});
    async function start(mode='new',reload=false){
      if(reload) await page.reload();
      await page.waitForFunction(()=>window.copperQA?.game.scene.isActive('ModeSelectScene'));
      const t=Date.now();
      if(mode!=='menu'){
        if(mode!=='new'){
          const {fixture}=await import('./fixture.mjs');
          await page.evaluate(fixture,mode);
        }else await page.evaluate(()=>{
          const {store,generateMap}=copperQA, st=structuredClone(store.getState());
          Object.assign(st,{worldMap:generateMap({width:80,height:80,seed:42}),tutorialStepId:null,rngSeed:42});
          store.replaceState(st);
        });
        await page.evaluate(()=>copperQA.game.scene.getScene('ModeSelectScene').scene.start('GameScene') && true);
        await page.waitForFunction(()=>copperQA.game.scene.isActive('UIScene') && copperQA.game.scene.getScene('GameScene').mapRenderer);
        await page.waitForTimeout(350);
        await page.evaluate(mode=>{
          const q=copperQA;
          q.gs=q.game.scene.getScene('GameScene');q.ui=q.game.scene.getScene('UIScene');
          if(mode!=='new'){q.gs.mapRenderer.setMapZoom(mode==='large'?.58:1.27);q.gs.mapRenderer.centerOnTile(40,40)}
        },mode);
      }
      return Date.now()-t;
    }
    return {app,page,dir,out,start,errors,sha:hash(readFileSync(join(dir,'dist.sha256')))};
  }catch(e){await app.close();throw e}
}
